import { Secrets } from "../core/secrets";
import type { Device } from "../model";
import { LibreNms } from "../integrations/librenms";
import { NetBox } from "../integrations/netbox";
import { PeeringDb } from "../integrations/peeringdb";
import { Prometheus } from "../integrations/prometheus";
import type { SyncNetwork, SyncPlan, SyncTarget } from "../integrations/sync";
import { Project } from "../project";
import type { ProjectNetwork, ProjectRead } from "../project";
import { Remember } from "./remember";
import { SecretsPassword } from "./secrets-password";
import { Ui } from "./ui";
import type { Choice } from "./ui";

export type SyncTargetName = (typeof SyncCommand.TARGETS)[number];

export type SyncOutcome = "matches" | "declined" | "not-sent" | "sent" | "left";

export type SyncAnswers = {
    confirmed: boolean;
    interactive: boolean;
    ask: (question: string) => Promise<boolean>;
};

export class SyncCommand {
    static readonly TARGETS = ["netbox", "librenms", "peeringdb", "prometheus"] as const;

    private static readonly LABELS: Record<SyncTargetName, { label: string; hint: string }> = {
        netbox: { label: "NetBox", hint: "devices, ports, VLANs, addresses, and cables" },
        librenms: { label: "LibreNMS", hint: "monitored devices, SNMP settings, and sites" },
        peeringdb: { label: "PeeringDB", hint: "your connections to internet exchanges" },
        prometheus: { label: "Prometheus", hint: "the targets file, and the auths file of snmp_exporter" },
    };

    private static readonly EXAMPLES: Record<SyncTargetName, string> = {
        netbox: 'netbox: { url: "https://netbox.example.com", api_token: secret("NETBOX_API_TOKEN") }',
        librenms: 'librenms: { url: "https://librenms.example.com", api_token: secret("LIBRENMS_API_TOKEN") }',
        peeringdb: 'peeringdb: { api_key: secret("PEERINGDB_API_KEY") }',
        prometheus: 'prometheus: { targets: "monitoring/targets.json", auths: "monitoring/snmp-auths.yml" }',
    };

    static async run(root: string, project: ProjectRead, given: string | undefined, confirmed: boolean): Promise<void> {
        const name = await SyncCommand.pick(project, given);
        const outcomes: SyncOutcome[] = [];

        for (const networks of SyncCommand.groups(project, name)) {
            await SyncCommand.unlock(networks, name);

            const synced = networks.map(SyncCommand.syncNetwork);
            let target: SyncTarget;
            try {
                target = SyncCommand.target(root, name, synced);
            } catch (error) {
                Ui.fail((error as Error).message);
            }

            try {
                outcomes.push(
                    await SyncCommand.apply(target, { confirmed, interactive: Ui.interactive, ask: (question) => Ui.confirm(question) })
                );
            } catch (error) {
                Ui.fail(`${target.where}: ${(error as Error).message}`);
            }
        }

        if (outcomes.some((outcome) => outcome === "not-sent" || outcome === "left")) process.exitCode = 1;
    }

    private static async pick(project: ProjectRead, given: string | undefined): Promise<SyncTargetName> {
        const all = SyncCommand.TARGETS.join(", ").replace(/, (\w+)$/, ", or $1");
        const isSet = (name: SyncTargetName) => project.networks.some((network) => network.settings.integrations?.[name]);

        if (given !== undefined) {
            const name =
                SyncCommand.TARGETS.find((target) => target === given) ??
                Ui.fail(`${given} is not a target of \`circuit sync\`. Give one of these: ${all}.`);
            if (!isSet(name))
                Ui.fail(
                    `No network in \`circuit.ts\` has \`integrations.${name}\`. Add it to \`integrations\` in \`circuit()\`, such as \`${SyncCommand.EXAMPLES[name]}\`.`
                );
            return name;
        }

        if (!Ui.interactive) Ui.fail(`Give one of these targets: ${all}.`);
        if (!SyncCommand.TARGETS.some(isSet))
            Ui.fail(
                `No network in \`circuit.ts\` has \`integrations\`. Add one to \`integrations\` in \`circuit()\`, such as \`${SyncCommand.EXAMPLES.netbox}\`.`
            );

        const choices: Choice<SyncTargetName>[] = SyncCommand.TARGETS.map((name) => ({
            value: name,
            label: SyncCommand.LABELS[name].label,
            hint: isSet(name) ? SyncCommand.LABELS[name].hint : "not in circuit.ts",
            disabled: !isSet(name),
        }));
        return Ui.select("Select a system.", choices);
    }

