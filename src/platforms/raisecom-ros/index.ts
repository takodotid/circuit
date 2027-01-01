import type { ClientChannel } from "ssh2";
import type { Neighbor } from "../../core/cabling";
import { Secrets } from "../../core/secrets";
import type { Device, Finding } from "../../model";
import { ConsoleShell, SerialConsole } from "../../transport/console";
import type { ConsoleDialect } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import { Derive } from "../../core/derive";
import { LineDiff } from "../line-diff";
import type { Dialect, Group } from "../line-diff";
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
import { BgpHealth } from "../bgp-health";
import { RaisecomRosLearn } from "./learn";
import { RaisecomRosBgp } from "./bgp";
import { RaisecomRosBgpSessions } from "./bgp-sessions";
import { RaisecomRosIsis } from "./isis";
import { RaisecomRosLldp } from "./lldp";
import { RaisecomRosOspf } from "./ospf";
import { RaisecomRosQos } from "./qos";
import { RaisecomRosRender } from "./render";
import { RaisecomRosServices } from "./services";
import { RaisecomRosSwitching } from "./switching";
import { RaisecomRosUndo } from "./undo";
import { RaisecomRosUnsupported } from "./unsupported";

/** `fresh` logs in again, which shows that the applied configuration does not prevent a login. */
export type Session = { channel: ClientChannel; close: () => void; fresh: () => Promise<Session> };

