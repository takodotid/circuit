import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, Ethertype, Family, FilterMatch, Lag, Port, PortRange, Ports, Protocol, TcpMssRule } from "../../model";
import { EosNames } from "./names";

type Entry = { description?: string; match: FilterMatch; permit: boolean; src?: readonly string[]; dst?: readonly string[] };

type Mode = { open: boolean; always: boolean };

export class EosAcls {
    private static readonly FAMILIES: readonly Family[] = ["ipv4", "ipv6"];

    private static readonly STEP = 10;

    private static readonly OWN_PREFIX = "circuit-";

    private static readonly INPUT = "circuit-input";

    private static readonly ETHERTYPE_LISTS = "circuit-ethertypes";

    private static readonly PORT_NUMBERS_NOT_NAMES = "no service configuration access-list symbols";

    private static readonly ANY_PROTOCOL: Readonly<Record<Family, string>> = { ipv4: "ip", ipv6: "ipv6" };

    private static readonly PROTOCOL_NAMES: Readonly<Record<Family, Readonly<Record<number, string>>>> = {
        ipv4: { 1: "icmp", 6: "tcp", 17: "udp", 47: "gre", 50: "esp", 51: "ahp", 89: "ospf", 112: "vrrp" },
        ipv6: { 6: "tcp", 17: "udp", 58: "icmpv6", 89: "ospf" },
    };

    private static readonly TCP = 6;
    private static readonly UDP = 17;

    private static readonly ANY_PROTOCOL_NUMBER: Readonly<Record<Family, number>> = { ipv4: 4, ipv6: 41 };

    private static readonly LAST_PORT = 65_535;

    private static readonly ETHERTYPES: Readonly<Record<Ethertype, string>> = { ipv4: "ip", arp: "arp", ipv6: "ipv6" };

    private static readonly FLAG_ORDER = ["fin", "syn", "rst", "psh", "ack", "urg"] as const;

    private static readonly CPU_KINDS_WITHOUT_CLASS = [
        "tcp_syn",
        "tcp",
        "udp",
        "icmp",
        "sctp",
        "esp",
        "fragments",
        "other_ip",
        "other_l2",
    ] as const;

    private static readonly ARP_CLASS = "copp-system-arp";

    private static readonly HEADER_BYTES: Readonly<Record<Family, number>> = { ipv4: 40, ipv6: 60 };

    private static readonly DEFAULT_MTU = 1500;
    private static readonly MSS_RANGE: Readonly<Record<Family, { min: number; max: number }>> = {
        ipv4: { min: 64, max: 65_515 },
        ipv6: { min: 64, max: 65_495 },
    };

    private static readonly FLOW_KEYS = [
        "src",
        "dst",
        "src_address_set",
        "dst_address_set",
        "src_port",
        "dst_port",
        "in_interface",
        "in_interface_set",
        "connection_nat_state",
    ] as const;

    private static readonly MATCH_KEYS = [
        "family",
        "protocol",
        "src",
        "dst",
        "src_address_set",
        "dst_address_set",
        "src_port",
        "dst_port",
        "in_interface",
        "out_interface",
        "in_interface_set",
        "out_interface_set",
        "connection_state",
        "connection_nat_state",
        "tcp_flags.set",
        "tcp_flags.unset",
    ];

    private static readonly RULE_KEYS = ["description", "then", "fast_path", ...EosAcls.MATCH_KEYS.map((key) => `if.${key}`)];

    static readonly RENDERED: readonly string[] = [
        ...["description", "then", "rate", "if.family", "if.protocol", "if.src", "if.dst", "if.src_port", "if.dst_port", "if.vlan"].map(
            (key) => `switching.acls.*[].${key}`
        ),
        "interfaces.ethernet.*.ingress_acl",
        "interfaces.ethernet.*.ethertypes",
        "interfaces.lag.*.ethertypes",
        "firewall.address_sets",
        "firewall.interface_sets",
        "firewall.filter.input.default_action",
        ...EosAcls.RULE_KEYS.map((key) => `firewall.filter.input.rules[].${key}`),
        ...[
            "description",
            "mss",
            "if.family",
            "if.out_interface",
            "if.out_interface_set",
            ...EosAcls.FLOW_KEYS.map((key) => `if.${key}`),
        ].map((key) => `firewall.tcp_mss[].${key}`),
        ...["arp", ...EosAcls.CPU_KINDS_WITHOUT_CLASS].map((kind) => `system.cpu_protection.${kind}.pps`),
    ];