    static text(heading: string, plan: SyncPlan): string[] {
        const lines: string[] = [];

        if (plan.changes.length) {
            lines.push(Ui.bold(`${heading}: ${plan.changes.length} change(s)`));

            for (const change of plan.changes) {
                const paint = change.sign === "+" ? Ui.green : change.sign === "-" ? Ui.red : Ui.yellow;
                lines.push(`  ${paint(change.sign)} ${change.what}`);
                for (const detail of change.details) lines.push(`      ${detail}`);
            }

            if (plan.summary.length) lines.push("", ...plan.summary.map((line) => `  ${line}`));
        }

        if (plan.leftAlone.length) {
            if (lines.length) lines.push("");
            lines.push("Circuit does not change these items:", ...plan.leftAlone.map((line) => `  ${line}`));
        }

        return lines;
    }

    static async apply<P extends SyncPlan>(target: SyncTarget<P>, answers: SyncAnswers): Promise<SyncOutcome> {
        const plan = await Ui.step(`Read ${target.where}`, () => target.plan());
        const lines = SyncCommand.text(target.heading, plan);
        if (lines.length) console.log(`\n${lines.join("\n")}\n`);

        if (!plan.changes.length) {
            Ui.done(`${target.name} matches the project.`);
            return "matches";
        }

        if (!answers.confirmed) {
            if (!answers.interactive) {
                console.error(Ui.red("Circuit did not send the changes. Without a terminal, add `--confirm`.", process.stderr));
                return "not-sent";
            }
            if (!(await answers.ask(`Send these changes to ${target.name}?`))) {
                console.log("Circuit did not send the changes.");
                return "declined";
            }
        }

        await Ui.step(`Send the changes to ${target.name}`, () => target.send(plan));

        const left = await Ui.step(`Read ${target.where} again`, () => target.plan());
        if (left.changes.length) {
            console.log(`\n${SyncCommand.text(target.heading, left).join("\n")}\n`);
            console.error(
                Ui.red(
                    `Circuit sent the changes, but ${target.name} does not match the project. The differences are above.`,
                    process.stderr
                )
            );
            return "left";
        }

        Ui.done(`Circuit sent the changes, and ${target.name} matches the project.`);
        return "sent";
    }

    static groups(project: ProjectRead, name: SyncTargetName): ProjectNetwork[][] {
        const setting = (network: ProjectNetwork) => network.settings.integrations?.[name];
        const groups = new Map<string, ProjectNetwork[]>();

        if (name === "peeringdb") {
            for (const network of project.networks.filter(setting)) {
                if (network.asn === undefined)
                    Ui.fail(`${network.name}: \`asn\` in \`circuit.ts\` is necessary for \`integrations.peeringdb\`.`);

                const key = String(network.asn);
                if (!groups.has(key))
                    groups.set(key, [network, ...project.networks.filter((other) => other !== network && other.asn === network.asn)]);
            }
            return [...groups.values()];
        }

        for (const network of project.networks.filter(setting)) {
            const settings = setting(network);
            const key = name === "prometheus" ? `${settings.targets} ${settings.auths ?? ""}` : String(settings.url).replace(/\/+$/, "");
            groups.set(key, [...(groups.get(key) ?? []), network]);
        }

        return [...groups.values()];
    }

    private static async unlock(networks: readonly ProjectNetwork[], name: SyncTargetName): Promise<void> {
        if (name === "prometheus") return;

        for (const network of networks) {
            const devices = Object.values(network.devices);
            const needed = [
                network.settings.integrations?.[name],
                name === "librenms" ? devices.map((device) => device.monitoring?.snmp) : [],
            ];

            Secrets.useFile(Project.secretsFile(network));
            await SecretsPassword.unlock(Secrets.lockedFor(needed));
        }

        await Remember.offer();
    }

    private static syncNetwork(network: ProjectNetwork): SyncNetwork {
        const file = Project.secretsFile(network);
        const devices: Device[] = Object.values(network.devices);

        return {
            name: network.name,
            ...(network.asn === undefined ? {} : { asn: network.asn }),
            sites: network.settings.sites ?? {},
            integrations: network.settings.integrations ?? {},
            devices,
            reveal: (secret) => {
                if (Secrets.file().name !== file) Secrets.useFile(file);
                return Secrets.reveal(secret);
            },
        };
    }

    private static target(root: string, name: SyncTargetName, networks: SyncNetwork[]): SyncTarget {
        if (name === "netbox") return new NetBox(networks);
        if (name === "librenms") return new LibreNms(networks);
        if (name === "peeringdb") return new PeeringDb(networks);
        return new Prometheus(root, networks);
    }
}
