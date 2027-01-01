import type { Client, ClientChannel } from "ssh2";
import type { Neighbor } from "../../core/cabling";
import { Secrets } from "../../core/secrets";
import type { Device } from "../../model";
import { ConsoleShell, SerialConsole } from "../../transport/console";
import type { ConsoleDialect } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import { Catalog } from "../../core/catalog";
import { LineDiff } from "../line-diff";
import type { Dialect, Entry, Group } from "../line-diff";
import { BgpHealth } from "../bgp-health";
import { Platform } from "../platform";
import type {
    ApplyOptions,
    BgpSession,
    HealthCheck,
    HealthOptions,
    OsSupport,
    Plan,
    ReadOptions,
    ReadSession,
    Step,
    Tool,
} from "../platform";
import { VrpLearn } from "./learn";
import { VrpAaa } from "./aaa";
import { VrpBgp } from "./bgp";
import { VrpBgpSessions } from "./bgp-sessions";
import { VrpDhcp } from "./dhcp";
import { VrpDhcpv6 } from "./dhcpv6";
import { VrpEvpn } from "./evpn";
import { VrpIsis } from "./isis";
import { VrpMarking } from "./marking";
import { VrpMonitoring } from "./monitoring";
import { VrpMpls } from "./mpls";
import { VrpNetStream } from "./netstream";
import { VrpOspf } from "./ospf";
import { VrpProbes } from "./probes";
import { VrpQos } from "./qos";
import { VrpRemovals } from "./removals";
import { VrpRender } from "./render";
import { VrpRoutedPorts } from "./routed-ports";
import { VrpRouterAdvertisement } from "./router-advertisement";
import { VrpSwitching } from "./switching";
import { VrpRoutes } from "./routes";
import { VrpUnsupported } from "./unsupported";
import { VrpUsers } from "./users";
import { VrpVrrp } from "./vrrp";

