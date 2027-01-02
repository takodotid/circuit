import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { Checks } from "../checks";
import { OnePassword } from "../core/one-password";
import { SecretsFile } from "../core/secrets-file";
import { SecretsPassword } from "./secrets-password";
import { ProjectError, Project } from "../project";
import { Derive } from "../core/derive";
import type { Rate } from "../model";
import { EditorTypes } from "./editor-types";
import { PortNumbering } from "./port-numbering";
import { Setup } from "./setup";
import { Ui } from "./ui";

type Json = any;

type V0Network = {
    devices: readonly Json[];
    checks?: readonly unknown[];
    asn?: number;
    communities?: readonly { community: string; description: string }[];
    site?: (device: Json) => string;
    peeringdb?: { api_key: Json };
    librenms?: { url: string; api_token: Json };
    netbox?: { url: string; api_token: Json; device?: (device: Json) => { role?: string; device_type?: string } };
};

export type Migrated = {
    name: string;
    settings: Json;
    devices: { site: string; device: Json }[];
    files: Record<string, string>;
    notes: Record<string, string[]>;
};

export class Migrate {
    private static readonly CHECK_NAMES: Record<string, string> = {
        exportsEndInReject: "exports_end_in_reject",
        importsEndInAcceptOrReject: "imports_end_in_accept_or_reject",
        tunnelsOutsideOffered: "tunnels_outside_offered",
        nativeVlansAreDeadEnds: "native_vlans_are_dead_ends",
    };

    static readonly DEFAULT_SITE = "site-1";
    static readonly NETWORK_NOTES = "";

    private static readonly MAX_LINE_CHARS = 100;

    private static readonly JUNOS_BURST_SECONDS = 0.01;
    private static readonly FULL_FRAME_BYTES = 1500;

    static device(d: Json, site: string, certificate: (name: string, pem: string) => string): Json {
        const {
            name,
            platform,
            model,
            connection,
            system = {},
            users,
            management = {},
            certificates: certs,
            vlans,
            ports,
            interfaces,
            vrfs,
        } = d;
        const {
            routing = {},
            policies,
            prefix_sets,
            firewall,
            acls,
            dhcp,
            dhcp_relay,
            flow_export,
            lldp,
            stp,
            hardware_offload,
            vdoms,
        } = d;
        const { dns, ntp, logging, alarms, transceiver_monitoring, ip, ...systemRest } = system;
        const { snmp, native, ...managementRest } = management;
        const { console: con, ...conn } = connection;

        const byType: Json = {};
        for (const [key, { type, ...rest }] of Object.entries<Json>(interfaces ?? {}))
            (byType[type === "vlan" ? "vlan_interface" : type] ??= {})[key] = Migrate.routed(rest);

        const { static: statics, rules, bgp, ospf, ...routingRest } = routing;

        return Migrate.clean({
            name,
            site,
            platform,
            model,
            connection: Migrate.clean({
                ...conn,
                console: con && Migrate.clean({ ...con, passwordOnly: undefined, password_only: con.passwordOnly }),
            }),
            system: Migrate.clean({
                ...systemRest,
                ip_stack: ip,
                dns: dns?.servers && { servers: dns.servers },
                ntp: ntp?.servers && { servers: ntp.servers },
                logging: logging?.local && { local: logging.local },
                alarms,
                hardware_offload,
                users,
                certificates: Migrate.mapValues(certs, (c, k) =>
                    Migrate.clean({ certificate_file: certificate(k, c.certificate), private_key: c.private_key })
                ),
                vdoms: Migrate.mapValues(vdoms, ({ static: s, ...v }) =>
                    Migrate.clean({ ...v, static_routes: s?.map(Migrate.staticRoute) })
                ),
            }),
            management: Migrate.clean({ ...managementRest, native_protocol: native }),
            monitoring: Migrate.clean({ snmp, syslog: logging?.remote, flow_export, transceivers: transceiver_monitoring }),
            interfaces: Migrate.clean({ ethernet: Migrate.mapValues(ports, Migrate.routed), ...byType }),
            switching: Migrate.clean({
                vlans,
                stp,
                lldp,
                acls: Migrate.mapValues(acls, (rules) => rules.map((rule: Json) => Migrate.aclRule(rule, platform))),
            }),
            services: Migrate.clean({ dhcp_server: dhcp, dhcp_relay, dns_server: dns?.serve, ntp_server: ntp?.serve }),
            routing: Migrate.clean({
                ...routingRest,
                vrfs,
                static_routes: statics?.map(Migrate.staticRoute),
                policy_routing: rules?.map(({ table, ...r }: Json) => Migrate.clean({ ...r, routing_table: table })),
                ospf: ospf && Migrate.clean({ ...ospf, families: undefined, address_families: ospf.families }),
                bgp:
                    bgp &&
                    Migrate.clean({
                        asn: bgp.asn,
                        originated_prefixes: bgp.networks,
                        neighbor_groups: Migrate.mapValues(bgp.groups, Migrate.neighbor),
                        neighbors: Migrate.mapValues(bgp.neighbors, Migrate.neighbor),
                    }),
                policies: Migrate.mapValues(policies, (rules) => rules.map(Migrate.policyRule)),
                prefix_sets,
            }),
            firewall:
                firewall &&
                Migrate.clean({
                    address_sets: firewall.address_sets,
                    filter: Migrate.mapValues(firewall.filter, ({ default: def, rules: r }) =>
                        Migrate.clean({ default_action: def, rules: r?.map(Migrate.filterRule) })
                    ),
                    nat:
                        firewall.nat &&
                        Migrate.clean({
                            source: firewall.nat.source?.map(Migrate.natRule),
                            destination: firewall.nat.destination?.map(Migrate.natRule),
                        }),
                    conntrack_helpers: firewall.helpers,
                    untracked: firewall.untracked,
                }),
        });
    }

