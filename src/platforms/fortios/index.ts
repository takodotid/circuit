import type { Client, ClientChannel } from "ssh2";
import type { Neighbor } from "../../core/cabling";
import { Secrets } from "../../core/secrets";
import type { Device, Finding } from "../../model";
import { SerialConsole } from "../../transport/console";
import type { ConsoleDialect } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import { Platform } from "../platform";
import type {
    ApplyOptions,
    BgpSession,
    ExecContext,
    HealthCheck,
    HealthOptions,
    OsSupport,
    Plan,
    ReadOptions,
    ReadSession,
    SessionOptions,
    Tool,
} from "../platform";
import { BgpHealth } from "../bgp-health";
import { FortiOsLearn } from "./learn";
import { FortiOsBgpSessions } from "./bgp-sessions";
import { FortiOsCli } from "./cli";
import type { Guard } from "./cli";
import { FortiOsDos } from "./dos";
import { FortiOsMonitoring } from "./monitoring";
import { FortiOsNat64 } from "./nat64";
import { FortiOsNp6 } from "./np6";
import { FortiOsNames } from "./names";
import { FortiOsPlan } from "./plan";
import { FortiOsPppoe } from "./pppoe";
import { FortiOsRender } from "./render";
import { FortiOsTree } from "./tree";
import type { FortiOsNode } from "./tree";
import { FortiOsUnsupported } from "./unsupported";
import { FortiOsVdoms } from "./vdoms";

class Reloaded extends Error {}

/** The config of the device before the apply, and if the plan sends all secrets. */
type Start = { config: string | undefined; secrets: boolean };