export class Vrp extends Platform {
    static readonly CONSOLE: ConsoleDialect = {
        login: /Username:\s*$/i,
        password: /Password:\s*$/i,
        prompt: /<[^>\n]+>\s*$/,
        logout: "quit",
        refused: /The password is invalid/i,
        others: [
            [/Please Press ENTER\.?\s*$/i, "\n"],
            [/Change now\? ?\[Y\/N\]:?\s*$/i, "N\n"],
            [/\[~?\*?[^\]\n]+\]\s*$/, "return\n"],
        ],
    };

    private static readonly DEVICE_FACTS = [
        "!",
        "device ",
        "system resource",
        "drop-profile default",
        "dcb ",
        "diffserv domain default",
        "vlan reserved",
        "interface MEth",
        "interface NULL",
        "stack",
        "vm-manager",
        "return",
        "authentication-scheme default",
        "authorization-scheme default",
        "accounting-scheme default",
        "Info:",
        "snmp-agent local-engineid",
    ];

    private static readonly UNDO_BY_KEYWORD =
        /^(description|name|port default vlan|port link-type|port trunk pvid vlan|set authentication password|eth-trunk|ssh server cipher|ssh server hmac|ssh server key-exchange|info-center max-logfile-number|info-center source default channel \d+ log level|info-center loghost \S+(?: vpn-instance \S+)?|alarm \S+ severity|ip route-static bfd \S+|mac-address limit|mac-address learning disable|qinq protocol|ospf timer hello|ospf timer dead|ospf authentication-mode|ospf dr-priority|ospf network-type|stub|nssa|default-cost|default-domain admin|cmd recording-scheme|hwtacacs server source-ip|recording-mode)\b/;

    private static readonly REPLACED_IN_PLACE = /^(ip route-static bfd \S+|qos car (?!inbound )\S+) /;

    private static readonly DIALECT: Dialect = {
        block: /^(interface |vlan \d+$|acl (?:number|name|ipv6) |bridge-domain |diffserv domain |aaa$|user-interface |ospf \d+|isis \d+$|ip vpn-instance |ip pool |bfd$|alarm$|route-policy |bgp |traffic (?:classifier|behavior|policy) |ipv[46]-family$)/,
        indented: true,
        terminator: "#",
        ignore: (line) =>
            line === "domain default" ||
            (Vrp.DEVICE_FACTS.some((fact) => line.startsWith(fact)) && !line.startsWith(VrpRoutedPorts.RESERVED)),
        undo: Vrp.undo,
        leave: "quit",
        first: /^(authentication-mode|network-entity) /,
        canon: Vrp.canon,
        order: Vrp.order,
        head: (line) =>
            VrpBgp.head(line) ??
            VrpMpls.head(line) ??
            VrpMarking.head(line) ??
            VrpIsis.head(line) ??
            VrpOspf.head(line) ??
            VrpDhcpv6.head(line) ??
            VrpNetStream.head(line) ??
            VrpSwitching.head(line) ??
            VrpMonitoring.head(line) ??
            VrpUsers.head(line) ??
            Vrp.head(line),
    };

    private static readonly BLOCK_ORDER = [
        /^(ip vpn-instance|vlan |acl |radius server group|hwtacacs server template|aaa|bfd|dhcpv6 pool )/,
        /^traffic (classifier|behavior) /,
        /^traffic policy /,
        /^diffserv domain /,
        /^$/,
        /^mpls/,
        /^bridge-domain /,
        /^route-policy /,
        /^isis /,
        /^interface Eth-Trunk/,
        /^interface (?!Vlanif|Nve)/,
        /^interface Vlanif/,
        /^interface Nve/,
        /^ospf /,
        /^bgp /,
    ];

    private static readonly HOST_KEYS = ["ssh-rsa"];

    private static readonly REJECTED = /^\s*Error|Unrecognized command|Incomplete command|Wrong parameter|Too many parameters/m;

    private static readonly INTERACTIVE =
        /^(snmp-agent usm-user v3 \S+ (?:authentication|privacy)-mode \S+) cipher <secret:([A-Za-z0-9_./:-]+)>$/;

    private static readonly NOT_SAVED = "Not saved: a reboot restores the previous configuration.";

    private static readonly READ_COMMAND =
        /^display\s[^?|>]*(?:\|\s*(?:begin|count|exclude|ignore-case|include|last|no-more|section)\b[^?|>]*)*$/;

    private static readonly COMMAND_TIMEOUT_MS = 10_000;
    private static readonly PROMPT_TIMEOUT_MS = 15_000;
    private static readonly LINE_TIMEOUT_MS = 20_000;
    private static readonly SLOW_TIMEOUT_MS = 60_000;
    private static readonly READ_TIMEOUT_MS = 120_000;
    private static readonly PROMPT_SETTLE_MS = 1500;
    private static readonly PASSWORD_SETTLE_MS = 900;
    private static readonly LINE_SETTLE_MS = 800;
    private static readonly SAVE_SETTLE_MS = 2000;
    private static readonly SLOW_SETTLE_MS = 3000;
    private static readonly WRITE_SETTLE_MS = 5000;

    private static readonly ANSWER_CHARS = 300;

    override readonly name = "vrp";

    override readonly os: OsSupport = {
        name: "Huawei VRP",
        versions: "V200R005",
        testedOn: "CE6855-48S6Q-HI, V200R005C00SPC800",
        checked: false,
    };

    override readonly extension = ".cfg";

    override readonly console = Vrp.CONSOLE;
    override readonly hardware = VrpLearn.READER;

    override readonly experimentalTools: readonly Tool[] = ["bgp", "health"];

    override unsupported(device: Device): string[] {
        return VrpUnsupported.of(device);
    }

    override experimental(device: Device): string[] {
        return VrpUnsupported.experimental(device);
    }

    private static head(line: string): string {
        const description = /^rule \d+ description/.exec(line);
        if (description) return description[0];
        if (
            /^(gateway-list|dns-list|excluded-ip-address|static-bind|network-entity|abr-summary|vlink-peer|ipv6 nd ra prefix|dns server|vlan batch|vlan reserved for main-interface|ipv6 address|vrrp vrid \d+ virtual-ip) /.test(
                line
            )
        )
            return line;

        return LineDiff.head(line);
    }

    override render(device: Device): string {
        return VrpRender.of(device);
    }

    override async read(device: Device, _network: readonly Device[] = [], options: ReadOptions = {}): Promise<string> {
        if (options.console) {
            return Vrp.onConsole(device, async (channel) => Vrp.configurationOf(device, await Vrp.dump(channel)));
        }

        const client = await Vrp.login(device);

        try {
            const channel = await Vrp.openShell(client);
            const dump = await Vrp.dump(channel);
            channel.end();

            return Vrp.configurationOf(device, dump);
        } finally {
            client.end();
        }
    }

    override plan(desired: string, current: string, options: ApplyOptions): Plan {
        const compared = LineDiff.compare(desired, current, Vrp.DIALECT);
        const groups = options.secrets ? LineDiff.withSecrets(compared, desired, Vrp.DIALECT) : compared;
        LineDiff.vlanListChange(
            groups,
            "vlan batch ",
            Vrp.batchIds,
            (ids) => [`vlan batch ${VrpRender.vlanBatch(ids)}`],
            (ids) => [`vlan batch ${VrpRender.vlanBatch(ids)}`]
        );

        Vrp.removeLoghosts(groups, desired, current);
        Vrp.replaceRules(groups, desired, current);
        VrpDhcp.rebuild(groups, desired, current, Vrp.DIALECT);
        const probes = VrpProbes.order(groups, desired, current, Vrp.DIALECT);
        VrpDhcpv6.order(groups);
        Vrp.emptyAlarmView(groups, current);
        Vrp.keepReplacedInPlace(groups);
        VrpAaa.order(groups, desired, current, Vrp.DIALECT);
        VrpMarking.order(groups);
        VrpSwitching.muxChange(groups, (list) => Vrp.batchIds(`vlan batch ${list}`), VrpRender.vlanBatch);
        const domains = VrpQos.order(groups, desired, Vrp.DIALECT);
        const keys = Vrp.keySteps(groups, desired, current);
        const reserved = VrpRoutedPorts.order(groups, desired, current, Vrp.DIALECT);
        const problems = [...keys.problems, ...VrpEvpn.problems(desired, current, Vrp.DIALECT), ...reserved.problems];
        if (problems.length) return { steps: [], problems };

        const top = groups.find((group) => group.path.length === 0);
        const removedBatch = top?.remove.find((line) => line.startsWith("vlan batch ")) ?? "";
        const removedIds = removedBatch ? Vrp.batchIds(removedBatch) : [];

        const firstRemovals = [
            ...removedIds.map((id) => `interface Vlanif${id}`).filter((line) => top?.remove.includes(line)),
            ...removedIds.map((id) => `vlan ${id}`).filter((line) => top?.remove.includes(line)),
            ...(removedBatch ? [removedBatch] : []),
        ];

        const unused = VrpBgp.order(groups, desired, Vrp.DIALECT);
        const isis = VrpIsis.removed(top);
        const mpls = VrpMpls.removed(top);

        const leaving = VrpSwitching.leaveMux(groups, current);
        const late = VrpRemovals.taken(top, (line) => Vrp.undo(line));
        if (top) top.remove = top.remove.filter((line) => !firstRemovals.includes(line));
        const through = VrpRoutes.throughInterfaces(top);
        const hosts = VrpSwitching.hostLines(top);

        const planned = LineDiff.steps(
            groups.filter((group) => group.add.length || group.remove.length),
            Vrp.DIALECT
        );

        if (firstRemovals.length) {
            const interfaces = firstRemovals.filter((line) => line.startsWith("interface ")).map((line) => Vrp.undo(line));
            const lists = VrpSwitching.subordinatesFirst(removedIds, current, (list) => Vrp.batchIds(`vlan batch ${list}`));
            const sent = [...interfaces, ...lists.map((ids) => `undo vlan batch ${VrpRender.vlanBatch(ids)}`)];
            planned.unshift({ title: "VLANs no longer used", show: firstRemovals.map((line) => `- ${line}`), send: sent });
        }

        planned.unshift(...leaving);
        VrpRoutes.place(planned, through, (line) => Vrp.undo(line));
        VrpRoutes.place(planned, hosts, (line) => Vrp.undo(line), "Hosts of bound ports");

        planned.push(
            ...late.afterInterfaces,
            ...Vrp.removal("DiffServ domains no longer used", domains),
            ...Vrp.removal("IS-IS no longer used", isis),
            ...Vrp.removal("MPLS no longer used", mpls),
            ...late.afterMpls,
            ...Vrp.removal("Route policies and lists no longer used", unused),
            ...Vrp.removal("ICMP probes no longer used", probes),
            ...reserved.last
        );
        return { steps: VrpVrrp.order([...keys.first, ...planned, ...keys.last]), problems: [] };
    }

    private static removal(title: string, lines: string[]): Step[] {
        return lines.length ? [{ title, show: lines.map((line) => `- ${line}`), send: lines.map((line) => Vrp.undo(line)) }] : [];
    }

    override async apply(device: Device, _network: readonly Device[], plan: Plan, options: ApplyOptions): Promise<void> {
        if (options.console) {
            await Vrp.onConsole(device, async (channel, relogin) => {
                await Vrp.commitPlan(channel, plan);
                await relogin().catch((error: Error) => {
                    throw new Error(`the commit is complete, but a new login on the console failed: ${error.message}. ${Vrp.NOT_SAVED}`);
                });
                await Vrp.save(channel);
            });

            console.log("  committed, logged in again, saved");
            return;
        }

        const client = await Vrp.login(device);
        const channel = await Vrp.openShell(client);

        try {
            await Vrp.commitPlan(channel, plan);

            const proof = await Ssh.retrying(() => Vrp.login(device)).catch(() => undefined);
            if (!proof)
                throw new Error(
                    `the commit is complete, but a new login failed. ${Vrp.NOT_SAVED} Correct the configuration through the open session or the console.`
                );
            proof.end();

            await Vrp.save(channel);
        } finally {
            channel.end();
            client.end();
        }

        console.log("  committed, logged in again, saved");
    }

    override async neighbors(device: Device, _network: readonly Device[] = [], options: ReadOptions = {}): Promise<Neighbor[]> {
        const session = await this.session(device, options);

        try {
            return Vrp.neighborsOf(device, await session.run("display lldp neighbor", Vrp.SLOW_TIMEOUT_MS));
        } finally {
            session.close();
        }
    }

    static neighborsOf(device: Device, output: string): Neighbor[] {
        const ports = Catalog.ports(device.platform, device.model);
        const byName = new Map(ports.map((port) => [Catalog.spell(device.platform, device.model, port), port]));

        const neighbors: Neighbor[] = [];
        let port: string | undefined;
        let remotePort: string | undefined;

        for (const line of output.replace(/\r/g, "").split("\n")) {
            const header = /^(\S+) has \d+ neighbor\(s\)/.exec(line);
            if (header) {
                port = byName.get(header[1]!);
                remotePort = undefined;
                continue;
            }

            const remote = /^Port ID\s*:(.*)$/.exec(line);
            if (remote) remotePort = remote[1]!.trim();

            const system = /^System name\s*:(.*)$/.exec(line)?.[1]?.trim();
            if (port && remotePort && system) neighbors.push({ port, system, remote_port: remotePort });
        }

        return neighbors;
    }

    override bgpSessions(device: Device, session: ReadSession): Promise<BgpSession[]> {
        return VrpBgpSessions.read(device, session);
    }

    override health(device: Device, _plan: Plan, options: HealthOptions = {}): Promise<HealthCheck> {
        return BgpHealth.check(this, device, options);
    }

    override readOnly(command: string): boolean {
        return Vrp.READ_COMMAND.test(command);
    }

    override async session(device: Device, options: ReadOptions = {}): Promise<ReadSession> {
        if (options.console) {
            const opened = await Vrp.openConsole(device);
            const shell = new ConsoleShell(opened.channel, Vrp.CONSOLE, ConsoleShell.SETTLE);

            return {
                run: (command, timeout) => shell.run(command, timeout),
                close: () => {
                    shell.logout();
                    void opened.close();
                },
            };
        }

        const client = await Vrp.login(device);
        const channel = await Vrp.openShell(client).catch((error: Error) => {
            client.end();
            throw error;
        });
        const shell = new ConsoleShell(channel, Vrp.CONSOLE, ConsoleShell.SETTLE);

        return {
            run: (command, timeout) => shell.run(command, timeout),
            close: () => {
                channel.end();
                client.end();
            },
        };
    }

    private static undo(line: string, path: readonly string[] = []): string {
        if (line.startsWith("undo ")) return line.slice("undo ".length);
        if (path[0] === "aaa" && path[1]?.startsWith("domain ")) return `undo ${line.split(" ").slice(0, -1).join(" ")}`;
        const server = VrpAaa.undo(line);
        if (server) return server;
        const routing =
            VrpBgp.undo(line) ??
            VrpMpls.undo(line) ??
            VrpIsis.undo(line, path) ??
            VrpOspf.undo(line) ??
            VrpMarking.undo(line) ??
            VrpQos.undo(line) ??
            VrpRouterAdvertisement.undo(line) ??
            VrpNetStream.undo(line) ??
            VrpMonitoring.undo(line) ??
            VrpUsers.undo(line);
        if (routing) return routing;
        const assigned = /^(ssh user \S+ assign \S+-key) \S+$/.exec(line);
        if (assigned) return `undo ${assigned[1]}`;
        const named = /^(acl (?:ipv6 )?name \S+) advance$/.exec(line);
        if (named) return `undo ${named[1]}`;
        const description = /^rule \d+ description/.exec(line);
        if (description) return `undo ${description[0]}`;
        if (/^rule \d+/.test(line)) return `undo ${line.split(" ").slice(0, 2).join(" ")}`;
        const pool = Vrp.undoInPool(line, path) ?? VrpDhcpv6.undo(line, path) ?? VrpProbes.undo(line, path);
        if (pool) return pool;

        const keyword = Vrp.UNDO_BY_KEYWORD.exec(line);
        if (keyword) return `undo ${keyword[1]}`;
        if (/^ipv6 route-static |^ip route-static /.test(line)) return `undo ${line.replace(/ (preference|description|bfd) .*$/, "")}`;
        const car = /^qos car (inbound|\S+) /.exec(line);
        if (car) return `undo qos car ${car[1]}`;
        if (/^qos lr .* outbound$/.test(line)) return "undo qos lr outbound";
        if (line.startsWith("storm control ")) return `undo ${line.replace(/ (min-rate|max-rate).*$/, "")}`;

        return `undo ${line}`;
    }

    private static undoInPool(line: string, path: readonly string[]): string | undefined {
        if (!path[0]?.startsWith("ip pool ")) return undefined;

        const keyword = /^(network|lease|vpn-instance) /.exec(line);
        if (keyword) return `undo ${keyword[1]}`;
        const binding = /^(static-bind ip-address \S+) /.exec(line);
        return binding ? `undo ${binding[1]}` : undefined;
    }

    private static canon(line: string): string {
        return line
            .replace(/((?:password|community read|-mode \S+(?: key-id)?(?: \d+)?) )(?:irreversible-)?cipher \S+/g, "$1cipher <secret>")
            .replace(/(shared-key(?:-| )cipher) \S+/g, "$1 <secret>");
    }

    private static order(path: string[]): number {
        const header = path[0] ?? "";
        const rank = Vrp.BLOCK_ORDER.findIndex((pattern) => pattern.test(header));

        return rank === -1 ? Vrp.BLOCK_ORDER.length : rank;
    }

    private static removeLoghosts(groups: Group[], desired: string, current: string): void {
        const loghosts = (text: string) => text.split("\n").filter((line) => line.startsWith("info-center loghost "));
        const addressOf = (line: string) => line.split(" ")[2];
        const wanted = new Set(loghosts(desired).map(addressOf));

        let top = groups.find((group) => group.path.length === 0);
        if (!top) {
            top = { path: [], remove: [], add: [] };
            groups.push(top);
        }

        for (const line of loghosts(current)) {
            if (!wanted.has(addressOf(line)) && !top.remove.includes(line)) top.remove.push(line);
        }
    }

    private static replaceRules(groups: Group[], desired: string, current: string): void {
        const existing = LineDiff.entries(current, Vrp.DIALECT);
        const wanted = LineDiff.entries(desired, Vrp.DIALECT);
        const isDescription = (line: string) => /^rule \d+ description /.test(line);

        for (const group of groups) {
            if (!group.path[0]?.startsWith("acl ")) continue;

            const inBlock = (entries: Entry[]) => entries.filter((entry) => entry.path.join("\n") === group.path.join("\n"));
            const rulesUndone = new Set<string>();

            for (const line of group.add) {
                const rule = /^rule \d+ /.exec(line)?.[0];
                if (!rule || isDescription(line)) continue;

                const old = inBlock(existing).find((entry) => entry.line.startsWith(rule) && !isDescription(entry.line));
                if (old && !group.remove.includes(old.line)) group.remove.push(old.line);
                if (old) rulesUndone.add(rule);
            }

            for (const line of group.remove) {
                const rule = /^rule \d+ /.exec(line)?.[0];
                if (rule && !isDescription(line)) rulesUndone.add(rule);
            }

            const undoneWith = (line: string) => [...rulesUndone].some((rule) => line.startsWith(`${rule}description `));
            group.remove = group.remove.filter((line) => !(isDescription(line) && undoneWith(line)));

            for (const { line } of inBlock(wanted)) {
                if (isDescription(line) && undoneWith(line) && !group.add.includes(line)) group.add.push(line);
            }
        }
    }

    private static keepReplacedInPlace(groups: Group[]): void {
        const kind = (line: string) => Vrp.REPLACED_IN_PLACE.exec(line)?.[1];

        for (const group of groups) {
            const added = new Set(group.add.map(kind).filter(Boolean));
            group.remove = group.remove.filter((line) => !added.has(kind(line)));
        }
    }

    private static keyBlocks(text: string): Map<string, string[]> {
        const blocks = new Map<string, string[]>();
        const lines = text.split(/\r?\n/);

        lines.forEach((line, index) => {
            const name = /^rsa peer-public-key (\S+)/.exec(line)?.[1];
            if (!name) return;
            const end = lines.findIndex((other, at) => at > index && other.trim() === "peer-public-key end");
            blocks.set(
                name,
                lines.slice(index, end === -1 ? undefined : end + 1).map((each) => each.trim())
            );
        });

        return blocks;
    }

    private static keySteps(groups: Group[], desired: string, current: string): { first: Step[]; last: Step[]; problems: string[] } {
        const wanted = Vrp.keyBlocks(desired);
        const had = Vrp.keyBlocks(current);
        const first: Step[] = [];
        const last: Step[] = [];
        const problems: string[] = [];

        for (const group of groups) {
            if (group.path[0]?.startsWith("rsa peer-public-key ")) {
                group.add = [];
                group.remove = [];
            }
            if (group.path.length === 0) {
                group.add = group.add.filter((line) => !line.startsWith("rsa peer-public-key "));
                group.remove = group.remove.filter((line) => !line.startsWith("rsa peer-public-key "));
            }
        }

        for (const [name, lines] of wanted) {
            const old = had.get(name);
            if (!old) first.push({ title: `SSH key ${name}`, show: lines.map((line) => `+ ${line}`), send: VrpRender.keyLines(lines) });
            else if (old.join("\n") !== lines.join("\n"))
                problems.push(
                    `The SSH key ${name} changes, and the switch shows a question before it replaces a key. Remove the key and apply. Then add the new key and apply again.`
                );
        }

        for (const name of had.keys()) {
            if (!wanted.has(name))
                last.push({
                    title: `SSH key ${name}, removed`,
                    show: [`- rsa peer-public-key ${name}`],
                    send: [`undo rsa peer-public-key ${name}`],
                });
        }

        return { first, last, problems };
    }

    private static emptyAlarmView(groups: Group[], current: string): void {
        const top = groups.find((group) => group.path.length === 0);
        if (!top?.remove.includes("alarm")) return;

        top.remove = top.remove.filter((line) => line !== "alarm");
        const lines = LineDiff.entries(current, Vrp.DIALECT).filter((entry) => entry.path[0] === "alarm" && entry.path.length === 1);
        groups.push({ path: ["alarm"], remove: lines.map((entry) => entry.line), add: [] });
    }

    private static batchIds(line: string): number[] {
        const words = line.replace(/^vlan batch /, "").split(" ");
        const ids: number[] = [];

        for (let index = 0; index < words.length; index++) {
            const first = Number(words[index]);

            if (words[index + 1] === "to") {
                const last = Number(words[index + 2]);
                for (let id = first; id <= last; id++) ids.push(id);
                index += 2;
            } else {
                ids.push(first);
            }
        }

        return ids;
    }

    private static async login(device: Device): Promise<Client> {
        const { port, user, password, keys } = Secrets.loginOf(device);

        return Ssh.connect({
            host: Ssh.hostOf(device),
            port,
            user,
            password,
            keys,
            hostKeys: Vrp.HOST_KEYS,
        });
    }

    private static async openShell(client: Client): Promise<ClientChannel> {
        const channel = await Ssh.shell(client);
        const banner = await Ssh.readUntil(
            channel,
            (text) => /Change now\? ?\[Y\/N\]/i.test(text) || /<[^>]+>\s*$/.test(text),
            Vrp.PROMPT_TIMEOUT_MS,
            Vrp.PROMPT_SETTLE_MS
        );
        if (/Change now\?/i.test(banner)) await Ssh.send(channel, "N", Vrp.COMMAND_TIMEOUT_MS, Vrp.PROMPT_SETTLE_MS);
        await Vrp.pagingOff(channel);
        return channel;
    }

    private static async pagingOff(channel: ClientChannel): Promise<void> {
        await Ssh.send(channel, "screen-length 0 temporary", Vrp.COMMAND_TIMEOUT_MS, Vrp.PROMPT_SETTLE_MS);
    }

    private static async openConsole(device: Device) {
        const { console, user, password } = SerialConsole.of(device);
        const opened = await SerialConsole.open(console);

        const login = async () => {
            await SerialConsole.login(opened.channel, Vrp.CONSOLE, user, password, console.password_only);
            await Vrp.pagingOff(opened.channel);
        };

        try {
            await login();
        } catch (error) {
            void opened.close();
            throw error;
        }

        return { channel: opened.channel, login, close: opened.close };
    }

    private static async onConsole<T>(
        device: Device,
        work: (channel: ClientChannel, relogin: () => Promise<void>) => Promise<T>
    ): Promise<T> {
        const opened = await Vrp.openConsole(device);

        try {
            const result = await work(opened.channel, opened.login);
            opened.channel.write(`${Vrp.CONSOLE.logout}\n`);
            return result;
        } finally {
            void opened.close();
        }
    }

    private static dump(channel: ClientChannel): Promise<string> {
        return Ssh.send(channel, "display current-configuration", Vrp.READ_TIMEOUT_MS, Vrp.SLOW_SETTLE_MS);
    }

    private static configurationOf(device: Device, dump: string): string {
        const lines = dump.replace(/\r/g, "").split("\n");
        const start = lines.findIndex((line) => line.startsWith("!Software Version"));
        if (start === -1) throw new Error(`${device.name} did not send a configuration`);

        const body = lines.slice(start).filter((line) => !/^<.*>$/.test(line.trim()) && !line.startsWith("!Last configuration"));
        return LineDiff.scrub(`${body.join("\n").trim()}\n`);
    }

    override scrubOutput(text: string): string {
        return LineDiff.scrub(text).replace(/%\^%#\S*?%\^%#/g, "<redacted>");
    }

    private static async sendLine(channel: ClientChannel, line: string): Promise<string> {
        const interactive = Vrp.INTERACTIVE.exec(line.trim());
        if (interactive) {
            const [, command, reference] = interactive;
            const password = Secrets.valueOf(reference!);
            let answer = await Ssh.send(channel, command!, Vrp.PROMPT_TIMEOUT_MS, Vrp.PASSWORD_SETTLE_MS);
            answer += await Ssh.send(channel, password, Vrp.PROMPT_TIMEOUT_MS, Vrp.PASSWORD_SETTLE_MS);
            answer += await Ssh.send(channel, password, Vrp.PROMPT_TIMEOUT_MS, Vrp.PASSWORD_SETTLE_MS);
            return answer;
        }

        let answer = await Ssh.send(channel, Secrets.substitute(line), Vrp.LINE_TIMEOUT_MS, Vrp.LINE_SETTLE_MS);
        if (/\[Y\/N\]/i.test(answer)) answer += await Ssh.send(channel, "Y", Vrp.LINE_TIMEOUT_MS, Vrp.LINE_SETTLE_MS);
        return answer;
    }

    private static async commitPlan(channel: ClientChannel, plan: Plan): Promise<void> {
        try {
            await Ssh.send(channel, "system-view", Vrp.COMMAND_TIMEOUT_MS, Vrp.PROMPT_SETTLE_MS);

            for (const step of plan.steps) {
                for (const line of step.send) {
                    const answer = await Vrp.sendLine(channel, line);
                    if (Vrp.REJECTED.test(answer))
                        throw new Error(`${step.title}: ${line}\n    the device sent: ${answer.trim().slice(0, Vrp.ANSWER_CHARS)}`);
                }
            }

            const committed = await Ssh.send(channel, "commit", Vrp.SLOW_TIMEOUT_MS, Vrp.SLOW_SETTLE_MS);
            if (Vrp.REJECTED.test(committed))
                throw new Error(`the device rejected the commit: ${committed.trim().slice(0, Vrp.ANSWER_CHARS)}`);
            await Ssh.send(channel, "quit", Vrp.COMMAND_TIMEOUT_MS);
        } catch (error) {
            await Ssh.send(channel, "clear configuration candidate", Vrp.COMMAND_TIMEOUT_MS).catch(() => undefined);
            throw error;
        }
    }

    private static async save(channel: ClientChannel): Promise<void> {
        const saving = await Ssh.send(channel, "save", Vrp.LINE_TIMEOUT_MS, Vrp.SAVE_SETTLE_MS);
        if (/\[Y\/N\]/i.test(saving)) await Ssh.send(channel, "Y", Vrp.SLOW_TIMEOUT_MS, Vrp.WRITE_SETTLE_MS);
    }
}
