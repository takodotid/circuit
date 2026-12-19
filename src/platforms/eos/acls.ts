import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, Ethertype, Family, FilterMatch, Lag, Port, PortRange, Ports, Protocol, TcpMssRule } from "../../model";
import { EosNames } from "./names";

/** One rule of a list, with the addresses of its sets already in `src` and `dst`. */
type Entry = { description?: string; match: FilterMatch; permit: boolean; src?: readonly string[]; dst?: readonly string[] };

/** Where the rules of a family go: `open` ends them in a permit, and `always` makes a list even with no rule. */
type Mode = { open: boolean; always: boolean };

/**
 * Lists, ethertype filters, the control plane's list, the ARP limit, and TCP MSS ceilings on EOS 4.29 for the DCS-7060CX-32S, a Broadcom Tomahawk. An EOS list ends in an implicit deny, which Circuit's lists don't have: each list that lets the rest through ends in a permit.
 */
export class EosAcls {
    private static readonly FAMILIES: readonly Family[] = ["ipv4", "ipv6"];

    /** A rule's first sequence number, and the step between two, as EOS prints a list entered without them. */
    private static readonly STEP = 10;

    /** Circuit's own names start with this. A project's list can't, or it would clash with the SSH list or the lists below. */
    private static readonly OWN = "circuit-";

    /** The list of the input chain, for both families: EOS keeps IPv4 and IPv6 lists apart, each under its own command. */
    private static readonly INPUT = "circuit-input";

    /** The MAC list of one set of ethertypes is named after the set. */
    private static readonly ETHERTYPE_LISTS = "circuit-ethertypes";

    /** EOS ends a list in a deny, and prints a port's name where it knows one. This line turns the names off, so a port prints as the number Circuit writes. Only 4.37's manual lists it. */
    private static readonly NUMBERS = "no service configuration access-list symbols";

    /** What a rule without a protocol matches, in each family. */
    private static readonly ANY: Readonly<Record<Family, string>> = { ipv4: "ip", ipv6: "ipv6" };

    /** The protocols each family's list prints by name, from the manual's rule syntax and its default control-plane lists. Any other number prints as itself. */
    private static readonly PROTOCOL_NAMES: Readonly<Record<Family, Readonly<Record<number, string>>>> = {
        ipv4: { 1: "icmp", 6: "tcp", 17: "udp", 47: "gre", 50: "esp", 51: "ahp", 89: "ospf", 112: "vrrp" },
        ipv6: { 6: "tcp", 17: "udp", 58: "icmpv6", 89: "ospf" },
    };

    private static readonly TCP = 6;
    private static readonly UDP = 17;

    /** The protocol numbers EOS spells `ip` and `ipv6` in its manual, which may stand for any packet of the family. */
    private static readonly FAMILY_NUMBER: Readonly<Record<Family, number>> = { ipv4: 4, ipv6: 41 };

    /** The highest TCP or UDP port. */
    private static readonly LAST_PORT = 65_535;

    /** A MAC list names `ip`, `arp`, and `ipv6`, as the switch prints them. */
    private static readonly ETHERTYPES: Readonly<Record<Ethertype, string>> = { ipv4: "ip", arp: "arp", ipv6: "ipv6" };

    /** The order a rule's TCP flags come in, as the TCP header has them. */
    private static readonly FLAG_ORDER = ["fin", "syn", "rst", "psh", "ack", "urg"] as const;

    /** The kinds of packet to the CPU whose limit EOS has no class for: its classes are by function, not by protocol. */
    private static readonly CPU_KINDS = ["tcp_syn", "tcp", "udp", "icmp", "sctp", "esp", "fragments", "other_ip", "other_l2"] as const;

    /** The class of ARP in the control-plane policy map. */
    private static readonly ARP_CLASS = "copp-system-arp";

    /** The bytes of IP and TCP headers an MSS leaves out of a packet, in each family. */
    private static readonly HEADERS: Readonly<Record<Family, number>> = { ipv4: 40, ipv6: 60 };