    private static clean(map: Json): Json {
        if (!map || typeof map !== "object" || Array.isArray(map)) return map;
        const kept = Object.fromEntries(Object.entries(map).filter(([, v]) => v !== undefined));
        return Object.keys(kept).length ? kept : undefined;
    }

    private static mapValues(map: Json, change: (v: Json, k: string) => Json): Json {
        return map && Object.fromEntries(Object.entries<Json>(map).map(([k, v]) => [k, change(v, k)]));
    }

    private static filterMatch(m: Json): Json {
        return (
            m &&
            Migrate.clean({
                ...m,
                src_set: undefined,
                dst_set: undefined,
                state: undefined,
                src_address_set: m.src_set,
                dst_address_set: m.dst_set,
                connection_state: m.state,
            })
        );
    }

    private static filterRule({ match, action, offload, ...rest }: Json): Json {
        return Migrate.clean({ ...rest, if: Migrate.filterMatch(match), then: action, fast_path: offload });
    }

    private static natRule({ match, action, to, ...rest }: Json): Json {
        return Migrate.clean({ ...rest, if: Migrate.filterMatch(match), then: action, to_address: to });
    }

    private static aclRule({ match, action, ...rest }: Json, platform: string): Json {
        if (rest.rate && platform === "junos") rest.rate = { cir: rest.rate, bc: Migrate.junosBurst(rest.rate) };
        return Migrate.clean({ ...rest, if: match, then: action });
    }

    private static junosBurst(rate: Rate): number {
        return Math.max(
            Migrate.FULL_FRAME_BYTES,
            Math.round((Derive.bitsPerSecond(rate) * Migrate.JUNOS_BURST_SECONDS) / Derive.BITS_PER_BYTE)
        );
    }

    private static policyRule(rule: Json): Json {
        if (rule.call !== undefined) return { call: rule.call };
        const { match, set, action, ...rest } = rule;
        const m =
            match &&
            Migrate.clean({
                ...match,
                through_as: undefined,
                community: undefined,
                as_path_contains: match.through_as,
                standard_community: match.community,
            });
        const s =
            set &&
            Migrate.clean({
                ...set,
                communities: undefined,
                add_communities: undefined,
                remove_communities: undefined,
                standard_communities: set.communities,
                add_standard_communities: set.add_communities,
                remove_standard_communities: set.remove_communities,
            });
        return Migrate.clean({ ...rest, if: m, set: s, then: action });
    }

    private static staticRoute({ via, table, ...rest }: Json): Json {
        return Migrate.clean({ ...rest, next_hop: via, routing_table: table });
    }

    private static neighbor({ import: imp, export: exp, families, table, group, ...rest }: Json): Json {
        return Migrate.clean({
            ...rest,
            import_policy: imp,
            export_policy: exp,
            address_families: families,
            routing_table: table,
            neighbor_group: group,
        });
    }

    private static addresses(list: Json): Json {
        return list?.map((a: Json) => (typeof a === "string" ? a : Migrate.clean({ address: a.address, peer_address: a.peer })));
    }

    private static routed(x: Json): Json {
        const { lag, acl, local, remote, members, addresses: list, ...rest } = x;
        return (
            Migrate.clean({
                ...rest,
                addresses: Migrate.addresses(list),
                in_lag: lag,
                ingress_acl: acl,
                local_address: local,
                remote_address: remote,
                member_interfaces: members,
            }) ?? {}
        );
    }