export class RaisecomRos extends Platform {
    static readonly CONSOLE: ConsoleDialect = {
        login: /login:\s*$/i,
        password: /password:\s*$/i,
        prompt: /[#>]\s*$/,
        logout: "exit",
        others: [[/\(config[^)\n]*\)#\s*$/, "end\n"]],
    };

    private static readonly NOT_CONFIGURATION = [
        "Being processed",
        "System current configuration",
        "recv-mode",
        "mpls te periodic-flooding",
        "spanning-tree region-configuration",
        "interface NULL",
        "ip rarp",
        "quit",
        "config",
        "exit",
        "portswitch",
        "speed auto",
        "duplex auto",
        "address-family",
        "policy vpn-target",
    ];

    private static readonly DIALECT: Dialect = {
        block: /^(interface |access-list |router (?:ospf|isis|bgp) |route-map |bfd \d+ bind |ip vrf (?!forwarding )|ip dhcp server pool |mls qos mapping )/,
        indented: false,
        terminator: "!",
        ignore: (line) => line.startsWith("!") || RaisecomRos.NOT_CONFIGURATION.some((text) => line.startsWith(text)),
        undo: RaisecomRosUndo.of,
        leave: "exit",
        first: /^snmp-server access-list /,
        canon: (line) =>
            line
                .replace(new RegExp(RaisecomRos.CLEAR_KEY.source), "$1 <secret>")
                .replace(/password (cipher )?(\S+)/, "password <secret>")
                .replace(/community <secret:\w+>/, "community <redacted>")
                .replace(
                    /^snmp-server user (\S+) (?:authentication|authkey) (\S+) \S+ (?:privacy|privkey)\s+(\S+) \S+$/,
                    "snmp-server user $1 $2 $3 <secret>"
                )
                .replace(/ track bfd-session (\d+)$/, " track bfd $1")
                .replace(/^(ip route .*) NULL 0$/, "$1 null 0")
                .replace(/^(snmp-server access \S+ read \S+) notify internet (usm \S+)$/, "$1 $2")
                .replace(new RegExp(RaisecomRos.TRAP_COMMUNITY.source), "$1 <secret>"),
        order: RaisecomRos.order,
        head: (line) =>
            /^(address|gateway|lease expired|dns-server \S+ secondary|dns-server) /
                .exec(line)?.[1]
                ?.replace(/ \S+ secondary$/, " secondary") ??
            RaisecomRosBgp.head(line) ??
            RaisecomRosIsis.head(line) ??
            RaisecomRosQos.head(line) ??
            LineDiff.head(line),
    };

    private static readonly TRAP_COMMUNITY = /^(snmp-server host \S+ version 2c) \S+/gm;

    private static readonly PRIVILEGED = /^(hostname|user name|enable password) /;

    private static readonly BLOCK_ORDER = [
        /^route-map /,
        /^interface port-channel/,
        /^interface /,
        /^router ospf/,
        /^router isis/,
        /^router bgp/,
        /^bfd /,
    ];

    private static readonly CLEAR_KEY =
        /^(\s*(?:ip ospf authentication-key (?:md5 \d+|simple) 0|neighbor \S+ password|(?:area-password|domain-password|isis password) (?:md5|clear))) \S+$/gm;

    private static readonly HOST_KEYS = ["ssh-rsa"];

    private static readonly DUMP_QUIET_MS = 30_000;
    private static readonly DUMP_LIMIT_MS = 150_000;
    private static readonly DUMP_ATTEMPTS = 3;

    private static readonly DRAIN_TIMEOUT_MS = 30_000;
    private static readonly DRAIN_SETTLE_MS = 6000;

    private static readonly COMMAND_TIMEOUT_MS = 10_000;
    private static readonly PROMPT_TIMEOUT_MS = 15_000;
    private static readonly LINE_TIMEOUT_MS = 20_000;
    private static readonly LOGIN_TIMEOUT_MS = 30_000;
    private static readonly SLOW_TIMEOUT_MS = 60_000;
    private static readonly SETTLE_MS = 1000;
    private static readonly VERSION_SETTLE_MS = 1500;
    private static readonly LINE_SETTLE_MS = 2000;
    private static readonly WRITE_SETTLE_MS = 3000;

    private static readonly SHOWN_ANSWER_CHARS = 300;

    private static readonly REJECTED_ANSWER =
        /^(%|Error|Incomplete|Unrecognized|Exceed|Malformed|Parameter is error|Conflict)|can not|cannot |can't |is in use|Wrong parameter|invalid|unsuccessful|overlaps|illegal|has existed|Please delete|failed|already exists in AS|does not support|being used/im;

    private static readonly MUST_CONFIRM = /^(portswitch|no portswitch|switchport trunk allowed vlan|switchport mode)/;

    private static readonly ACL_RELEASE = /^no (\S+ access-list \d+)$/;

    private static readonly VRF_BLOCK = /^ip vrf (?!forwarding )/;

    private static readonly IP_SETTING = /^(ip (?!vrf forwarding )|ipv6 |isis |vrrp )/;

    private static readonly OSPF_TIMER = /^ip ospf (hello|dead)-interval /;

    private static readonly STANDALONE = /^(logging host|snmp-server access-list|snmp-server host) /;

    private static readonly SWITCH_WIDE_SERVICES = ["ip dhcp snooping", RaisecomRosSwitching.ARP_INSPECTION, ...RaisecomRosServices.RELAY];

    private static readonly COMMUNITY_VLANS = "private-vlan community vlan ";

    private static readonly PRIVATE_VLAN_REMOVAL_ORDER = [
        /^private-vlan association /,
        /^private-vlan community /,
        /^private-vlan isolated /,
        /^private-vlan primary /,
    ];

    private static readonly SHOW_WITHOUT_QUESTION_MARK = /^show\s[^?]*$/;

    override readonly name = "raisecom-ros";

    override readonly os: OsSupport = {
        name: "Raisecom ROS",
        versions: "6.5",
        testedOn: "RAX721-C-6C48, ROS 6.5.2",
        checked: false,
    };

    override readonly extension = ".txt";

    override readonly console = RaisecomRos.CONSOLE;
    override readonly hardware = RaisecomRosLearn.READER;

    override readonly experimentalTools: readonly Tool[] = ["bgp", "health"];

    override unsupported(device: Device): string[] {
        return RaisecomRosUnsupported.of(device);
    }

    override experimental(device: Device): string[] {
        const found: string[] = [];
        if (device.switching?.dhcp_snooping) found.push("switching.dhcp_snooping");

        for (const { where, settings } of Derive.switchedHolders(device)) {
            if (typeof settings.stp === "object" && settings.stp.bpdu_guard) found.push(`${where}.stp.bpdu_guard`);
            if (settings.dhcp_trusted) found.push(`${where}.dhcp_trusted`);
        }

        for (const { where, kind, settings } of Derive.holders(device))
            if ((kind === "ethernet" || kind === "vlan_interface") && settings.urpf?.ipv4) found.push(`${where}.urpf.ipv4`);

        return [
            ...found,
            ...RaisecomRosOspf.experimental(device),
            ...RaisecomRosBgp.experimental(device),
            ...RaisecomRosSwitching.experimental(device),
            ...RaisecomRosServices.experimental(device),
            ...RaisecomRosQos.experimental(device),
        ];
    }

    override checks(device: Device): Finding[] {
        if (!device.system?.ntp?.servers.length || device.services?.ntp_server) return [];

        const message =
            "system.ntp: the switch also replies to time queries from other hosts, and Raisecom ROS has no setting that stops this. Write services.ntp_server: true to show that you accept it";
        return [{ level: "warning", device: device.name, message }];
    }

    override render(device: Device): string {
        return RaisecomRosRender.of(device);
    }

    override async read(device: Device, _network: readonly Device[], options: ReadOptions = {}): Promise<string> {
        const { channel, close } = await RaisecomRos.open(device, options);

        try {
            let dump = "";
            for (let attempt = 1; ; attempt++) {
                dump = await RaisecomRos.dump(channel);
                if (/[#>]\s*$/.test(dump.replace(/\r/g, "").trimEnd())) break;
                if (attempt === RaisecomRos.DUMP_ATTEMPTS)
                    throw new Error(`${device.name} sent only a part of its configuration three times`);
                await Ssh.send(channel, "", RaisecomRos.DRAIN_TIMEOUT_MS, RaisecomRos.DRAIN_SETTLE_MS);
            }
            const lines = dump.replace(/\r/g, "").split("\n");
            const start = lines.findIndex((line) => line.trim().startsWith("!ROS version"));
            if (start === -1) throw new Error(`${device.name} sent no configuration`);

            const body = lines.slice(start).filter((line) => line.startsWith("!") || !/[#>]\s*$/.test(line.trim()));
            const text = body
                .join("\n")
                .replace(/^!(System (up )?time|Boot times):.*\n/gm, "")
                .trim();
            return RaisecomRos.hideKeys(`${text}\n`);
        } finally {
            close();
        }
    }

    private static dump(channel: ClientChannel): Promise<string> {
        const ended = (text: string) => {
            const clean = text.replace(/\r/g, "").trimEnd();
            return clean.includes("!ROS version") && /\n[^\n]*[#>]$/.test(clean);
        };

        return new Promise((done) => {
            let output = "";
            let quiet: ReturnType<typeof setTimeout>;
            let settle: ReturnType<typeof setTimeout> | undefined;

            const finish = () => {
                clearTimeout(quiet);
                clearTimeout(settle);
                clearTimeout(limit);
                channel.removeListener("data", onData);
                done(output);
            };

            const onData = (chunk: Buffer) => {
                output += chunk.toString("utf8");
                clearTimeout(quiet);
                clearTimeout(settle);
                quiet = setTimeout(finish, RaisecomRos.DUMP_QUIET_MS);
                if (ended(output)) settle = setTimeout(finish, RaisecomRos.SETTLE_MS);
            };

            const limit = setTimeout(finish, RaisecomRos.DUMP_LIMIT_MS);
            quiet = setTimeout(finish, RaisecomRos.DUMP_QUIET_MS);
            channel.on("data", onData);
            channel.write("show running-config\n");
        });
    }

    override async neighbors(device: Device, _network: readonly Device[], options: ReadOptions = {}): Promise<Neighbor[]> {
        const session = await this.session(device, options);

        try {
            return RaisecomRosLldp.remotes(await session.run("show lldp remote detail", RaisecomRos.SLOW_TIMEOUT_MS), device);
        } finally {
            session.close();
        }
    }

    override scrubOutput(text: string): string {
        return RaisecomRos.hideKeys(text);
    }

    private static hideKeys(text: string): string {
        return LineDiff.scrub(text)
            .replace(/(authkey \S+|privkey\s+\S+) \S+/g, "$1 <redacted>")
            .replace(RaisecomRos.CLEAR_KEY, "$1 <redacted>")
            .replace(RaisecomRos.TRAP_COMMUNITY, "$1 <redacted>");
    }

    override plan(desired: string, current: string, options: ApplyOptions): Plan {
        const compared = LineDiff.compare(desired, current, RaisecomRos.DIALECT);
        const groups = options.secrets ? LineDiff.withSecrets(compared, desired, RaisecomRos.DIALECT) : compared;

        const existing = LineDiff.entries(current, RaisecomRos.DIALECT);

        for (const group of groups) {
            if (!group.path[0]?.startsWith("access-list ")) continue;

            for (const line of group.add) {
                const number = /^rule (\d+) /.exec(line)?.[1];
                if (!number) continue;

                const old = existing.find(
                    (entry) =>
                        entry.path.join("\n") === group.path.join("\n") && entry.line.startsWith(`rule ${number} `) && entry.line !== line
                );
                if (old && !group.remove.includes(old.line)) group.remove.push(old.line);
            }
        }

        const canon = RaisecomRos.DIALECT.canon;
        const wantedLines = new Set(LineDiff.entries(desired, RaisecomRos.DIALECT).map((entry) => canon(entry.line)));
        const gone = existing.filter(
            (entry) => !entry.path.length && RaisecomRos.STANDALONE.test(entry.line) && !wantedLines.has(canon(entry.line))
        );

        if (gone.length) {
            let top = groups.find((group) => !group.path.length);
            if (!top) groups.push((top = { path: [], remove: [], add: [] }));
            for (const entry of gone) if (!top.remove.includes(entry.line)) top.remove.push(entry.line);
        }

        const top = groups.find((group) => !group.path.length);
        const lateRouting = [...RaisecomRosIsis.removed(top), ...RaisecomRosBgp.order(groups, desired)];
        const qosMaps = RaisecomRosQos.removed(top);

        LineDiff.vlanListChange(
            groups,
            "create vlan ",
            RaisecomRos.createdVlanIds,
            (ids) => [`create vlan ${RaisecomRosRender.vlanList(ids)} active`],
            (ids) => ids.map((id) => `vlan ${id}`)
        );

        LineDiff.vlanListChange(
            groups,
            RaisecomRos.COMMUNITY_VLANS,
            (line) => RaisecomRos.vlanIdsOf(line.slice(RaisecomRos.COMMUNITY_VLANS.length)),
            (ids) => [`${RaisecomRos.COMMUNITY_VLANS}${RaisecomRosRender.vlanList(ids)}`],
            (ids) => [`${RaisecomRos.COMMUNITY_VLANS}${RaisecomRosRender.vlanList(ids)}`]
        );

        const switched = RaisecomRos.switchedPorts(current);
        for (const group of groups) {
            const isPort = group.path[0]?.startsWith("interface ") ?? false;
            const switches = group.add.some((line) => line.startsWith("switchport") || line.startsWith("port-channel"));
            const routes = group.add.some((line) => line.startsWith("ip address "));
            if (isPort && switches) group.add.unshift("portswitch");
            else if (routes && switched.has(group.path[0]!)) group.add.unshift("no portswitch");
        }

        const wanted = LineDiff.entries(desired, RaisecomRos.DIALECT);
        for (const group of groups) {
            const changed = [...group.add, ...group.remove];
            const reset = changed.some((line) => line.startsWith("ip vrf forwarding "))
                ? RaisecomRos.IP_SETTING
                : changed.some((line) => line.startsWith("ip ospf network "))
                  ? RaisecomRos.OSPF_TIMER
                  : undefined;
            if (!reset) continue;

            const settings = wanted
                .filter((entry) => entry.path.join("\n") === group.path.join("\n") && reset.test(entry.line))
                .map((entry) => entry.line);
            group.add = [...group.add.filter((line) => !settings.includes(line)), ...settings];
        }

        const lagAndVrfRemovals: string[] = [];
        const removesLagOrVrf = (line: string) => line.startsWith("interface port-channel") || RaisecomRos.VRF_BLOCK.test(line);

        for (const group of groups) {
            if (group.path.length) continue;
            lagAndVrfRemovals.push(...group.remove.filter(removesLagOrVrf));
            group.remove = group.remove.filter((line) => !removesLagOrVrf(line));
        }

        const aclRemovals: string[] = [];

        for (const group of groups) {
            if (group.path.length) continue;
            aclRemovals.push(...group.remove.filter((line) => /^access-list \d+/.test(line)));
            group.remove = group.remove.filter((line) => !/^access-list \d+/.test(line));
        }

        const releaseAndBind = (group: Group) => {
            const pool = RaisecomRosServices.POOL.exec(group.path[0] ?? "")?.[1];
            if (pool) return { before: RaisecomRosServices.binds(existing, pool).map((line) => RaisecomRosUndo.of(line)), after: [] };

            const map = RaisecomRosQos.binding(group.path[0] ?? "");
            if (map) return RaisecomRosQos.around(map, RaisecomRos.portsWithLine(current, map), RaisecomRos.portsWithLine(desired, map));

            const acl = /^access-list (\d+)/.exec(group.path[0] ?? "")?.[1];
            if (!acl) return { before: [], after: [] };

            const filter = `filter ingress access-list ${acl}`;
            const ports = RaisecomRos.portsWithLine(current, filter);
            const kept = ports.filter((port) => RaisecomRos.portsWithLine(desired, filter).includes(port));

            return {
                before: [
                    ...RaisecomRos.aclServices(current, acl).map((service) => `no ${service} access-list ${acl}`),
                    ...ports.flatMap((port) => [port, `no ${filter}`, RaisecomRos.DIALECT.leave]),
                ],
                after: [
                    ...RaisecomRos.aclServices(desired, acl).map((service) => `${service} access-list ${acl}`),
                    ...kept.flatMap((port) => [port, filter, RaisecomRos.DIALECT.leave]),
                ],
            };
        };

        const privileged: { show: string; send: string }[] = [];

        for (const group of groups) {
            if (group.path.length) continue;
            for (const line of group.remove.filter((each) => each.startsWith("user name "))) {
                privileged.push({ show: `- ${line}`, send: `no username ${line.split(" ")[2]}` });
            }
            privileged.push(
                ...group.add.filter((line) => RaisecomRos.PRIVILEGED.test(line)).map((line) => ({ show: `+ ${line}`, send: line }))
            );
            group.remove = group.remove.filter((line) => !line.startsWith("user name "));
            group.add = group.add.filter((line) => !RaisecomRos.PRIVILEGED.test(line));
        }

        const reservations = RaisecomRosServices.reservationSteps(groups, existing, LineDiff.entries(desired, RaisecomRos.DIALECT));

        const routes: string[] = [];

        for (const group of groups) {
            if (group.path.length) continue;
            routes.push(...group.add.filter((line) => line.startsWith("ip route ")));
            group.add = group.add.filter((line) => !line.startsWith("ip route "));
        }

        const switchWide: string[] = [];

        for (const group of groups) {
            if (group.path.length) continue;
            switchWide.push(...group.add.filter((line) => RaisecomRos.SWITCH_WIDE_SERVICES.includes(line)));
            group.add = group.add.filter((line) => !RaisecomRos.SWITCH_WIDE_SERVICES.includes(line));
        }

        const vlanRemovals = RaisecomRos.vlanRemovals(groups);

        const planned = LineDiff.steps(
            groups.filter((group) => group.add.length || group.remove.length),
            RaisecomRos.DIALECT,
            releaseAndBind
        );

        if (privileged.length) {
            const title = privileged.every(({ send }) => send.startsWith("hostname ")) ? "hostname" : "at the # prompt";
            const show = privileged.map((each) => each.show);
            planned.unshift({ title, show, send: ["exit", ...privileged.map((each) => each.send), "config"] });
        }

        if (routes.length) planned.push({ title: "static routes", show: routes.map((line) => `+ ${line}`), send: routes });
        if (reservations.length)
            planned.push({ title: "DHCP reservations", show: reservations.map((line) => `+ ${line}`), send: reservations });
        if (switchWide.length)
            planned.push({ title: "DHCP snooping and relay", show: switchWide.map((line) => `+ ${line}`), send: switchWide });

        if (lateRouting.length) {
            planned.push({
                title: "routing processes, route-maps, and lists no longer used",
                show: lateRouting.map((line) => `- ${line}`),
                send: lateRouting.map((line) => RaisecomRosUndo.of(line)),
            });
        }

        if (qosMaps.length) {
            const send = qosMaps.map((line) => RaisecomRosUndo.of(line));
            planned.push({ title: "QoS maps no longer used", show: qosMaps.map((line) => `- ${line}`), send });
        }

        if (aclRemovals.length) {
            planned.push({
                title: "access-lists no longer used",
                show: aclRemovals.map((line) => `- ${line}`),
                send: aclRemovals.map((line) => RaisecomRosUndo.of(line)),
            });
        }

        if (vlanRemovals.length) {
            planned.push({
                title: "VLANs no longer used",
                show: vlanRemovals.map((line) => `- ${line}`),
                send: vlanRemovals.map((line) => RaisecomRosUndo.of(line)),
            });
        }

        if (lagAndVrfRemovals.length) {
            const removeLagsAndVrfs: Step = {
                title: "LAGs and VRFs no longer used",
                show: lagAndVrfRemovals.map((line) => `- ${line}`),
                send: lagAndVrfRemovals.map((line) => RaisecomRosUndo.of(line)),
            };
            planned.push(removeLagsAndVrfs);
        }

        return { steps: planned, problems: [] };
    }

    override async apply(device: Device, _network: readonly Device[], plan: Plan, options: ApplyOptions): Promise<void> {
        const session = await RaisecomRos.open(device, options);
        const { channel } = session;
        const releasedAclBindings: string[] = [];

        try {
            await Ssh.send(channel, "config", RaisecomRos.COMMAND_TIMEOUT_MS);

            for (const step of plan.steps) {
                for (const line of step.send) {
                    let answer = await Ssh.send(channel, Secrets.substitute(line), RaisecomRos.LINE_TIMEOUT_MS, RaisecomRos.LINE_SETTLE_MS);
                    const waitsForConfirmation =
                        /[[(]y\/n[\])]|input 'y'/i.test(answer) ||
                        (RaisecomRos.MUST_CONFIRM.test(line) && !/set successfully/i.test(answer));
                    if (waitsForConfirmation) answer += await Ssh.send(channel, "y", RaisecomRos.COMMAND_TIMEOUT_MS, RaisecomRos.SETTLE_MS);
                    if (RaisecomRos.REJECTED_ANSWER.test(answer))
                        throw new Error(
                            `${step.title}: ${line}\n    The device replied: ${answer.trim().slice(0, RaisecomRos.SHOWN_ANSWER_CHARS)}`
                        );

                    const release = RaisecomRos.ACL_RELEASE.exec(line);
                    if (release) releasedAclBindings.push(release[1]!);
                    else if (releasedAclBindings.includes(line)) releasedAclBindings.splice(releasedAclBindings.indexOf(line), 1);
                }
            }

            await Ssh.send(channel, "exit", RaisecomRos.COMMAND_TIMEOUT_MS);
        } catch (error) {
            await Ssh.send(channel, "end", RaisecomRos.COMMAND_TIMEOUT_MS).catch(() => undefined);
            await Ssh.send(channel, "config", RaisecomRos.COMMAND_TIMEOUT_MS).catch(() => undefined);
            for (const binding of releasedAclBindings)
                await Ssh.send(channel, binding, RaisecomRos.COMMAND_TIMEOUT_MS).catch(() => undefined);
            if (releasedAclBindings.length) console.log(`  bound again: ${releasedAclBindings.join(", ")}`);
            session.close();
            throw error;
        }

        const proof = await session.fresh().catch(() => undefined);
        if (!proof)
            throw new Error(
                "Circuit applied the plan, but could not log in again. It did not write the configuration, thus a reboot restores the previous one. Use the console to correct the device."
            );
        await Ssh.send(proof.channel, "write", RaisecomRos.SLOW_TIMEOUT_MS, RaisecomRos.WRITE_SETTLE_MS);
        proof.close();
        console.log("  applied, logged in again, written");
    }

    override bgpSessions(device: Device, session: ReadSession): Promise<BgpSession[]> {
        return RaisecomRosBgpSessions.read(device, session);
    }

    override health(device: Device, _plan: Plan, options: HealthOptions = {}): Promise<HealthCheck> {
        return BgpHealth.check(this, device, options);
    }

    override readOnly(command: string): boolean {
        return RaisecomRos.SHOW_WITHOUT_QUESTION_MARK.test(command);
    }

    override async session(device: Device, options: ReadOptions = {}): Promise<ReadSession> {
        const session = await RaisecomRos.open(device, options);
        const shell = new ConsoleShell(session.channel, RaisecomRos.CONSOLE, ConsoleShell.SETTLE);

        return { run: (command, timeout) => shell.run(command, timeout), close: session.close };
    }

    private static order(path: string[]): number {
        return RaisecomRos.BLOCK_ORDER.findIndex((pattern) => pattern.test(path[0] ?? "")) + 1;
    }

    private static async open(device: Device, options: ReadOptions = {}): Promise<Session> {
        const session = options.console ? await RaisecomRos.openConsole(device) : await RaisecomRos.openSsh(device);

        const version = await Ssh.send(session.channel, "show version", RaisecomRos.PROMPT_TIMEOUT_MS, RaisecomRos.VERSION_SETTLE_MS);
        if (!version.includes("ROS")) {
            session.close();
            throw new Error(`${device.name} did not reply as ROS`);
        }

        await RaisecomRos.pagingOff(session.channel);
        return session;
    }

    private static async pagingOff(channel: ClientChannel): Promise<void> {
        await Ssh.send(channel, "terminal page-break disable", RaisecomRos.PROMPT_TIMEOUT_MS, RaisecomRos.SETTLE_MS);
    }

    private static async openSsh(device: Device): Promise<Session> {
        const { port, user, password, keys } = Secrets.loginOf(device);

        const client = await Ssh.connect({
            host: Ssh.hostOf(device),
            port,
            user,
            password,
            keys,
            hostKeys: RaisecomRos.HOST_KEYS,
        });
        const channel = await Ssh.shell(client);
        const close = () => {
            channel.end();
            client.end();
        };

        const banner = await Ssh.readUntil(channel, (text) => /[#>]\s*$/.test(text.trimEnd()), RaisecomRos.LOGIN_TIMEOUT_MS);
        if (!/[#>]\s*$/.test(banner.trimEnd())) {
            close();
            throw new Error(`${device.name} did not reply as ROS`);
        }

        return {
            channel,
            close,
            fresh: async () => {
                close();
                return Ssh.retrying(() => RaisecomRos.open(device));
            },
        };
    }

    private static async openConsole(device: Device): Promise<Session> {
        const { console, user, password } = SerialConsole.of(device);
        const opened = await SerialConsole.open(console);

        try {
            await SerialConsole.login(opened.channel, RaisecomRos.CONSOLE, user, password, console.password_only);
        } catch (error) {
            void opened.close();
            throw error;
        }

        const session: Session = {
            channel: opened.channel,
            close: () => {
                opened.channel.write(`${RaisecomRos.CONSOLE.logout}\n`);
                void opened.close();
            },
            fresh: async () => {
                await SerialConsole.login(opened.channel, RaisecomRos.CONSOLE, user, password, console.password_only);
                await RaisecomRos.pagingOff(opened.channel);
                return session;
            },
        };

        return session;
    }

    private static vlanRemovals(groups: Group[]): string[] {
        const top = groups.find((group) => !group.path.length);
        if (!top) return [];

        const rank = (line: string) => {
            const kind = RaisecomRos.PRIVATE_VLAN_REMOVAL_ORDER.findIndex((pattern) => pattern.test(line));
            return kind === -1 ? RaisecomRos.PRIVATE_VLAN_REMOVAL_ORDER.length : kind;
        };
        const late = top.remove.filter((line) => rank(line) < RaisecomRos.PRIVATE_VLAN_REMOVAL_ORDER.length || /^vlan \d+$/.test(line));
        top.remove = top.remove.filter((line) => !late.includes(line));
        return late.sort((a, b) => rank(a) - rank(b));
    }

    private static switchedPorts(config: string): Set<string> {
        const ports = new Set<string>();
        let block: string | undefined;

        for (const line of config.split("\n").map((each) => each.trim())) {
            if (line.startsWith("interface ")) block = line;
            else if (line === "!") block = undefined;
            else if (block && line === "portswitch") ports.add(block);
        }

        return ports;
    }

    private static portsWithLine(config: string, line: string): string[] {
        return LineDiff.entries(config, RaisecomRos.DIALECT)
            .filter((entry) => entry.line === line && entry.path[0]?.startsWith("interface "))
            .map((entry) => entry.path[0]!);
    }

    private static aclServices(config: string, acl: string): string[] {
        return [...config.matchAll(new RegExp(`^([a-z0-9-]+) access-list ${acl}$`, "gm"))].map((match) => match[1]!);
    }

    private static createdVlanIds(line: string): number[] {
        return RaisecomRos.vlanIdsOf(line.replace(/^create vlan /, "").replace(/ active$/, ""));
    }

    private static vlanIdsOf(list: string): number[] {
        const ids: number[] = [];

        for (const part of list.split(",")) {
            const [first, last] = part.split("-").map(Number);
            for (let id = first!; id <= (last ?? first!); id++) ids.push(id);
        }

        return ids;
    }
}