export class FortiOs extends Platform {
    static readonly CONSOLE: ConsoleDialect = {
        login: /login: $/,
        password: /Password: $/,
        prompt: /[#$] $/,
        logout: "exit",
        others: [
            [FortiOsCli.BANNER, "a"],
            [/--More-- $/, "q"],
            [/\([^)\n]*\) [#$] $/, "end\n"],
        ],
    };

    private static readonly SUPPORTED = "6.2";

    private static readonly REFUSED =
        /Command fail\. Return code|Unknown action|parse error|discard the setting|MUST be set|Can not config|isn't supported|(?:^|\n)Invalid /;

    private static readonly HIDDEN = /<secret:|<redacted>/;

    private static readonly READS =
        /^(?:(?:show|get)\s|diagnose (?:sys session (?:filter|list|stat|full-stat)|sys top|hardware deviceinfo nic|npu np6 (?:dce|anomaly-drop|synproxy-stats|port-list|sse-stats)|netlink aggregate|debug crashlog read|lldprx (?:neighbor|port) (?:summary|details))\b|execute (?:ping|ping6|traceroute|sensor list)\b)/;

    private static readonly SECRET_CHANGED = "The changes include a secret, and the device does not show the previous secret.";

    private static readonly PORTS_AFTER_RELOAD =
        "After this, its ports can stay down until you restart it with `execute reboot` on its serial console.";

    private static readonly HELD_IN_SHELL = /^(?:diagnose sys session filter\b|config vdom$)/;

    private static readonly COMMUNITIES = "system snmp community";

    private static readonly VDOM_NAME = /^[\w-]+$/;

    private static readonly RELOAD_ATTEMPTS = 20;
    private static readonly RELOAD_INTERVAL_MS = 15_000;

    private static readonly SHELL_TIMEOUT_MS = 4000;
    private static readonly LOGOUT_TIMEOUT_MS = 10_000;

    private static readonly SLOW_COMMAND_TIMEOUT_MS = 120_000;

    private static readonly MAX_LEVELS = 10;

    private static readonly ANSWER_CHARS = 300;
    private static readonly STATUS_CHARS = 200;

    private static readonly SECONDS_PER_MINUTE = 60;

    /** The config that the device had when Circuit made each plan. */
    private readonly configBefore = new WeakMap<Plan, string>();

    override readonly name = "fortios";

    override readonly os: OsSupport = {
        name: "Fortinet FortiOS",
        versions: "6.2",
        testedOn: "FG-3700D, FortiOS 6.2.2",
        checked: true,
    };

    override readonly extension = ".conf";

    override readonly console = FortiOs.CONSOLE;
    override readonly hardware = FortiOsLearn.READER;

    override readonly experimentalTools: readonly Tool[] = ["bgp", "health"];

    override checks(device: Device): Finding[] {
        return [
            ...FortiOsVdoms.problems(device).map((message): Finding => ({ level: "error", device: device.name, message })),
            ...FortiOsMonitoring.blockLogs(device),
            ...FortiOsNat64.warnings(device),
            ...FortiOsDos.warnings(device),
            ...FortiOsNp6.warnings(device),
        ];
    }

    override unsupported(device: Device): string[] {
        return FortiOsUnsupported.of(device);
    }

    override experimental(device: Device): string[] {
        const check = FortiOsRender.sourceCheck(device);
        const found = check.strict ? [...check.setting] : [];
        found.push(...FortiOsNat64.experimental(device));
        found.push(...FortiOsNp6.experimental(device));
        found.push(...FortiOsDos.experimental(device));

        (device.monitoring?.syslog ?? []).forEach((collector, index) => {
            if (collector.transport_security) found.push(`monitoring.syslog[${index}].transport_security`);
        });
        for (const key of ["active_timeout", "idle_timeout"] as const)
            if (device.monitoring?.flow_export?.[key] !== undefined) found.push(`monitoring.flow_export.${key}`);
        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {}))
            if (server.prefix_delegation) found.push(`services.dhcpv6_server.${name}.prefix_delegation`);
        for (const group of ["dhcp_server", "dhcpv6_server"] as const)
            for (const [name, server] of Object.entries(device.services?.[group] ?? {}))
                if (FortiOsNames.settingsOf(device, server.interface)?.vrf) found.push(`services.${group}.${name}.interface`);
        for (const [name, relay] of Object.entries(device.services?.dhcp_relay ?? {}))
            if (relay.relay_agent_information) found.push(`services.dhcp_relay.${name}.relay_agent_information`);
        for (const { where } of Derive.trusting(device)) found.push(`${where}.qos_trust`);
        if (device.monitoring?.snmp?.vrf) found.push("monitoring.snmp.vrf");
        if (device.routing?.isis?.level2_to_level1) found.push("routing.isis.level2_to_level1");
        for (const [name, access] of Object.entries(device.services?.ipsec_remote_access ?? {}))
            if (access?.radius) found.push(`services.ipsec_remote_access.${name}.radius`);
        for (const [name] of FortiOsPppoe.clients(device)) found.push(`interfaces.pppoe_client.${name}`);

        return found;
    }

    override render(device: Device): string {
        return FortiOsRender.of(device);
    }

    override read(device: Device, _network: readonly Device[] = [], options: ReadOptions = {}): Promise<string> {
        return FortiOs.withCli(device, (cli) => FortiOs.readConfig(cli, device), options);
    }

    override neighbors(device: Device, _network: readonly Device[] = [], options: ReadOptions = {}): Promise<Neighbor[]> {
        return FortiOs.withCli(
            device,
            async (cli) => {
                await FortiOs.checkVersion(cli, device);
                const details = await FortiOs.inGlobal(cli, device, () => cli.run("diagnose lldprx neighbor details"));
                return FortiOs.neighborsOf(details, device);
            },
            options
        );
    }

    static neighborsOf(text: string, device: Device): Neighbor[] {
        const fields = new Map<string, Map<string, string>>();

        for (const [, number, field, value] of text.matchAll(/^lldprx\.neighbor\.(\d+)\.([\w.]+): ?(.*)$/gm)) {
            if (!fields.has(number!)) fields.set(number!, new Map());
            fields.get(number!)!.set(field!, value!.trim());
        }

        const circuitName = new Map(
            Catalog.ports(device.platform, device.model).map((port) => [Catalog.spell(device.platform, device.model, port), port])
        );
        const found: Neighbor[] = [];

        for (const neighbor of fields.values()) {
            const port = neighbor.get("port.txt");
            const system = neighbor.get("system.name.data");
            const remote = neighbor.get("port.id.data");
            if (!port || !system || !remote) continue;

            found.push({ port: circuitName.get(port) ?? port, system, remote_port: remote });
        }

        return found;
    }