    private static deviceNotes(d: Json): string[] {
        const notes: string[] = [];

        for (const [name, rules] of Object.entries<Json>(d.policies ?? {})) {
            const described = (rules as Json[]).filter((rule) => rule.call !== undefined && rule.description !== undefined).length;
            if (described)
                notes.push(
                    `Route policy \`${name}\`: ${described} \`call\` rule(s) had a description. Version 1 has no description in a \`call\` rule, thus Circuit removed it.`
                );
        }

        return notes;
    }

    static async load(folder: string, config: string): Promise<{ network: V0Network; checks: Record<string, unknown> }> {
        const path = resolve(folder, config);
        if (!existsSync(path))
            Ui.fail(
                `The folder ${folder} has no ${config}. Give the folder of the 0.x project, or give its config file with \`--config\`.`
            );

        const installed = join(folder, "node_modules", "@takodotid", "circuit", "package.json");
        if (readFileSync(path, "utf8").includes("@takodotid/circuit") && !existsSync(installed)) {
            Ui.fail(
                `${folder} has no \`node_modules/@takodotid/circuit\`. First install the packages of the 0.x project: run \`npm install\` or \`bun install\` in that folder.`
            );
        }

        let module: Json;
        try {
            module = await import(pathToFileURL(path).href);
        } catch (error) {
            Ui.fail(`Circuit cannot read the 0.x config: ${(error as Error).message}`);
        }

        const network = module.default as V0Network | undefined;
        if (!network || !Array.isArray(network.devices))
            Ui.fail(`${config} does not export a network. It must have \`export default defineNetwork({ devices: [...] })\`.`);

        let checks: Record<string, unknown> = {};
        try {
            const helpers = join(dirname(installed), "src", "helpers", "index.ts");
            if (existsSync(helpers)) checks = (await import(pathToFileURL(helpers).href)).Checks ?? {};
        } catch {
            checks = {};
        }

        return { network, checks };
    }

    static convert(network: V0Network, v0Checks: Record<string, unknown> = {}): Migrated {
        const notes: Record<string, string[]> = { [Migrate.NETWORK_NOTES]: [] };
        const files: Record<string, string> = {};
        const name = network.asn ? `as${network.asn}` : "network";

        const siteOf = (device: Json) => network.site?.(device) ?? Migrate.DEFAULT_SITE;
        if (!network.site)
            notes[Migrate.NETWORK_NOTES]!.push(
                `The 0.x network has no \`site\`. Thus all devices are at \`${Migrate.DEFAULT_SITE}\`. Rename this site in \`circuit.ts\`, and rename its folder in \`sites/\`.`
            );

        const withOldPorts = network.devices.map((d) => {
            const site = siteOf(d);
            const device = Migrate.device(d, site, (certificate, pem) => {
                const path = `certificates/${d.name}-${certificate}.pem`;
                files[path] = pem;
                return path;
            });

            const role = network.netbox?.device?.(d).role;
            if (role) device.role = role;

            notes[d.name] = Migrate.deviceNotes(d);
            return { site, device };
        });
        const hardware = withOldPorts.map(({ device }) => device);
        const devices = withOldPorts.map(({ site, device }) => ({ site, device: PortNumbering.renumbered(device, hardware) }));

        const checks: Record<string, true> = {};
        let own = 0;
        for (const check of network.checks ?? []) {
            const builtIn = Object.entries(Migrate.CHECK_NAMES).find(([v0]) => v0Checks[v0] === check)?.[1];
            if (builtIn) checks[builtIn] = true;
            else own++;
        }
        if (own) {
            notes[Migrate.NETWORK_NOTES]!.push(
                `${own} check(s) in \`checks\` are not in v1, because they are your code or \`Checks.trustBoundary\`. Write your checks again in \`circuit.ts\`. For \`trustBoundary\`, use the built-in check \`untrusted_vlans\`.`
            );
        }

        if (network.communities?.length) {
            notes[Migrate.NETWORK_NOTES]!.push(
                `The 0.x network had ${network.communities.length} communities in \`communities\`. Version 1 uses a community scheme, in \`communities\` of \`circuit()\`. Write the scheme manually, from these communities:`,
                ...network.communities.map((entry) => `    - \`${entry.community}\`: ${entry.description}`)
            );
        }

        if (network.netbox?.device)
            notes[Migrate.NETWORK_NOTES]!.push(
                "NetBox: the `role` of each device comes from `netbox.device`. Version 1 always uses the model as the `device_type`."
            );

        const integrations = Migrate.clean({
            peeringdb: network.peeringdb && { api_key: network.peeringdb.api_key },
            librenms: network.librenms && { url: network.librenms.url, api_token: network.librenms.api_token },
            netbox: network.netbox && { url: network.netbox.url, api_token: network.netbox.api_token },
        });

        const sites = Object.fromEntries([...new Set(devices.map((entry) => entry.site))].sort().map((site) => [site, {}]));
        const settings = Migrate.clean({
            asn: network.asn,
            sites,
            checks: Migrate.clean(checks),
            integrations,
        });

        return { name, settings, devices, files, notes };
    }