    /** The MTU of an interface that sets none, and the segment sizes EOS takes. */
    private static readonly DEFAULT_MTU = 1500;
    private static readonly SEGMENT: Readonly<Record<Family, { min: number; max: number }>> = {
        ipv4: { min: 64, max: 65_515 },
        ipv6: { min: 64, max: 65_495 },
    };

    /** The keys of a rule's match that a TCP MSS clamp takes besides its interface: it has no way to tell one flow from another. */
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

    /** The keys the class renders, or refuses by value with a reason of its own. */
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
        ...["arp", ...EosAcls.CPU_KINDS].map((kind) => `system.cpu_protection.${kind}.pps`),
    ];

    /** Whole keys the class refuses with a reason of its own. The adapter lists them with `RENDERED` so its generic refusal doesn't speak first. */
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

    /** The lists, then the control plane's and its ARP limit, as top-level lines. */
    static lines(device: Device): string[] {
        const lists = [...EosAcls.etherLists(device), ...EosAcls.switching(device), ...EosAcls.input(device)];
        // A port prints by name when EOS knows it, so the lines say `eq 22` and it would print `eq ssh`.
        const numbers = lists.some((line) => /\s(eq|range)\s\d/.test(line)) ? [EosAcls.NUMBERS] : [];
        return [...numbers, ...lists, ...EosAcls.controlPlane(device), ...EosAcls.arpLimit(device)];
    }

    /** What a port, a LAG, or a VLAN interface takes: its MAC list, its lists, and its TCP MSS ceiling. A LAG's member takes its LAG's, and the management port takes none. */
    static interfaceLines(device: Device, name: string): string[] {
        const port = device.interfaces?.ethernet?.[name];
        const lag = device.interfaces?.lag?.[name];
        if (port?.in_lag || (port && EosNames.isManagement(name))) return [];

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

    /** Values EOS can't take, each with what to write instead. */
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

    /** One MAC list for each set of ethertypes the ports and LAGs take, which the list names. A frame of another kind meets EOS's implicit deny. */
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

    /** The ports and LAGs whose ethertypes the class renders: they switch, and a LAG's member leaves them to its LAG. */
    private static switchedHolders(device: Device): (Port | Lag)[] {
        const ports = Derive.ports(device)
            .filter(([name, port]) => !port.in_lag && !EosNames.isManagement(name))
            .map(([, port]) => port);
        return [...ports, ...Object.values(device.interfaces?.lag ?? {})].flatMap((settings) =>
            settings && EosNames.isSwitched(settings) ? [settings] : []
        );
    }

    /** Each list of `switching.acls`, with a list for each family that has a rule. What no rule matches passes, so each list ends in a permit. */
    private static switching(device: Device): string[] {
        return Object.keys(device.switching?.acls ?? {}).flatMap((name) =>
            EosAcls.FAMILIES.flatMap((family) => {
                const body = EosAcls.switchingList(device, name, family);
                return body.length ? [EosAcls.header(name, family), ...EosAcls.indented(body)] : [];
            })
        );
    }

    /** The lines inside one family's list of `switching.acls`. None when no rule is for the family. */
    private static switchingList(device: Device, name: string, family: Family): string[] {
        const entries = (device.switching?.acls?.[name] ?? []).map((rule) =>
            EosAcls.entry(device, rule.description, rule.if ?? {}, rule.then)
        );
        return EosAcls.numbered(entries, family, { open: true, always: false });
    }

    /** The input chain is the control plane's list, one for each family. EOS's own list stands in until it has one, so each family gets a list, even with no rule. */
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

    /** A rule with its sources and destinations as lists: the addresses it writes, or the members of its set. */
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

    /** A family's rules with their numbers. A description is a remark before its rule, and takes a number of its own. */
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
                covered ||= text === `${EosAcls.ANY[family]} any any`;
            }
        }

        if (!body.length && !mode.always) return [];
        if (mode.open && !covered) body.push(`${next()} permit ${EosAcls.ANY[family]} any any`);
        return body;
    }

    /** What one rule matches in a family: a line for each combination of its protocols, sources, source ports, destinations, and destination ports. None when the rule is the other family's. */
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
                                protocol === undefined ? EosAcls.ANY[family] : EosAcls.protocolName(protocol, family),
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

    /** The prefixes of one family as a list prints them, `any` when there are none to match on, or nothing when only the other family's are there. */
    private static prefixes(value: readonly string[] | undefined, family: Family): string[] | undefined {
        if (value === undefined) return ["any"];

        const ofFamily = value.filter((prefix) => Address.family(Address.host(prefix)) === family);
        return ofFamily.length ? ofFamily.map((prefix) => EosAcls.spell(prefix)) : undefined;
    }

    /** One address is `host` and the address, a prefix of length 0 is `any`, and any other is its network. */
    private static spell(prefix: string): string {
        const full = Address.withLength(prefix);
        const { len, family } = Address.split(full);
        if (len === 0) return "any";
        return len === Address.bits(family) ? `host ${Address.canonical(Address.host(prefix))}` : Address.prefixOf(full);
    }

    /** Each port or range as the list takes it, an empty text for any. A range alone is `range`, and one port `eq`. */
    private static portsOf(ports: Ports | undefined): string[] {
        if (ports === undefined) return [""];

        return [ports].flat().map((port) => {
            const { min, max }: PortRange = typeof port === "number" ? { min: port, max: port } : port;
            if (min === 0 && max === EosAcls.LAST_PORT) return "";
            return min === max ? `eq ${min}` : `range ${min} ${max}`;
        });
    }

    /** The control plane takes the input chain's lists in the default VRF, and in each VRF the device has. */
    private static controlPlane(device: Device): string[] {
        if (!device.firewall?.filter?.input) return [];

        const lines = ["", ...Object.keys(device.routing?.vrfs ?? {}).map((vrf) => ` vrf ${vrf}`)].flatMap((vrf) =>
            EosAcls.FAMILIES.map((family) => `${family === "ipv4" ? "ip" : "ipv6"} access-group ${EosAcls.INPUT}${vrf} in`)
        );
        return ["system control-plane", ...EosAcls.indented(lines)];
    }

    /** The ARP limit is the maximum rate of the control-plane policy's ARP class. */
    private static arpLimit(device: Device): string[] {
        const arp = device.system?.cpu_protection?.arp;
        if (!arp) return [];

        return [
            "policy-map type copp copp-system-policy",
            ...EosAcls.indented([`class ${EosAcls.ARP_CLASS}`, `${EosNames.INDENT}shape pps ${arp.pps}`]),
        ];
    }

    /** The ports, LAGs, and VLAN interfaces that route, by Circuit's name: a TCP MSS ceiling goes on them. */
    private static routedInterfaces(device: Device): string[] {
        const ports = Derive.ports(device)
            .filter(([name, port]) => !port.in_lag && !EosNames.isManagement(name) && !EosNames.isSwitched(port))
            .map(([name]) => name);
        const lags = Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, lag]) =>
            lag && !EosNames.isSwitched(lag) ? [name] : []
        );
        return [...ports, ...lags, ...Object.keys(device.interfaces?.vlan_interface ?? {})];
    }

    /** The interfaces a clamp is for: those its rule gives as the way a SYN leaves, or every routed interface. */
    private static targets(device: Device, rule: TcpMssRule): string[] {
        const named = [
            ...[rule.if?.out_interface ?? []].flat(),
            ...(rule.if?.out_interface_set === undefined ? [] : (device.firewall?.interface_sets?.[rule.if.out_interface_set] ?? [])),
        ];
        const set = rule.if?.out_interface !== undefined || rule.if?.out_interface_set !== undefined;
        return set ? named : EosAcls.routedInterfaces(device);
    }

    /** The segment size a clamp gives one family on an interface. `path_mtu` is its MTU less the headers. */
    private static segment(device: Device, name: string, mss: number | "path_mtu", family: Family): number {
        if (mss !== "path_mtu") return mss;

        const mtu = Derive.settings(device, name)?.mtu ?? EosAcls.DEFAULT_MTU;
        return mtu - EosAcls.HEADERS[family];
    }

    /** What each clamp that covers an interface says for each family, as the interface's one `tcp mss ceiling` line. */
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
        if (name.startsWith(EosAcls.OWN)) return [`${where}, a name starting with ${EosAcls.OWN}: Circuit names its own lists so`];
        if (!/^[A-Za-z]/.test(name) || /[\s"?]/.test(name))
            return [`${where}, a name EOS refuses: it starts with a letter and holds no space, quote, or question mark`];
        return [];
    }

    /** What a rule's match can't be on EOS, whichever list it is in. `where` names the rule. */
    private static matchRefusals(where: string, entry: Entry): string[] {
        const { match } = entry;
        const found: string[] = [];
        const number = match.protocol === undefined ? undefined : Derive.protocolNumber(match.protocol);
        const ported = match.src_port !== undefined || match.dst_port !== undefined;

        if (number === 0) found.push(`${where}.if.protocol 0, which EOS may take as any protocol: leave protocol out`);
        if (ported && number !== undefined && number !== EosAcls.TCP && number !== EosAcls.UDP)
            found.push(`${where}.if, ports with protocol ${match.protocol}: only TCP and UDP have ports`);

        const flagged = (match.tcp_flags?.set?.length ?? 0) > 0;
        if (flagged && number !== undefined && number !== EosAcls.TCP)
            found.push(`${where}.if.tcp_flags with protocol ${match.protocol}: only TCP has flags`);
        if (match.tcp_flags?.unset?.length)
            found.push(`${where}.if.tcp_flags.unset, EOS matches the flags that are set: write the ones that must be set`);

        for (const family of EosAcls.FAMILIES)
            if (number === EosAcls.FAMILY_NUMBER[family] && EosAcls.matches(entry, family).length)
                found.push(
                    `${where}.if.protocol ${number}, which EOS's ${EosAcls.ANY[family]} stands for in an ${family} list: not proven to match only that protocol`
                );

        if (entry.description !== undefined && /[?\n]/.test(entry.description))
            found.push(`${where}.description, a question mark or a line break: EOS's CLI takes it as help or the end of the line`);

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
                        `${where}.rate, an EOS list only permits or denies: a rate is a QoS policy, which Circuit doesn't build there`
                    );
                if (rule.if?.vlan)
                    found.push(
                        `${where}.if.vlan, a VLAN match in an EOS list is documented for QoS and mirror lists only: match the VLAN's prefixes`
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

            if (rule.then === "reject") found.push(`${where}.then reject, an EOS list only permits or denies: write drop`);
            if (rule.fast_path) found.push(`${where}.fast_path, EOS's lists have no flows: a flow's rest is matched rule by rule`);
            if (match.connection_state)
                found.push(`${where}.if.connection_state, EOS's lists are stateless: match protocol, ports, and tcp_flags instead`);
            if (match.connection_nat_state) found.push(`${where}.if.connection_nat_state, EOS has no connection tracking: leave it out`);

            for (const key of ["in_interface", "in_interface_set", "out_interface", "out_interface_set"] as const)
                if (match[key] !== undefined)
                    found.push(
                        `${where}.if.${key}, the control plane's list sees no interface: match src, or write ingress_acl on the port`
                    );

            for (const side of ["src", "dst"] as const) {
                const set = match[`${side}_address_set`];
                if (set !== undefined && match[side] !== undefined)
                    found.push(`${where}.if, ${side} with ${side}_address_set: write the prefixes in one of them`);
                if (set !== undefined && Derive.isExternal(device, set))
                    found.push(
                        `${where}.if.${side}_address_set ${set}, a set filled outside Circuit: an EOS list holds its addresses and has no set to fill`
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
            const managed = EosNames.isManagement(name);

            if (port.ingress_acl !== undefined) {
                if (port.in_lag)
                    found.push(`${where}.ingress_acl, on a LAG's member: a LAG has no ingress_acl, and EOS lists one for each interface`);
                if (managed) found.push(`${where}.ingress_acl, the management port takes no list: use firewall.filter.input`);
            }

            if (port.ethertypes) {
                if (port.in_lag) found.push(`${where}.ethertypes, on a LAG's member: write it on the LAG`);
                else if (managed) found.push(`${where}.ethertypes, the management port only routes`);
                else if (!EosNames.isSwitched(port))
                    found.push(`${where}.ethertypes, on a port that doesn't switch: EOS's manual gives MAC lists to switched ports`);
            }
        }

        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {}))
            if (lag?.ethertypes && !EosNames.isSwitched(lag))
                found.push(
                    `interfaces.lag.${name}.ethertypes, on a LAG that doesn't switch: EOS's manual gives MAC lists to switched ports`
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
                    found.push(`${where}.if.${key}, EOS clamps by the interface a SYN leaves through: write out_interface`);

            for (const name of EosAcls.targets(device, rule)) {
                if (!routed.has(name)) {
                    found.push(`${where}, ${name} doesn't route: EOS clamps on routed ports, LAGs, and VLAN interfaces only`);
                    continue;
                }

                for (const family of rule.if?.family ? [rule.if.family] : EosAcls.FAMILIES) {
                    const size = EosAcls.segment(device, name, rule.mss, family);
                    const range = EosAcls.SEGMENT[family];
                    if (size < range.min || size > range.max)
                        found.push(`${where}.mss, ${size} bytes on ${name} for ${family}: EOS takes ${range.min} to ${range.max}`);
                    if (claimed.has(`${name} ${family}`))
                        found.push(`${where}, ${name} has a clamp for ${family} already: EOS keeps one on an interface`);
                    claimed.add(`${name} ${family}`);
                }
            }
        });

        return found;
    }

    /** What EOS can't do on this switch. */
    private static firewallRefusals(device: Device): string[] {
        const firewall = device.firewall;
        const found: string[] = [];
        const check = (key: string, present: boolean, reason: string) => {
            if (present) found.push(`firewall.${key}, ${reason}`);
        };

        for (const [name, set] of Object.entries(firewall?.address_sets ?? {}))
            if (set === "external")
                found.push(
                    `firewall.address_sets.${name}, a set filled outside Circuit: an EOS list holds its addresses and has no set to fill`
                );

        check(
            "filter.forward",
            firewall?.filter?.forward !== undefined,
            "an EOS routed list also filters traffic to the switch, and sees no interface a packet leaves: write ingress_acl on each routed port"
        );
        check("filter.output", firewall?.filter?.output !== undefined, "EOS's control-plane lists filter what arrives only");
        check(
            "nat",
            firewall?.nat !== undefined,
            "no NAT on this switch: Arista documents NAT for the 7150, the R series, and the 7050X3, not the 7060X"
        );
        check(
            "flood_limits",
            firewall?.flood_limits !== undefined,
            "EOS limits no flood for each address: limit what reaches the CPU with system.cpu_protection"
        );
        check("conntrack_helpers", firewall?.conntrack_helpers !== undefined, "EOS tracks no connections to help");
        check("untracked", firewall?.untracked !== undefined, "EOS tracks no connections, so none is left untracked");
        check(
            "malformed",
            firewall?.malformed !== undefined,
            "EOS has no setting that drops malformed packets: write deny rules for what you know to be broken"
        );
        check("ipsec", firewall?.ipsec !== undefined, "EOS runs IPsec on its R series, not on the 7060X");

        return found;
    }

    private static cpuRefusals(device: Device): string[] {
        const protection = device.system?.cpu_protection;
        if (!protection) return [];

        return EosAcls.CPU_KINDS.filter((kind) => protection[kind] !== undefined).map(
            (kind) =>
                `system.cpu_protection.${kind}, EOS limits the CPU by function (copp-system-*), not by protocol: drop what you don't want in firewall.filter.input`
        );
    }
}