    override plan(desired: string, current: string, options: ApplyOptions): Plan {
        const changes = FortiOs.changes(desired, current, options);
        this.configBefore.set(changes, current);
        return changes;
    }

    private static changes(desired: string, current: string, options: Pick<ApplyOptions, "secrets">): Plan {
        const have = FortiOsTree.parse(current);
        FortiOsPppoe.hideIpv6(FortiOsTree.parse(desired), have);
        return FortiOsVdoms.plan(desired, FortiOsTree.print(have), (want, held) => FortiOsPlan.of(want, held, options));
    }

    override async apply(device: Device, network: readonly Device[], changes: Plan, options: ApplyOptions): Promise<void> {
        await FortiOs.applyOnce(device, changes, options, this.configBefore.get(changes));

        const switched = changes.steps.some((step) => step.send.some((line) => line.startsWith("set opmode ")));
        if (!switched) return;

        const again = this.plan(FortiOsRender.of(device), await this.read(device, network, options), options);
        if (!again.steps.length) return;

        console.log("  The operation mode changed, and the device added settings. Circuit applies the config again to correct them.");
        await FortiOs.applyOnce(device, again, options, this.configBefore.get(again));
    }

    override readOnly(command: string): boolean {
        return FortiOs.READS.test(command);
    }

    override contextProblem(device: Device, context: ExecContext): string | undefined {
        if (!device.system?.vdoms)
            return `The config of ${device.name} has no system.vdoms. Thus the device has one VDOM, and each command runs in it. Remove --vdom and --global.`;
        if ("vdom" in context && !FortiOs.VDOM_NAME.test(context.vdom))
            return `--vdom ${JSON.stringify(context.vdom)}: This is not the name of a VDOM. Write a name such as root, with only letters, digits, - and _.`;
        return undefined;
    }

    override async session(device: Device, options: SessionOptions = {}): Promise<ReadSession> {
        const { context } = options;

        if (options.console) {
            const opened = await FortiOs.openConsole(device);
            const close = () => void FortiOs.logOut(opened.cli).finally(opened.close);

            if (context) {
                try {
                    await FortiOs.enter(opened.cli, device, context);
                } catch (error) {
                    close();
                    throw error;
                }
            }

            return { run: (command, timeout) => opened.cli.run(command, timeout), close };
        }

        const client = await FortiOs.login(device);
        let shell: { channel: ClientChannel; cli: FortiOsCli } | undefined;

        const openShell = async () => {
            const channel = await Ssh.shell(client, FortiOs.SHELL_TIMEOUT_MS);
            const opened = { channel, cli: new FortiOsCli(channel) };
            await opened.cli.ready();
            return opened;
        };
        const close = () => {
            shell?.channel.end();
            client.end();
        };

        if (context) {
            try {
                shell = await openShell();
                await FortiOs.enter(shell.cli, device, context);
            } catch (error) {
                close();
                throw error;
            }
        }

        return {
            run: async (command, timeout) => {
                if (!shell && !FortiOs.HELD_IN_SHELL.test(command)) return Ssh.exec(client, command, timeout);

                shell ??= await openShell();
                return shell.cli.run(command, timeout);
            },
            close,
        };
    }

    private static async enter(cli: FortiOsCli, device: Device, context: ExecContext): Promise<void> {
        const where = "vdom" in context ? context.vdom : "global";

        if ("vdom" in context) {
            const listed = await FortiOs.inGlobal(cli, true, async () => FortiOsVdoms.listed(await cli.run("diagnose sys vd list")));
            if (!listed.includes(context.vdom))
                throw new Error(`${device.name} has no VDOM ${context.vdom}. The device lists ${listed.join(", ") || "no VDOM"}.`);

            await cli.run("config vdom");
            await cli.run(`edit ${context.vdom}`);
        } else {
            await cli.run("config global");
        }

        if (!cli.prompt.includes(`(${where})`)) {
            const prompt = cli.prompt.trim();
            await FortiOs.leave(cli);
            throw new Error(`${device.name} did not go into ${where}. Its prompt is ${prompt}`);
        }
    }