    static print(value: Json, indent = ""): string {
        const inner = `${indent}    `;

        if (value === null || typeof value !== "object") return JSON.stringify(value);

        if (!Array.isArray(value)) {
            const keys = Object.keys(value);
            if (keys.length === 1 && typeof value.secret === "string") return `secret(${JSON.stringify(value.secret)})`;
            if (keys.length === 1 && typeof value.secret_file === "string") return `secretFile(${JSON.stringify(value.secret_file)})`;
        }

        if (Array.isArray(value) ? !value.length : !Object.keys(value).length) return Array.isArray(value) ? "[]" : "{}";

        const flat = Array.isArray(value)
            ? `[${value.map((item) => Migrate.print(item, inner)).join(", ")}]`
            : `{ ${Object.entries(value)
                  .map(([key, item]) => `${Migrate.key(key)}: ${Migrate.print(item, inner)}`)
                  .join(", ")} }`;

        if (!flat.includes("\n") && flat.length + indent.length <= Migrate.MAX_LINE_CHARS) return flat;

        const lines = Array.isArray(value)
            ? value.map((item) => `${inner}${Migrate.print(item, inner)},`)
            : Object.entries(value).map(([key, item]) => `${inner}${Migrate.key(key)}: ${Migrate.print(item, inner)},`);
        const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
        return `${open}\n${lines.join("\n")}\n${indent}${close}`;
    }

    private static key(key: string): string {
        return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
    }

    static write(out: string, migrated: Migrated, from: { root: string; password?: string }): void {
        if (existsSync(out) && readdirSync(out).length) Ui.fail(`${out} is not empty. Give an empty folder with \`--out\`.`);

        mkdirSync(join(out, "sites"), { recursive: true });
        mkdirSync(join(out, "tenants"), { recursive: true });

        writeFileSync(
            join(out, "circuit.ts"),
            `// The network, from Circuit 0.x. MIGRATION.md shows the tasks that you must do manually.\n\nexport const ${migrated.name} = circuit(${Migrate.print(migrated.settings)});\n`
        );

        for (const { site, device } of migrated.devices) {
            mkdirSync(join(out, "sites", site), { recursive: true });
            writeFileSync(
                join(out, "sites", site, `${device.name}.ts`),
                `import { ${migrated.name} } from "../../circuit";\n\nexport default ${migrated.name}.device(${Migrate.print(device)});\n`
            );
        }

        for (const [path, text] of Object.entries(migrated.files)) {
            mkdirSync(join(out, dirname(path)), { recursive: true });
            writeFileSync(join(out, path), text);
        }

        writeFileSync(join(out, "sites", "README.md"), Setup.SITES_README);
        writeFileSync(join(out, "tenants", "README.md"), Setup.TENANTS_README);
        writeFileSync(join(out, ".gitignore"), Setup.GITIGNORE);
        writeFileSync(join(out, "tsconfig.json"), EditorTypes.TSCONFIG);
        EditorTypes.write(out);
        Setup.writeNotice(out);
        PortNumbering.record(out);

        Migrate.writeSecrets(out, from);
    }

    private static writeSecrets(out: string, from: { root: string; password?: string }): void {
        const source = join(from.root, ".env");
        if (from.password === undefined || !existsSync(source)) return;

        const file = SecretsFile.at(out);
        file.unlock(from.password);
        const skipped: string[] = [];
        for (const [name, value] of Object.entries(parseEnv(readFileSync(source, "utf8")) as Record<string, string>)) {
            if (name.startsWith("DOTENV_") || name === SecretsFile.PASSWORD || !value) continue;
            if (value.startsWith("encrypted:")) skipped.push(name);
            else file.set(name, value);
        }
        if (skipped.length)
            Ui.warn(
                `Circuit did not copy these secrets, because they are encrypted in the \`.env\` file of 0.x: ${skipped.join(", ")}. Set each one with \`circuit secrets set NAME\`.`
            );
    }