    static readonly REFUSED_KEYS: readonly string[] = [
        "firewall.filter.forward",
        "firewall.filter.output",
        "firewall.nat",
        "firewall.flood_limits",
        "firewall.conntrack_helpers",
        "firewall.untracked",
        "firewall.malformed",
        "firewall.ipsec",
    ];

    static lines(device: Device): string[] {
        const lists = [...EosAcls.etherLists(device), ...EosAcls.switching(device), ...EosAcls.input(device)];
        const numbers = lists.some((line) => /\s(eq|range)\s\d/.test(line)) ? [EosAcls.PORT_NUMBERS_NOT_NAMES] : [];
        return [...numbers, ...lists, ...EosAcls.controlPlane(device), ...EosAcls.arpLimit(device)];
    }

    static interfaceLines(device: Device, name: string): string[] {
        const port = device.interfaces?.ethernet?.[name];
        const lag = device.interfaces?.lag?.[name];
        if (port?.in_lag || (port && EosNames.isManagement(device, name))) return [];

        const lines: string[] = [];
        const settings = port ?? lag;
        if (settings?.ethertypes && EosNames.isSwitched(settings))
            lines.push(`mac access-group ${EosAcls.etherName(settings.ethertypes)} in`);

        const acl = port?.ingress_acl;
        if (acl) {
            for (const family of EosAcls.FAMILIES)
                if (EosAcls.switchingList(device, acl, family).length)
                    lines.push(`${family === "ipv4" ? "ip" : "ipv6"} access-group ${acl} in`);
        }

        return [...lines, ...EosAcls.ceiling(device, name)];
    }

    static refused(device: Device): string[] {
        return [
            ...EosAcls.switchingRefusals(device),
            ...EosAcls.inputRefusals(device),
            ...EosAcls.interfaceRefusals(device),
            ...EosAcls.ceilingRefusals(device),
            ...EosAcls.firewallRefusals(device),
            ...EosAcls.cpuRefusals(device),
        ];
    }