    override bgpSessions(device: Device, session: ReadSession): Promise<BgpSession[]> {
        return FortiOsBgpSessions.read(device, session);
    }

    override health(device: Device, _plan: Plan, options: HealthOptions = {}): Promise<HealthCheck> {
        return BgpHealth.check(this, device, options);
    }

    static withSecrets(line: string): string {
        const key = line.startsWith("set private-key ");

        const filled = line.replace(Secrets.MARKER, (_, reference: string) => {
            const value = Secrets.valueOf(reference);
            const text = key && !value.includes("-----BEGIN") ? Buffer.from(value, "base64").toString("utf8").trim() : value;
            return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        });

        return filled.replace(/\r\n?/g, "\n").replace(/\?/g, "\u0016?");
    }

    private static async login(device: Device): Promise<Client> {
        const { port, user, password, keys } = Secrets.loginOf(device);

        return Ssh.connect({
            host: Ssh.hostOf(device),
            port,
            user,
            password,
            keys,
        });
    }

    private static async logOut(cli: FortiOsCli): Promise<void> {
        await FortiOs.leave(cli).catch(() => undefined);
        await cli.run("exit", FortiOs.LOGOUT_TIMEOUT_MS).catch(() => undefined);
    }

    private static async openConsole(device: Device) {
        const { console, user, password } = SerialConsole.of(device);
        const opened = await SerialConsole.open(console);
        const login = () => SerialConsole.login(opened.channel, FortiOs.CONSOLE, user, password, console.password_only);

        try {
            await login();
        } catch (error) {
            void opened.close();
            throw error;
        }

        return { cli: new FortiOsCli(opened.channel), relogin: login, close: opened.close };
    }

    private static async withConsole<T>(device: Device, work: (cli: FortiOsCli, relogin: () => Promise<void>) => Promise<T>): Promise<T> {
        const opened = await FortiOs.openConsole(device);

        try {
            const result = await work(opened.cli, opened.relogin);
            await FortiOs.logOut(opened.cli);
            return result;
        } finally {
            void opened.close();
        }
    }

    private static async withCli<T>(device: Device, work: (cli: FortiOsCli) => Promise<T>, options: ReadOptions = {}): Promise<T> {
        if (options.console) return FortiOs.withConsole(device, (cli) => work(cli));

        const client = await FortiOs.login(device);

        try {
            const channel = await Ssh.shell(client, FortiOs.SHELL_TIMEOUT_MS);
            const cli = new FortiOsCli(channel);
            await cli.ready();

            const result = await work(cli);
            channel.end();
            return result;
        } finally {
            client.end();
        }
    }

    private static async checkVersion(cli: FortiOsCli, device: Device): Promise<string> {
        const status = await cli.run("get system status");
        const version = /^Version: \S+ v(\d+)\.(\d+)\.(\d+)/m.exec(status);

        if (!version) throw new Error(`${device.name} did not tell its FortiOS version: ${status.slice(0, FortiOs.STATUS_CHARS)}`);
        if (`${version[1]}.${version[2]}` !== FortiOs.SUPPORTED) {
            throw new Error(
                `${device.name} has FortiOS ${version[1]}.${version[2]}.${version[3]}, but this adapter needs FortiOS ${FortiOs.SUPPORTED}`
            );
        }

        return status;
    }

    private static async inGlobal<T>(cli: FortiOsCli, device: Device | boolean, work: () => Promise<T>): Promise<T> {
        const multi = typeof device === "boolean" ? device : Boolean(device.system?.vdoms);
        if (!multi) return work();

        await cli.run("config global");
        try {
            return await work();
        } finally {
            await FortiOs.leave(cli);
        }
    }