    private static secretFiles(value: Json, found = new Set<string>()): Set<string> {
        if (value && typeof value === "object") {
            if (typeof value.secret_file === "string") found.add(value.secret_file);
            for (const item of Object.values(value)) Migrate.secretFiles(item, found);
        }
        return found;
    }

    static report(migrated: Migrated, found: string[]): string {
        const lines = [
            "# Project from Circuit 0.x",
            "",
            "`circuit migrate` wrote this project from a Circuit 0.x project. Each item below is a task that you must do manually. After you complete them, delete this file.",
            "",
            "The project does not have the snapshots of 0.x (`.circuit/state`), because v1 reads each device before it makes a plan.",
        ];

        const files = [...Migrate.secretFiles(migrated.devices.map((entry) => entry.device)), ...Migrate.secretFiles(migrated.settings)];
        if (files.length)
            migrated.notes[Migrate.NETWORK_NOTES]!.push(
                `Put the files that \`secretFile()\` uses in this folder, and do not commit them: ${files.map((file) => `\`${file}\``).join(", ")}.`
            );

        if (migrated.notes[Migrate.NETWORK_NOTES]!.length)
            lines.push(
                "",
                "## The network",
                "",
                ...migrated.notes[Migrate.NETWORK_NOTES]!.map((note) => (note.startsWith("    ") ? note : `- ${note}`))
            );

        for (const { device } of migrated.devices) {
            const notes = migrated.notes[device.name] ?? [];
            if (notes.length) lines.push("", `## ${device.name}`, "", ...notes.map((note) => `- ${note}`));
        }

        lines.push("", "## Errors and warnings", "");
        if (found.length)
            lines.push(
                "An error stops `diff` and `apply`, but a warning does not. Correct each error, and then run `circuit validate`.",
                "",
                ...found.map((line) => `- ${line}`)
            );
        else
            lines.push("The project has no errors and no warnings. Before the first `apply`, run `circuit diff <device>` for each device.");

        return `${lines.join("\n")}\n`;
    }

    static async findings(out: string): Promise<string[]> {
        try {
            const read = await Project.read(out);
            return [
                ...read.warnings.map((warning) => `warning: ${warning.message}`),
                ...read.networks.flatMap((network) =>
                    Checks.run(Object.values(network.devices), network.settings.checks).map(
                        (finding) => `${finding.level}: ${finding.device ? `${finding.device}: ` : ""}${finding.message}`
                    )
                ),
            ];
        } catch (error) {
            if (error instanceof ProjectError) return error.lines;
            throw error;
        }
    }

    static async run(folder: string, options: { out?: string; config: string; yes: boolean }): Promise<void> {
        const root = resolve(process.cwd(), folder);
        const out = resolve(process.cwd(), options.out ?? `${root}-v1`);
        if (existsSync(out) && readdirSync(out).length) Ui.fail(`${out} is not empty. Give an empty folder with \`--out\`.`);

        const { network, checks } = await Ui.step("Read the Circuit 0.x project", () => Migrate.load(root, options.config));
        const migrated = Migrate.convert(network, checks);

        let copyEnv = false;
        if (existsSync(join(root, ".env"))) {
            if (options.yes) copyEnv = true;
            else if (Ui.interactive)
                copyEnv = await Ui.confirm("Encrypt the values of the 0.x `.env` file, and add them to the secrets of the new project?");
        }

        let password: string | undefined;
        if (copyEnv) {
            password = process.env[SecretsFile.PASSWORD];
            if (password?.startsWith("op://")) password = OnePassword.read(password, "The secrets password");
            password ||= await SecretsPassword.choose(SecretsFile.at(out), "a password for the secrets of the new project");
        }

        await Ui.step(`Write ${migrated.devices.length} device(s) to ${out}`, async () =>
            Migrate.write(out, migrated, { root, ...(password !== undefined ? { password } : {}) })
        );

        const found = await Ui.step("Check the new project", () => Migrate.findings(out));
        writeFileSync(join(out, "MIGRATION.md"), Migrate.report(migrated, found));

        Ui.done(
            `${basename(out)} has ${migrated.devices.length} device(s)${copyEnv ? `, and the encrypted values of the .env file in ${SecretsFile.DEFAULT}` : ""}.`
        );
        Ui.note(
            [
                `cd ${out}`,
                "Do the tasks in `MIGRATION.md`.",
                copyEnv
                    ? "Keep the password of the secrets in your password manager. If it is in 1Password, run `circuit secrets password --1password op://vault/item/field`."
                    : "Set each secret with `circuit secrets set NAME`.",
                "Run `circuit validate`, and then `circuit diff <device>` for each device.",
            ].join("\n"),
            "Next"
        );
    }
}