    private static indented(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    private static header(name: string, family: Family): string {
        return `${family === "ipv4" ? "ip" : "ipv6"} access-list ${name}`;
    }

    private static etherLists(device: Device): string[] {
        const sets = new Map<string, readonly Ethertype[]>();
        for (const settings of EosAcls.switchedHolders(device))
            if (settings.ethertypes) sets.set(EosAcls.etherName(settings.ethertypes), [...new Set(settings.ethertypes)].sort());

        return [...sets].flatMap(([name, kinds]) => [
            `mac access-list ${name}`,
            ...EosAcls.indented(kinds.map((kind, index) => `${(index + 1) * EosAcls.STEP} permit any any ${EosAcls.ETHERTYPES[kind]}`)),
        ]);
    }

    private static etherName(kinds: readonly Ethertype[]): string {
        return `${EosAcls.ETHERTYPE_LISTS}-${[...new Set(kinds)].sort().join("-") || "none"}`;
    }

    private static switchedHolders(device: Device): (Port | Lag)[] {
        const ports = Derive.ports(device)
            .filter(([name, port]) => !port.in_lag && !EosNames.isManagement(device, name))
            .map(([, port]) => port);
        return [...ports, ...Object.values(device.interfaces?.lag ?? {})].flatMap((settings) =>
            settings && EosNames.isSwitched(settings) ? [settings] : []
        );
    }

    private static switching(device: Device): string[] {
        return Object.keys(device.switching?.acls ?? {}).flatMap((name) =>
            EosAcls.FAMILIES.flatMap((family) => {
                const body = EosAcls.switchingList(device, name, family);
                return body.length ? [EosAcls.header(name, family), ...EosAcls.indented(body)] : [];
            })
        );
    }

    private static switchingList(device: Device, name: string, family: Family): string[] {
        const entries = (device.switching?.acls?.[name] ?? []).map((rule) =>
            EosAcls.entry(device, rule.description, rule.if ?? {}, rule.then)
        );
        return EosAcls.numbered(entries, family, { open: true, always: false });
    }

    private static input(device: Device): string[] {
        const chain = device.firewall?.filter?.input;
        if (!chain) return [];

        const entries = EosAcls.chainEntries(device);
        return EosAcls.FAMILIES.flatMap((family) => [
            EosAcls.header(EosAcls.INPUT, family),
            ...EosAcls.indented(EosAcls.numbered(entries, family, { open: chain.default_action !== "drop", always: true })),
        ]);
    }

    private static chainEntries(device: Device): Entry[] {
        return (device.firewall?.filter?.input?.rules ?? []).map((rule) =>
            EosAcls.entry(device, rule.description, rule.if ?? {}, rule.then)
        );
    }

    private static entry(device: Device, description: string | undefined, match: FilterMatch, then: string): Entry {
        const side = (prefixes: string | readonly string[] | undefined, set: string | undefined) =>
            prefixes === undefined ? (set === undefined ? undefined : Derive.addressSet(device, set)) : [prefixes].flat();
        return {
            description,
            match,
            permit: then === "accept",
            src: side(match.src, match.src_address_set),
            dst: side(match.dst, match.dst_address_set),
        };
    }

    private static numbered(entries: readonly Entry[], family: Family, mode: Mode): string[] {
        const body: string[] = [];
        let covered = false;
        const next = () => (body.length + 1) * EosAcls.STEP;

        for (const entry of entries) {
            const texts = EosAcls.matches(entry, family);
            if (!texts.length) continue;

            if (entry.description !== undefined) body.push(`${next()} remark ${entry.description}`);
            for (const text of texts) {
                body.push(`${next()} ${entry.permit ? "permit" : "deny"} ${text}`);
                covered ||= text === `${EosAcls.ANY_PROTOCOL[family]} any any`;
            }
        }

        if (!body.length && !mode.always) return [];
        if (mode.open && !covered) body.push(`${next()} permit ${EosAcls.ANY_PROTOCOL[family]} any any`);
        return body;
    }

    private static matches(entry: Entry, family: Family): string[] {
        const { match } = entry;
        if (match.family && match.family !== family) return [];

        const sources = EosAcls.prefixes(entry.src, family);
        const destinations = EosAcls.prefixes(entry.dst, family);
        if (!sources || !destinations) return [];

        const flags = EosAcls.FLAG_ORDER.filter((flag) => match.tcp_flags?.set?.includes(flag));
        const ported = match.src_port !== undefined || match.dst_port !== undefined;
        const protocols: (Protocol | number | undefined)[] =
            match.protocol !== undefined ? [match.protocol] : ported ? ["tcp", "udp"] : flags.length ? ["tcp"] : [undefined];

        return protocols.flatMap((protocol) =>
            sources.flatMap((source) =>
                EosAcls.portsOf(match.src_port).flatMap((sourcePort) =>
                    destinations.flatMap((destination) =>
                        EosAcls.portsOf(match.dst_port).map((destinationPort) =>
                            [
                                protocol === undefined ? EosAcls.ANY_PROTOCOL[family] : EosAcls.protocolName(protocol, family),
                                source,
                                ...(sourcePort ? [sourcePort] : []),
                                destination,
                                ...(destinationPort ? [destinationPort] : []),
                                ...(protocol !== undefined && Derive.protocolNumber(protocol, family) === EosAcls.TCP ? flags : []),
                            ].join(" ")
                        )
                    )
                )
            )
        );
    }

    private static protocolName(protocol: Protocol | number, family: Family): string {
        const number = Derive.protocolNumber(protocol, family);
        return EosAcls.PROTOCOL_NAMES[family][number] ?? String(number);
    }

    private static prefixes(value: readonly string[] | undefined, family: Family): string[] | undefined {
        if (value === undefined) return ["any"];

        const ofFamily = value.filter((prefix) => Address.family(Address.host(prefix)) === family);
        return ofFamily.length ? ofFamily.map((prefix) => EosAcls.spell(prefix)) : undefined;
    }

    private static spell(prefix: string): string {
        const full = Address.withLength(prefix);
        const { len, family } = Address.split(full);
        if (len === 0) return "any";
        return len === Address.bits(family) ? `host ${Address.canonical(Address.host(prefix))}` : Address.prefixOf(full);
    }

    private static portsOf(ports: Ports | undefined): string[] {
        if (ports === undefined) return [""];

        return [ports].flat().map((port) => {
            const { min, max }: PortRange = typeof port === "number" ? { min: port, max: port } : port;
            if (min === 0 && max === EosAcls.LAST_PORT) return "";
            return min === max ? `eq ${min}` : `range ${min} ${max}`;
        });
    }

    private static controlPlane(device: Device): string[] {
        if (!device.firewall?.filter?.input) return [];

        const lines = ["", ...Object.keys(device.routing?.vrfs ?? {}).map((vrf) => ` vrf ${vrf}`)].flatMap((vrf) =>
            EosAcls.FAMILIES.map((family) => `${family === "ipv4" ? "ip" : "ipv6"} access-group ${EosAcls.INPUT}${vrf} in`)
        );
        return ["system control-plane", ...EosAcls.indented(lines)];
    }

    private static arpLimit(device: Device): string[] {
        const arp = device.system?.cpu_protection?.arp;
        if (!arp) return [];

        return [
            "policy-map type copp copp-system-policy",
            ...EosAcls.indented([`class ${EosAcls.ARP_CLASS}`, `${EosNames.INDENT}shape pps ${arp.pps}`]),
        ];
    }

    private static routedInterfaces(device: Device): string[] {
        const ports = Derive.ports(device)
            .filter(([name, port]) => !port.in_lag && !EosNames.isManagement(device, name) && !EosNames.isSwitched(port))
            .map(([name]) => name);
        const lags = Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, lag]) =>
            lag && !EosNames.isSwitched(lag) ? [name] : []
        );
        return [...ports, ...lags, ...Object.keys(device.interfaces?.vlan_interface ?? {})];
    }

    private static targets(device: Device, rule: TcpMssRule): string[] {
        const named = [
            ...[rule.if?.out_interface ?? []].flat(),
            ...(rule.if?.out_interface_set === undefined ? [] : (device.firewall?.interface_sets?.[rule.if.out_interface_set] ?? [])),
        ];
        const set = rule.if?.out_interface !== undefined || rule.if?.out_interface_set !== undefined;
        return set ? named : EosAcls.routedInterfaces(device);
    }

    private static segment(device: Device, name: string, mss: number | "path_mtu", family: Family): number {
        if (mss !== "path_mtu") return mss;

        const mtu = Derive.settings(device, name)?.mtu ?? EosAcls.DEFAULT_MTU;
        return mtu - EosAcls.HEADER_BYTES[family];
    }

    private static ceilings(device: Device, name: string): Partial<Record<Family, number>> {
        const found: Partial<Record<Family, number>> = {};
        for (const rule of device.firewall?.tcp_mss ?? []) {
            if (!EosAcls.targets(device, rule).includes(name)) continue;
            for (const family of rule.if?.family ? [rule.if.family] : EosAcls.FAMILIES)
                found[family] ??= EosAcls.segment(device, name, rule.mss, family);
        }

        return found;
    }

    private static ceiling(device: Device, name: string): string[] {
        const found = EosAcls.ceilings(device, name);
        if (!Object.keys(found).length) return [];

        const sizes = EosAcls.FAMILIES.filter((family) => found[family] !== undefined).map((family) => `${family} ${found[family]}`);
        return [`tcp mss ceiling ${sizes.join(" ")} egress`];
    }

    private static nameRefusals(where: string, name: string): string[] {
        if (name.startsWith(EosAcls.OWN_PREFIX))
            return [`${where}: Circuit gives names that start with ${EosAcls.OWN_PREFIX} to its lists. Write a different name.`];
        if (!/^[A-Za-z]/.test(name) || /[\s"?]/.test(name))
            return [
                `${where}: EOS does not accept this name. A name starts with a letter, and has no space, quotation mark, or question mark.`,
            ];
        return [];
    }

    private static matchRefusals(where: string, entry: Entry): string[] {
        const { match } = entry;
        const found: string[] = [];
        const number = match.protocol === undefined ? undefined : Derive.protocolNumber(match.protocol);
        const ported = match.src_port !== undefined || match.dst_port !== undefined;

        if (number === 0) found.push(`${where}.if.protocol 0: EOS can read this as all protocols. Remove protocol.`);
        if (ported && number !== undefined && number !== EosAcls.TCP && number !== EosAcls.UDP)
            found.push(
                `${where}.if: Only TCP and UDP have ports, and the protocol is ${match.protocol}. Remove the ports, or write tcp or udp.`
            );

        const flagged = (match.tcp_flags?.set?.length ?? 0) > 0;
        if (flagged && number !== undefined && number !== EosAcls.TCP)
            found.push(`${where}.if.tcp_flags: Only TCP has flags, and the protocol is ${match.protocol}. Remove tcp_flags, or write tcp.`);
        if (match.tcp_flags?.unset?.length)
            found.push(`${where}.if.tcp_flags.unset: EOS matches only the flags that a packet has. Use tcp_flags.set.`);

        for (const family of EosAcls.FAMILIES)
            if (number === EosAcls.ANY_PROTOCOL_NUMBER[family] && EosAcls.matches(entry, family).length)
                found.push(
                    `${where}.if.protocol ${number}: It is not known if ${EosAcls.ANY_PROTOCOL[family]} matches only that protocol in an ${family} list of EOS. Remove protocol, or write a different protocol.`
                );

        if (entry.description !== undefined && /[?\n]/.test(entry.description))
            found.push(
                `${where}.description: The CLI of EOS reads a question mark as help, and a line break as the end of the line. Remove the two characters.`
            );

        return found;
    }

    private static switchingRefusals(device: Device): string[] {
        const found: string[] = [];

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {})) {
            const at = `switching.acls.${name}`;
            found.push(...EosAcls.nameRefusals(at, name));

            (rules ?? []).forEach((rule, index) => {
                const where = `${at}[${index}]`;
                if (rule.rate)
                    found.push(
                        `${where}.rate: An EOS list has only the actions permit and deny. A rate is part of a QoS policy, and Circuit does not build one there. Remove rate.`
                    );
                if (rule.if?.vlan)
                    found.push(
                        `${where}.if.vlan: The EOS manual gives a VLAN match only to QoS lists and mirror lists. Match the prefixes of the VLAN.`
                    );

                found.push(...EosAcls.matchRefusals(where, EosAcls.entry(device, rule.description, rule.if ?? {}, rule.then)));
            });
        }

        return found;
    }

    private static inputRefusals(device: Device): string[] {
        const found: string[] = [];
        const rules = device.firewall?.filter?.input?.rules ?? [];

        rules.forEach((rule, index) => {
            const where = `firewall.filter.input.rules[${index}]`;
            const match = rule.if ?? {};

            if (rule.then === "reject") found.push(`${where}.then reject: An EOS list has only the actions permit and deny. Write drop.`);
            if (rule.fast_path)
                found.push(`${where}.fast_path: The lists of EOS have no flows, and examine each packet rule by rule. Remove fast_path.`);
            if (match.connection_state)
                found.push(`${where}.if.connection_state: The lists of EOS are stateless. Match protocol, ports, and tcp_flags.`);
            if (match.connection_nat_state) found.push(`${where}.if.connection_nat_state: EOS has no connection tracking. Remove it.`);

            for (const key of ["in_interface", "in_interface_set", "out_interface", "out_interface_set"] as const)
                if (match[key] !== undefined)
                    found.push(
                        `${where}.if.${key}: The control plane list of EOS cannot match an interface. Match src, or write ingress_acl on the port.`
                    );

            for (const side of ["src", "dst"] as const) {
                const set = match[`${side}_address_set`];
                if (set !== undefined && match[side] !== undefined)
                    found.push(`${where}.if: The rule has ${side} and ${side}_address_set. Write the prefixes in one of them.`);
                if (set !== undefined && Derive.isExternal(device, set))
                    found.push(
                        `${where}.if.${side}_address_set ${set}: Circuit does not have the addresses of this set, and EOS cannot fill a list. Write the prefixes.`
                    );
            }

            found.push(...EosAcls.matchRefusals(where, EosAcls.chainEntries(device)[index]!));
        });

        return found;
    }

    private static interfaceRefusals(device: Device): string[] {
        const found: string[] = [];

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const managed = EosNames.isManagement(device, name);

            if (port.ingress_acl !== undefined) {
                if (port.in_lag)
                    found.push(
                        `${where}.ingress_acl: The port is in a LAG. EOS has a list for each interface, and a LAG has no ingress_acl. Remove it.`
                    );
                if (managed) found.push(`${where}.ingress_acl: The management port accepts no list. Use firewall.filter.input.`);
            }

            if (port.ethertypes) {
                if (port.in_lag) found.push(`${where}.ethertypes: The port is in a LAG. Write it on the LAG.`);
                else if (managed) found.push(`${where}.ethertypes: The management port only routes packets. Remove it.`);
                else if (!EosNames.isSwitched(port))
                    found.push(
                        `${where}.ethertypes: The port does not switch. The EOS manual gives MAC lists only to ports that switch. Remove it.`
                    );
            }
        }

        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {}))
            if (lag?.ethertypes && !EosNames.isSwitched(lag))
                found.push(
                    `interfaces.lag.${name}.ethertypes: The LAG does not switch. The EOS manual gives MAC lists only to ports that switch. Remove it.`
                );

        return found;
    }

    private static ceilingRefusals(device: Device): string[] {
        const found: string[] = [];
        const routed = new Set(EosAcls.routedInterfaces(device));
        const claimed = new Set<string>();

        (device.firewall?.tcp_mss ?? []).forEach((rule, index) => {
            const where = `firewall.tcp_mss[${index}]`;

            for (const key of EosAcls.FLOW_KEYS)
                if (rule.if?.[key] !== undefined)
                    found.push(`${where}.if.${key}: EOS sets the MSS on the interface that transmits the SYN. Write out_interface.`);

            for (const name of EosAcls.targets(device, rule)) {
                if (!routed.has(name)) {
                    found.push(`${where}: ${name} does not route. EOS sets the MSS only on ports, LAGs, and VLAN interfaces that route.`);
                    continue;
                }

                for (const family of rule.if?.family ? [rule.if.family] : EosAcls.FAMILIES) {
                    const size = EosAcls.segment(device, name, rule.mss, family);
                    const range = EosAcls.MSS_RANGE[family];
                    if (size < range.min || size > range.max)
                        found.push(
                            `${where}.mss: The MSS on ${name} for ${family} is ${size} bytes. EOS accepts ${range.min} to ${range.max}.`
                        );
                    if (claimed.has(`${name} ${family}`))
                        found.push(
                            `${where}: ${name} has a clamp for ${family} before this rule. EOS keeps one on an interface. Remove one of them.`
                        );
                    claimed.add(`${name} ${family}`);
                }
            }
        });

        return found;
    }

    private static firewallRefusals(device: Device): string[] {
        const firewall = device.firewall;
        const found: string[] = [];
        const check = (key: string, present: boolean, reason: string) => {
            if (present) found.push(`firewall.${key}: ${reason}`);
        };

        for (const [name, set] of Object.entries(firewall?.address_sets ?? {}))
            if (set === "external")
                found.push(
                    `firewall.address_sets.${name}: Circuit does not have the addresses of this set, and EOS cannot fill a list. Write the prefixes.`
                );

        check(
            "filter.forward",
            firewall?.filter?.forward !== undefined,
            "A list for routed packets on EOS also filters the packets to the switch, and cannot match the output interface. Write ingress_acl on each port that routes."
        );
        check(
            "filter.output",
            firewall?.filter?.output !== undefined,
            "The control plane lists of EOS filter only the packets that the switch receives. Remove it."
        );
        check(
            "nat",
            firewall?.nat !== undefined,
            "This switch has no NAT. Arista gives NAT to the 7150, the R series, and the 7050X3, not to the 7060X. Remove it."
        );
        check(
            "flood_limits",
            firewall?.flood_limits !== undefined,
            "EOS has no flood limit for each address. Use system.cpu_protection to limit the packets to the CPU."
        );
        check(
            "conntrack_helpers",
            firewall?.conntrack_helpers !== undefined,
            "EOS has no connection tracking, thus it has no helpers. Remove it."
        );
        check("untracked", firewall?.untracked !== undefined, "EOS has no connection tracking, thus all packets are untracked. Remove it.");
        check(
            "malformed",
            firewall?.malformed !== undefined,
            "EOS has no setting that drops malformed packets. Write rules that drop each type of malformed packet that you know."
        );
        check("ipsec", firewall?.ipsec !== undefined, "EOS runs IPsec on its R series, not on the 7060X. Remove it.");

        return found;
    }

    private static cpuRefusals(device: Device): string[] {
        const protection = device.system?.cpu_protection;
        if (!protection) return [];

        return EosAcls.CPU_KINDS_WITHOUT_CLASS.filter((kind) => protection[kind] !== undefined).map(
            (kind) =>
                `system.cpu_protection.${kind}: EOS limits the packets to the CPU by function (copp-system-*), not by protocol. Drop the packets that you do not want in firewall.filter.input.`
        );
    }
}