    override scrubOutput(text: string, command = ""): string {
        const hidden = text
            .replace(/\bENC \S+/g, "ENC <redacted>")
            .replace(new RegExp(`^(\\s*set (?:${[...FortiOsPlan.SECRET_KEYS].join("|")}) )(?:"[^"]*"|\\S+)`, "gm"), '$1"<redacted>"');
        return FortiOs.hideCommunities(hidden, command);
    }

    private static hideCommunities(text: string, command: string): string {
        const lines = text.split("\n");
        const inside: string[] = [];
        for (const [index, line] of lines.entries()) {
            const said = line.trim();
            const config = /^config (.+)$/.exec(said);
            if (config) inside.push(config[1]!);
            else if (said === "end") inside.pop();
            else if (inside.at(-1) === FortiOs.COMMUNITIES && said.startsWith("set name "))
                lines[index] = line.replace(/^(\s*set name ).*/, '$1"<redacted>"');
        }

        const shown = lines.join("\n");
        if (!/\bsnmp\s+community\b/.test(command)) return shown;
        return shown.replace(/^(\s*name\s*: ?).*/gm, "$1<redacted>").replace(/(\bname: )\S+/g, "$1<redacted>");
    }

    private static scrub(text: string): string {
        const root = FortiOsTree.parse(text);

        for (const { block } of root.blocks.get(FortiOs.COMMUNITIES)?.entries.values() ?? []) {
            if (block.settings.has("name")) block.settings.set("name", '"<redacted>"');
        }

        const hide = (block: FortiOsNode) => {
            for (const [key, value] of block.settings) {
                if (value.startsWith("ENC ")) block.settings.set(key, "ENC <redacted>");
                if (FortiOsPlan.SECRET_KEYS.has(key)) block.settings.set(key, '"<redacted>"');
            }

            for (const child of block.blocks.values()) hide(child);
            for (const entry of block.entries.values()) hide(entry.block);
        };
        hide(root);

        return FortiOsTree.print(root);
    }

    private static async readConfig(cli: FortiOsCli, device: Device): Promise<string> {
        const status = await FortiOs.checkVersion(cli, device);
        const show = (section: string) =>
            cli.run(
                `${FortiOsRender.FULL.includes(section) ? "show full-configuration" : "show"} ${section}`,
                FortiOs.SLOW_COMMAND_TIMEOUT_MS
            );
        const parts: string[] = [];

        if (/^Virtual domain configuration: (multiple|split-task)/m.test(status)) {
            parts.push(...(await FortiOs.readVdoms(cli, device, show)));
        } else {
            for (const section of [...FortiOsRender.SECTIONS, ...FortiOsRender.OPTIONAL_SECTIONS]) parts.push(await show(section));
        }

        const text = parts.join("\n");
        if (!/^config system global$/m.test(text)) throw new Error(`${device.name} gave no configuration`);

        return FortiOs.scrub(FortiOsPlan.clean(text));
    }

    private static async readVdoms(cli: FortiOsCli, device: Device, show: (section: string) => Promise<string>): Promise<string[]> {
        const management = FortiOsVdoms.managementOf(device);
        if (!management)
            throw new Error(`${device.name} has more than one VDOM, but its config has no system.vdoms. Write system.vdoms.management.`);

        const parts: string[] = [];
        const inVdom = async (vdom: string, sections: readonly string[]) => {
            await cli.run("config vdom");
            await cli.run(`edit ${vdom}`);
            try {
                for (const section of sections) {
                    const text = await show(section);
                    parts.push(vdom === FortiOsVdoms.ROOT ? text : FortiOsVdoms.named(vdom, text));
                }
            } finally {
                await FortiOs.leave(cli);
            }
        };

        const listed = await FortiOs.inGlobal(cli, true, async () => {
            for (const section of FortiOsRender.SECTIONS.filter((one) => FortiOsVdoms.GLOBAL.has(one))) parts.push(await show(section));
            return FortiOsVdoms.listed(await cli.run("diagnose sys vd list"));
        });

        await inVdom(FortiOsVdoms.ROOT, [
            ...FortiOsRender.SECTIONS.filter((one) => !FortiOsVdoms.GLOBAL.has(one)),
            ...FortiOsRender.OPTIONAL_SECTIONS,
        ]);

        if (listed.includes(management)) await inVdom(management, FortiOsVdoms.MANAGEMENT_SECTIONS);

        return parts;
    }

    private static async leave(cli: FortiOsCli): Promise<void> {
        for (let level = 0; level < FortiOs.MAX_LEVELS && /\(.*\) [#$] $/.test(cli.prompt); level++) await cli.run("end");
    }

    private static async setSaveMode(cli: FortiOsCli, mode: "revert" | "automatic", multi: boolean, seconds?: number): Promise<void> {
        const lines = ["config system global", `set cfg-save ${mode}`, ...(seconds ? [`set cfg-revert-timeout ${seconds}`] : []), "end"];

        for (const line of multi ? FortiOsVdoms.wrap({ kind: "global" }, lines) : lines) {
            const answer = await cli.run(line);
            if (FortiOs.REFUSED.test(answer))
                throw new Error(`The device rejected ${line}: ${answer.trim().slice(0, FortiOs.ANSWER_CHARS)}`);
        }
    }

    private static async send(cli: FortiOsCli, line: string): Promise<string | undefined> {
        const answer = await cli.run(FortiOs.withSecrets(line));
        if (/System will reload/.test(answer)) {
            throw new Reloaded("The rollback time was too short to send the full plan. The device loads its saved configuration again.");
        }
        if (FortiOs.REFUSED.test(answer)) return `The device replied: ${answer.trim().slice(0, FortiOs.ANSWER_CHARS)}`;
        if (!FortiOsCli.QUESTION.test(cli.prompt)) return undefined;

        const question = cli.prompt.trim();
        await cli.answer("n").catch(() => undefined);
        return `The device showed a question: ${question}`;
    }

    private static async undo(cli: FortiOsCli, device: Device, before: string, guard: Guard, multi: boolean): Promise<void> {
        if (/\(.*\) [#$] $/.test(cli.prompt)) await cli.run("abort");
        await FortiOs.leave(cli);

        const remaining = async () => FortiOs.changes(before, await FortiOs.readConfig(cli, device), { secrets: false });
        const { steps, problems } = await remaining();
        if (problems.length) throw new Error(problems[0]);

        const lines = steps.flatMap((step) => step.send);
        if (lines.some((line) => FortiOs.HIDDEN.test(line))) throw new Error(FortiOs.SECRET_CHANGED);

        for (const line of lines) {
            const refused = await FortiOs.send(cli, line);
            if (refused) throw new Error(`${line}: ${refused}`);
        }

        if ((await remaining()).steps.length) throw new Error("The device does not have its previous config.");

        await guard.prove();
        await FortiOs.save(cli, multi);
        await FortiOs.setSaveMode(cli, "automatic", multi);
    }

    private static async save(cli: FortiOsCli, multi: boolean): Promise<void> {
        const saved = await FortiOs.inGlobal(cli, multi, () => cli.run("execute cfg save", FortiOs.SLOW_COMMAND_TIMEOUT_MS));
        if (!/config saved|no config to be saved/.test(saved)) throw new Error(saved.trim().slice(0, FortiOs.ANSWER_CHARS));
    }

    private static async configure(cli: FortiOsCli, device: Device, plan: Plan, guard: Guard, start: Start): Promise<void> {
        const multi = Boolean(device.system?.vdoms);
        const minutes = guard.seconds / FortiOs.SECONDS_PER_MINUTE;
        await FortiOs.setSaveMode(cli, "revert", multi, guard.seconds);

        const restore = async (reason: string) => {
            console.log(`  The device loads its saved configuration again. ${FortiOs.PORTS_AFTER_RELOAD}`);
            await FortiOs.leave(cli).catch(() => undefined);
            await FortiOs.inGlobal(cli, multi, () => cli.run("execute cfg reload")).catch(() => undefined);
            return new Reloaded(
                `${reason}\n    The device loads its saved configuration again in a maximum of ${minutes} minutes. This removes the changes that Circuit sent.`
            );
        };

        const sent: string[] = [];
        const remove = async (reason: string) => {
            if (start.config === undefined) return restore(reason);
            console.log("  The device rejected a change. Circuit removes the changes that it sent.");

            try {
                if (start.secrets && sent.some((line) => FortiOs.HIDDEN.test(line))) throw new Error(FortiOs.SECRET_CHANGED);
                await FortiOs.undo(cli, device, start.config, guard, multi);
            } catch (error) {
                if (error instanceof Reloaded) return new Reloaded(`${reason}\n    ${error.message}`);
                return restore(`${reason}\n    Circuit could not remove its changes with commands: ${(error as Error).message}`);
            }

            return new Error(
                `${reason}\n    Circuit removed the changes that it sent. The device has its previous config, and did not reload.`
            );
        };

        for (const step of plan.steps) {
            for (const line of step.send) {
                const where = `${step.title}: ${line}`;
                sent.push(line);

                const refused = await FortiOs.send(cli, line).catch((error: Error) => error);
                if (refused instanceof Reloaded) throw new Reloaded(`${where}\n    ${refused.message}`);
                if (refused instanceof Error) throw await restore(`${where}\n    ${refused.message}`);
                if (refused) throw await remove(`${where}\n    ${refused}`);
            }
        }

        console.log(
            `  Circuit sent the changes. If Circuit cannot log in again in ${minutes} minutes, the device loads its saved configuration again.`
        );

        try {
            await guard.prove();
        } catch (error) {
            throw await restore(`Circuit could not log in again: ${(error as Error).message}`);
        }

        await FortiOs.save(cli, multi).catch((error: Error) => {
            throw new Error(
                `Circuit logged in again, but the device did not save the changes. The device removes them in ${minutes} minutes:\n    ${error.message}`,
                { cause: error }
            );
        });

        await FortiOs.setSaveMode(cli, "automatic", multi);
        console.log("  Circuit logged in again, and the device saved the changes.");
    }

    private static async settle(device: Device, options: ReadOptions): Promise<string> {
        for (let attempt = 0; attempt < FortiOs.RELOAD_ATTEMPTS; attempt++) {
            await new Promise((done) => setTimeout(done, FortiOs.RELOAD_INTERVAL_MS));

            const settled = await FortiOs.withCli(
                device,
                async (cli) => {
                    const reloaded = await FortiOs.inGlobal(cli, device, () => cli.run("execute cfg reload"));
                    if (!/no config to be reloaded/.test(reloaded)) return false;
                    await FortiOs.setSaveMode(cli, "automatic", Boolean(device.system?.vdoms));
                    return true;
                },
                options
            ).catch(() => false);
            if (settled) return "The device is available again, and saves changes automatically.";
        }

        return "The device was not available again in time, and it continues to remove each change. Set `cfg-save automatic` in `config system global`. On a device with VDOMs, that is in `config global`. If the ports of the device are down, restart it with `execute reboot` on its serial console.";
    }

    private static async applyOnce(device: Device, plan: Plan, options: ApplyOptions, config?: string): Promise<void> {
        const start = { config, secrets: options.secrets };
        const seconds = options.rollback * FortiOs.SECONDS_PER_MINUTE;

        try {
            if (options.console) {
                await FortiOs.withConsole(device, async (cli, relogin) => {
                    await FortiOs.checkVersion(cli, device);
                    await FortiOs.configure(cli, device, plan, { seconds, prove: relogin }, start);
                });
                return;
            }

            await FortiOs.withCli(device, async (cli) => {
                await FortiOs.checkVersion(cli, device);

                await FortiOs.configure(
                    cli,
                    device,
                    plan,
                    {
                        seconds,
                        prove: async () => {
                            const proof = await Ssh.retrying(() => FortiOs.login(device));
                            proof.end();
                        },
                    },
                    start
                );
            });
        } catch (error) {
            if (!(error instanceof Reloaded)) throw error;
            throw new Error(`${error.message}\n    ${await FortiOs.settle(device, options)}`, { cause: error });
        }
    }
}
