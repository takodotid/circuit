import { presets } from "../config/presets";
import { Address } from "./address";
import { Utils } from "./utils";
import type {
    AdvertisedPrefix,
    AsNumbers,
    AsRange,
    BgpFamily,
    BoundHost,
    DeterministicPoolNatRule,
    Device,
    DeviceLink,
    Dhcpv6Server,
    Dscp,
    EvpnVxlan,
    Family,
    FilterRule,
    Interface,
    InterfaceKind,
    Isis,
    IsisAuthentication,
    Lag,
    Limit,
    NatRule,
    NeighborSettings,
    Port,
    PortRange,
    Ports,
    Prefix,
    Protocol,
    QosTrust,
    Rate,
    RateLimit,
    Routed,
    RouteMatch,
    RouteRule,
    RouterAdvertisement,
    TwoRateLimit,
} from "../model";

export type ProtocolMatch = { protocol?: Protocol | number; src_port?: Ports; dst_port?: Ports };

type PrefixLimit = { limit: number; restart_after?: number; warn_only?: boolean };

type OwnRoute = "originated" | "aggregate";

type PolicyOutcome = "accept" | "reject" | "unknown";

type Announcement = { neighbor: string; prefix: string };

type OfferedPrefix = { prefix: string; orLonger: boolean };

export type RateLimited = { where: string; name: string; kind: "ethernet" | "lag" | "vlan_interface"; rateLimit: RateLimit };

export type Scheduled = { where: string; name: string; kind: "ethernet" | "lag" | "vlan_interface"; scheduler: string };

export type Trusting = { where: string; name: string; kind: "ethernet" | "lag" | "vlan_interface"; trust: readonly QosTrust[] };

export type NamedInterface = { name: string; kind: InterfaceKind; settings: Interface };

export type Holder = { where: string; name: string; kind: "ethernet" | InterfaceKind; settings: Routed };

export type SharedUrpf = {
    mode?: NonNullable<Routed["urpf"]>[Family];
    setting: Holder[];
    missing: string[];
};

export type PoolAddress = { address: string; subscribers: Prefix; blocks: { subscriber: string; ports: PortRange }[] };

export type TestedFeature =
    | "bfd-timers"
    | "static-route-bfd"
    | "multihop-bfd"
    | "alarm-severity"
    | "mac-limit"
    | "ethertype-filter"
    | "port-binding"
    | "management-vdom"
    | "routing-tables";

export type BuiltFeature =
    | "eoip"
    | "round-robin-lag"
    | "link-check"
    | "shaping"
    | "port-shaping"
    | "tcp-mss"
    | "proxy-arp"
    | "dhcp-client"
    | "lag-mac"
    | "wireguard-table"
    | "upnp"
    | "nat-state"
    | "urpf"
    | "vrf-imports"
    | "rate-limit"
    | "rate-limit-per-prefix"
    | "marking"
    | "marking-class"
    | "queues"
    | "qos-trust"
    | "ospf-ranges"
    | "ospf-priority"
    | "ospf-unicast-links"
    | "ospf-range-cost"
    | "ospf-virtual-links"
    | "ospf-traffic-engineering";

export class Derive {
    static readonly POOL_PORTS: PortRange = { min: 1024, max: 65535 };

    private static readonly KINDS: readonly InterfaceKind[] = [
        "lag",
        "vlan_interface",
        "bridge",
        "loopback",
        "gre",
        "vxlan",
        "ipsec",
        "wireguard",
        "eoip",
        "pseudowire",
        "pppoe_client",
    ];

    private static readonly UNTESTED_PORT_FIELDS = [
        ["mac_limit", "mac-limit"],
        ["ethertypes", "ethertype-filter"],
        ["bound_to", "port-binding"],
    ] as const;

    private static readonly BOUND_ALWAYS: Readonly<Record<Family, readonly string[]>> = {
        ipv4: ["0.0.0.0/32"],
        ipv6: ["fe80::/10", "::/128"],
    };

    private static readonly UNCHECKED_KINDS: readonly Holder["kind"][] = ["loopback", "bridge", "pseudowire"];

    static readonly RATE_UNITS = { k: 1e3, M: 1e6, G: 1e9 } as const;

    static readonly BITS_PER_BYTE = 8;

    static readonly PROTOCOL_NUMBERS: Readonly<Record<Protocol, number>> = {
        tcp: 6,
        udp: 17,
        icmp: 1,
        gre: 47,
        esp: 50,
        ah: 51,
        ospf: 89,
        vrrp: 112,
    };

    static readonly ICMPV6 = 58;

    static readonly LAST_PROTOCOL = 255;

    static protocolNumber(protocol: Protocol | number, family?: Family): number {
        if (typeof protocol === "number") return protocol;
        return protocol === "icmp" && family === "ipv6" ? Derive.ICMPV6 : Derive.PROTOCOL_NUMBERS[protocol];
    }

    static protocolMatches(device: Device): { where: string; match: ProtocolMatch }[] {
        const firewall = device.firewall;
        const each = (where: string, rules: readonly { if?: ProtocolMatch }[] | undefined) =>
            (rules ?? []).flatMap((rule, index) => (rule.if ? [{ where: `${where}[${index}]`, match: rule.if }] : []));

        return [
            ...Object.entries(firewall?.filter ?? {}).flatMap(([chain, settings]) =>
                each(`firewall.filter.${chain}.rules`, settings?.rules)
            ),
            ...each("firewall.nat.source", firewall?.nat?.source),
            ...each("firewall.nat.destination", firewall?.nat?.destination),
            ...each("firewall.flood_limits", firewall?.flood_limits),
            ...each("qos.marking", device.qos?.marking),
            ...Object.entries(device.switching?.acls ?? {}).flatMap(([name, rules]) => each(`switching.acls.${name}`, rules)),
        ];
    }

    static readonly DSCP: Readonly<Record<Dscp, number>> = {
        cs0: 0,
        cs1: 8,
        cs2: 16,
        cs3: 24,
        cs4: 32,
        cs5: 40,
        cs6: 48,
        cs7: 56,
        af11: 10,
        af12: 12,
        af13: 14,
        af21: 18,
        af22: 20,
        af23: 22,
        af31: 26,
        af32: 28,
        af33: 30,
        af41: 34,
        af42: 36,
        af43: 38,
        ef: 46,
        "voice-admit": 44,
        le: 1,
        nqb: 45,
    };

    private static readonly MANAGEMENT_SERVICES = ["ssh", "telnet", "http", "https", "api", "api_tls", "ftp", "native_protocol"] as const;

    private static readonly SWITCH_SERVICES = ["ssh", "telnet", "snmp"] as const;

    private static readonly LINK_LOCAL = "fe80::/10";

    static readonly VPLS_FAMILY = "l2vpn-vpls";

    private static readonly MIN_RA_INTERVAL = 3;
    private static readonly RA_INTERVAL_SHARE = 3;

    static addressSet(device: Device, name: string): readonly string[] {
        const set = device.firewall?.address_sets?.[name];
        return Array.isArray(set) ? set : [];
    }

    static isExternal(device: Device, name: string | undefined): boolean {
        return name !== undefined && device.firewall?.address_sets?.[name] === "external";
    }

    static externalSets(device: Device): string[] {
        return Object.keys(device.firewall?.address_sets ?? {}).filter((name) => Derive.isExternal(device, name));
    }

    static interfaces(device: Device): NamedInterface[] {
        return Derive.KINDS.flatMap((kind) =>
            Object.entries<Interface | undefined>(device.interfaces?.[kind] ?? {}).flatMap(([name, settings]) =>
                settings ? [{ name, kind, settings }] : []
            )
        );
    }

    /** The link of a port to a device of the project, and not to external equipment. */
    static cable(port: Pick<Port, "link"> | undefined): DeviceLink | undefined {
        const link = port?.link;
        return link?.outside === undefined ? link : undefined;
    }

    static ports(device: Device): [string, Port][] {
        return Object.entries<Port | undefined>(device.interfaces?.ethernet ?? {}).flatMap(([name, port]) =>
            port ? [[name, port] as [string, Port]] : []
        );
    }

    static boundSources(host: BoundHost): Record<Family, string[]> {
        const own = (family: Family) =>
            host.addresses.filter((address) => Address.family(address.split("/")[0]!) === family).map(Address.withLength);
        return { ipv4: [...own("ipv4"), ...Derive.BOUND_ALWAYS.ipv4], ipv6: [...own("ipv6"), ...Derive.BOUND_ALWAYS.ipv6] };
    }

    static switchedHolders(device: Device): { where: string; settings: Port | Lag }[] {
        const lags = Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, lag]) =>
            lag ? [{ where: `interfaces.lag.${name}`, settings: lag }] : []
        );
        return [...Derive.ports(device).map(([name, settings]) => ({ where: `interfaces.ethernet.${name}`, settings })), ...lags];
    }

    static stackedTags(device: Device): { tpid: string[]; innerVlans: string[] } {
        const vlanInterfaces = Object.entries(device.interfaces?.vlan_interface ?? {});
        return {
            tpid: Derive.switchedHolders(device).flatMap(({ where, settings }) => (settings.tpid === "0x88a8" ? [`${where}.tpid`] : [])),
            innerVlans: vlanInterfaces.flatMap(([name, iface]) =>
                iface?.inner_vlan_id === undefined ? [] : [`interfaces.vlan_interface.${name}.inner_vlan_id`]
            ),
        };
    }

    static rateLimited(device: Device): RateLimited[] {
        const kinds = ["ethernet", "lag", "vlan_interface"] as const;
        return kinds.flatMap((kind) =>
            Object.entries<{ rate_limit?: RateLimit } | undefined>(device.interfaces?.[kind] ?? {}).flatMap(([name, settings]) =>
                settings?.rate_limit ? [{ where: `interfaces.${kind}.${name}`, name, kind, rateLimit: settings.rate_limit }] : []
            )
        );
    }

    static scheduled(device: Device): Scheduled[] {
        const kinds = ["ethernet", "lag", "vlan_interface"] as const;
        return kinds.flatMap((kind) =>
            Object.entries<{ scheduler?: string } | undefined>(device.interfaces?.[kind] ?? {}).flatMap(([name, settings]) =>
                settings?.scheduler ? [{ where: `interfaces.${kind}.${name}`, name, kind, scheduler: settings.scheduler }] : []
            )
        );
    }

    static trusting(device: Device): Trusting[] {
        const kinds = ["ethernet", "lag", "vlan_interface"] as const;
        return kinds.flatMap((kind) =>
            Object.entries<{ qos_trust?: readonly QosTrust[] } | undefined>(device.interfaces?.[kind] ?? {}).flatMap(([name, settings]) =>
                settings?.qos_trust?.length ? [{ where: `interfaces.${kind}.${name}`, name, kind, trust: settings.qos_trust }] : []
            )
        );
    }

    static isTwoRate(limit: Limit | TwoRateLimit): limit is TwoRateLimit {
        return typeof limit === "object" && limit.pir !== undefined;
    }

    static oneRate(limit: Limit | TwoRateLimit | undefined): Limit | undefined {
        return limit === undefined || Derive.isTwoRate(limit) ? undefined : limit;
    }

    static twoRates(device: Device): { where: string; limit: TwoRateLimit }[] {
        return Derive.rateLimited(device).flatMap(({ where, rateLimit }) =>
            (["input", "output"] as const).flatMap((direction) => {
                const limit = rateLimit[direction];
                return limit && Derive.isTwoRate(limit) ? [{ where: `${where}.rate_limit.${direction}`, limit }] : [];
            })
        );
    }

    static limitsOutput(rateLimit: RateLimit): "output" | "per_prefix.output" | undefined {
        if (rateLimit.output) return "output";
        if (rateLimit.per_prefix?.output) return "per_prefix.output";
        return undefined;
    }

    static limit(limit: Limit): { rate: Rate; burst?: number } {
        return typeof limit === "string" ? { rate: limit } : { rate: limit.cir, burst: limit.bc };
    }

    static bitsPerSecond(rate: Rate): number {
        const zeros = Math.log10(Derive.RATE_UNITS[rate.slice(-1) as keyof typeof Derive.RATE_UNITS]);
        return Number(`${rate.slice(0, -1)}e${zeros}`);
    }

    static holders(device: Device): Holder[] {
        return [
            ...Derive.ports(device).map(([name, settings]): Holder => ({
                where: `interfaces.ethernet.${name}`,
                name,
                kind: "ethernet",
                settings,
            })),
            ...Derive.interfaces(device).map(({ name, kind, settings }): Holder => ({
                where: `interfaces.${kind}.${name}`,
                name,
                kind,
                settings,
            })),
        ];
    }

    static routerAdvertisement(settings: Pick<Routed, "ipv6_ra">): RouterAdvertisement | undefined {
        const ra = settings.ipv6_ra;
        if (!ra) return undefined;
        return ra === true ? {} : ra;
    }

    static advertisedPrefixes(
        settings: Pick<Routed, "ipv6_ra"> & { addresses?: readonly (string | { address: string })[] }
    ): AdvertisedPrefix[] {
        const ra = Derive.routerAdvertisement(settings);
        if (!ra) return [];
        if (ra.prefixes) return [...ra.prefixes];

        return Derive.ipv6Networks(settings).map((prefix) => ({ prefix }));
    }

    static ipv6Networks(settings: { addresses?: readonly (string | { address: string })[] }): Prefix[] {
        const addresses = (settings.addresses ?? []).map((entry) => (typeof entry === "string" ? entry : entry.address));
        const networks = addresses.filter((address) => Address.family(address) === "ipv6").map((address) => Address.prefixOf(address));
        return [...new Set(networks)];
    }

    static dhcpv6Network(device: Device, server: Dhcpv6Server): Prefix | undefined {
        const networks = Derive.ipv6Networks(Derive.settings(device, server.interface) ?? {});
        const pool = server.pool;
        if (!pool) return networks[0];
        return networks.find((network) => pool.every((address) => Address.isValid(address) && Address.contains(network, address)));
    }

    static minAdvertisementInterval(interval: number): number {
        return Math.max(Derive.MIN_RA_INTERVAL, Math.floor(interval / Derive.RA_INTERVAL_SHARE));
    }

    static hasFamily(settings: Routed | Port, family: Family): boolean {
        const addresses = (settings.addresses ?? []).map((entry) => (typeof entry === "string" ? entry : entry.address));
        const dhcp = family === "ipv4" && "dhcp_client" in settings && Boolean(settings.dhcp_client);
        return dhcp || addresses.some((address) => Address.family(address) === family);
    }

    static sharesNetwork(device: Device, address: string, vrf: string | undefined): boolean | undefined {
        const host = address.split("%")[0]!;
        const family = Address.family(host);
        if (family === "ipv6" && Address.contains(Derive.LINK_LOCAL, host)) return true;

        const holders = Derive.holders(device).filter(({ settings }) => settings.vrf === vrf);
        const onNetwork = (entry: NonNullable<Routed["addresses"]>[number]) =>
            typeof entry === "string"
                ? Address.contains(entry, host)
                : entry.peer_address === host || Address.contains(entry.address, host);
        if (holders.some(({ settings }) => (settings.addresses ?? []).some(onNetwork))) return true;

        const dhcp = holders.some(({ settings }) => "dhcp_client" in settings && Boolean(settings.dhcp_client));
        return family === "ipv4" && dhcp ? undefined : false;
    }

    static sharedUrpf(holders: readonly Holder[], family: Family): SharedUrpf {
        const checked = holders.filter(({ kind }) => !Derive.UNCHECKED_KINDS.includes(kind));
        const setting = checked.filter(({ settings }) => settings.urpf?.[family]);
        const routed = checked.filter(({ settings }) => Derive.hasFamily(settings, family));
        const modes = new Set([...setting, ...routed].map(({ settings }) => settings.urpf?.[family]));
        const missing = routed.filter(({ settings }) => !settings.urpf?.[family]).map(({ name }) => name);

        return { mode: modes.size === 1 ? [...modes][0] : undefined, setting, missing };
    }

    static settings(device: Device, name: string): Port | Interface | undefined {
        return device.interfaces?.ethernet?.[name] ?? Derive.interfaces(device).find((entry) => entry.name === name)?.settings;
    }

    static lagIds(device: Device): Map<string, number> {
        const numbers = new Map<string, number>();
        let position = 0;

        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {})) {
            position++;
            numbers.set(name, lag?.id ?? position);
        }

        return numbers;
    }

    static unicastFamilies(settings: Pick<NeighborSettings, "address_families">, address: string): Family[] {
        const families = settings.address_families ?? [Address.family(address)];
        return families.filter((family): family is Family => family === "ipv4" || family === "ipv6");
    }

    static vpnFamilies(settings: Pick<NeighborSettings, "address_families">): BgpFamily[] {
        return (settings.address_families ?? []).filter(
            (family) => family === "vpnv4" || family === "vpnv6" || family === Derive.VPLS_FAMILY
        );
    }

    static l3vpn(device: Device): string[] {
        const found: string[] = [];
        for (const [name, vrf] of Object.entries(device.routing?.vrfs ?? {})) {
            if (vrf?.route_distinguisher !== undefined) found.push(`routing.vrfs.${name}.route_distinguisher`);
            if (vrf?.route_targets) found.push(`routing.vrfs.${name}.route_targets`);
            for (const way of ["import_policy", "export_policy"] as const) if (vrf?.[way]) found.push(`routing.vrfs.${name}.${way}`);
        }

        for (const { where, settings } of Derive.bgpSessions(device)) {
            const families = Derive.vpnFamilies(settings).filter((family) => family !== Derive.VPLS_FAMILY);
            if (families.length) found.push(`${where}.address_families ${families.join(" and ")}`);
        }
        return found;
    }

    static carriesEvpn(settings: Pick<NeighborSettings, "address_families">): boolean {
        return (settings.address_families ?? []).includes("l2vpn-evpn");
    }

    static evpnVxlans(device: Device): [string, EvpnVxlan][] {
        return Object.entries(device.interfaces?.vxlan ?? {}).flatMap(([name, vxlan]) =>
            vxlan?.evpn ? [[name, vxlan as EvpnVxlan] as [string, EvpnVxlan]] : []
        );
    }

    static evpn(device: Device): string[] {
        const bgp = device.routing?.bgp;
        const sessions = [
            ...Object.entries(bgp?.neighbor_groups ?? {}).map(([name, settings]) => ({ where: `neighbor_groups.${name}`, settings })),
            ...Object.entries(bgp?.neighbors ?? {}).map(([name, settings]) => ({ where: `neighbors.${name}`, settings })),
        ];
        return [
            ...Derive.evpnVxlans(device).map(([name]) => `interfaces.vxlan.${name}`),
            ...sessions
                .filter(({ settings }) => Derive.carriesEvpn(settings ?? {}))
                .map(({ where }) => `routing.bgp.${where}.address_families l2vpn-evpn`),
        ];
    }

    static vpls(device: Device): string[] {
        const vlans = Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) =>
            vlan?.vpls ? [`switching.vlans.${name}.vpls`] : []
        );
        const sessions = Derive.bgpSessions(device).flatMap(({ where, settings }) =>
            settings.address_families?.includes(Derive.VPLS_FAMILY) ? [`${where}.address_families ${Derive.VPLS_FAMILY}`] : []
        );
        return [...vlans, ...sessions];
    }

    private static bgpSessions(device: Device): { where: string; settings: NeighborSettings }[] {
        const bgp = device.routing?.bgp;
        return [
            ...Object.entries(bgp?.neighbor_groups ?? {}).map(([name, settings]) => ({
                where: `routing.bgp.neighbor_groups.${name}`,
                settings,
            })),
            ...Object.entries(bgp?.neighbors ?? {}).map(([name, settings]) => ({ where: `routing.bgp.neighbors.${name}`, settings })),
        ].flatMap(({ where, settings }) => (settings ? [{ where, settings }] : []));
    }

    static prefixLimit(settings: NeighborSettings): PrefixLimit | undefined {
        const max = settings.max_prefixes;
        return typeof max === "number" ? { limit: max } : max;
    }

    static announcements(device: Device): Announcement[] {
        const bgp = device.routing?.bgp;
        const aggregates = bgp?.aggregates ?? [];
        const suppressed = (prefix: string) =>
            aggregates.some(
                (aggregate) =>
                    aggregate.summary_only &&
                    Address.split(aggregate.prefix).len < Address.split(prefix).len &&
                    Address.contains(aggregate.prefix, prefix)
            );
        const own: { prefix: string; route: OwnRoute }[] = [
            ...(bgp?.originated_prefixes ?? [])
                .filter((prefix) => !suppressed(prefix))
                .map((prefix) => ({ prefix, route: "originated" as const })),
            ...aggregates.map(({ prefix }) => ({ prefix, route: "aggregate" as const })),
        ];

        return Object.entries(bgp?.neighbors ?? {}).flatMap(([neighbor, written]) => {
            const group = written.neighbor_group ? bgp?.neighbor_groups?.[written.neighbor_group] : undefined;
            const settings = { ...group, ...written };
            const families = Derive.unicastFamilies(settings, written.address);
            const policy = settings.export_policy;

            const defaults = settings.send_default_route ? families.map((family) => presets.default_routes[family]) : [];
            const exported = own.filter(
                ({ prefix, route }) =>
                    families.includes(Address.split(prefix).family) &&
                    policy !== undefined &&
                    Derive.exportOf(device, policy, prefix, route) === "accept"
            );
            const prefixes = new Set([...defaults, ...exported.map(({ prefix }) => prefix)].map((prefix) => Address.canonical(prefix)));

            return [...prefixes].map((prefix) => ({ neighbor, prefix }));
        });
    }

    static exportOf(device: Device, policy: string, prefix: string, route: OwnRoute): PolicyOutcome | undefined {
        return Derive.ownRouteThrough(device, policy, prefix, { tagged: route === "aggregate" }, []);
    }

    static offered(device: Device, policy: string | undefined): OfferedPrefix[] {
        return policy === undefined ? [] : Derive.offeredFrom(device, policy, new Set());
    }

    static isOffered(offered: readonly OfferedPrefix[], prefix: string): boolean {
        return offered.some((entry) =>
            entry.orLonger ? Address.contains(entry.prefix, prefix) : Address.canonical(entry.prefix) === Address.canonical(prefix)
        );
    }

    private static offeredFrom(device: Device, policy: string, read: Set<string>): OfferedPrefix[] {
        if (read.has(policy)) return [];
        read.add(policy);

        return (device.routing?.policies?.[policy] ?? []).flatMap((rule): OfferedPrefix[] => {
            if ("call" in rule && rule.call) return Derive.offeredFrom(device, rule.call, read);

            const { if: match, then } = rule as RouteRule;
            if (then !== "accept") return [];
            if (match?.prefix) return [{ prefix: match.prefix, orLonger: false }];

            const set = match?.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
            if (!set || !("prefixes" in set)) return [];
            const prefixes = Array.isArray(set.prefixes) ? set.prefixes : Object.values(set.prefixes);
            return prefixes.map((prefix) => ({ prefix, orLonger: true }));
        });
    }

    private static ownRouteThrough(
        device: Device,
        policy: string,
        prefix: string,
        carried: { tagged: boolean },
        running: readonly string[]
    ): PolicyOutcome | undefined {
        if (running.includes(policy)) return "unknown";

        for (const rule of device.routing?.policies?.[policy] ?? []) {
            if ("call" in rule && rule.call) {
                const called = Derive.ownRouteThrough(device, rule.call, prefix, carried, [...running, policy]);
                if (called) return called;
                continue;
            }

            if ("communities" in rule && rule.communities) return "unknown";

            const { if: match, set, then } = rule as RouteRule;
            const matched = Derive.matchesOwn(device, match ?? {}, prefix, carried.tagged);
            if (!matched) continue;

            const added = [set?.standard_communities, set?.add_standard_communities, set?.large_communities, set?.add_large_communities];
            if (added.some((communities) => communities?.length)) carried.tagged = true;
            if (!then) continue;

            return matched === "unknown" ? "unknown" : then;
        }

        return undefined;
    }

    private static matchesOwn(device: Device, match: RouteMatch, prefix: string, tagged: boolean): boolean | "unknown" {
        const { len, family } = Address.split(prefix);
        const set = match.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
        const listed = set && "prefixes" in set ? (Array.isArray(set.prefixes) ? set.prefixes : Object.values(set.prefixes)) : undefined;
        const community = match.standard_community !== undefined || match.large_community !== undefined;

        if (match.family && match.family !== family) return false;
        if (match.prefix && Address.canonical(Address.prefixOf(match.prefix)) !== Address.canonical(Address.prefixOf(prefix))) return false;
        if (listed && !listed.some((outer) => Address.contains(outer, prefix))) return false;
        if (match.prefix_length && (len < (match.prefix_length.min ?? 0) || len > (match.prefix_length.max ?? Address.bits(family))))
            return false;
        if (community && !tagged) return false;

        const unknown =
            (match.prefix_set !== undefined && !listed) ||
            community ||
            [match.as_path_length, match.as_path_contains, match.first_as, match.origin_as, match.rpki].some(
                (condition) => condition !== undefined
            );
        return unknown ? "unknown" : true;
    }

    static subscribersPerAddress(src: Prefix, pool: Prefix): number {
        const shift = Address.split(pool).len - Address.split(src).len;
        return shift < 0 ? 0 : 2 ** shift;
    }

    static poolAddresses(rule: DeterministicPoolNatRule): PoolAddress[] {
        const src = [rule.if?.src].flat()[0];
        if (!src || !Address.isCidr(src) || !Address.isCidr(rule.to_pool)) return [];

        const perAddress = Derive.subscribersPerAddress(src, rule.to_pool);
        if (!perAddress) return [];

        const pool = Address.range(rule.to_pool);
        const first = Address.range(src).first;
        const length = Address.bits("ipv4") - Math.log2(perAddress);
        const addresses: PoolAddress[] = [];

        for (let index = 0n; pool.first + index <= pool.last; index++) {
            const start = first + index * BigInt(perAddress);
            const blocks = Array.from({ length: perAddress }, (_, offset) => {
                const min = Derive.POOL_PORTS.min + offset * rule.port_set_size;
                return {
                    subscriber: Address.fromNumber(start + BigInt(offset), "ipv4"),
                    ports: { min, max: min + rule.port_set_size - 1 },
                };
            });
            addresses.push({
                address: Address.fromNumber(pool.first + index, "ipv4"),
                subscribers: `${Address.fromNumber(start, "ipv4")}/${length}`,
                blocks,
            });
        }

        return addresses;
    }

    private static readonly BASE = 10;

    static asRanges(numbers: AsNumbers): AsRange[] {
        return [numbers].flat().map((each) => (typeof each === "number" ? { min: each, max: each } : each));
    }

    static numberPatterns(min: number, max: number): string[] {
        const patterns: string[] = [];

        for (let low = min; low <= max;) {
            const length = String(low).length;
            const high = Math.min(max, Derive.BASE ** length - 1);

            let any = 0;
            while (any < length - 1 && low % Derive.BASE ** (any + 1) === 0 && low + Derive.BASE ** (any + 1) - 1 <= high) any++;
            const block = Derive.BASE ** any;
            const first = Math.floor(low / block) % Derive.BASE;
            let last = first;
            while (last < Derive.BASE - 1 && low + (last - first + 2) * block - 1 <= high) last++;

            const above = Math.floor(low / (block * Derive.BASE));
            const digit = first === last ? `${first}` : `[${first}-${last}]`;
            patterns.push(`${above || ""}${digit}${"[0-9]".repeat(any)}`);
            low += (last - first + 1) * block;
        }

        return patterns;
    }

    static isisAuthentications(device: Device): { where: string; authentication: IsisAuthentication }[] {
        const isis = device.routing?.isis;
        const found = isis?.authentication ? [{ where: "routing.isis.authentication", authentication: isis.authentication }] : [];
        for (const [level, settings] of Object.entries(isis?.levels ?? {}))
            if (settings?.authentication)
                found.push({ where: `routing.isis.levels.${level}.authentication`, authentication: settings.authentication });

        return found;
    }

    static isisAuthentication(isis: Isis, level: 1 | 2): IsisAuthentication | undefined {
        return isis.levels?.[level]?.authentication ?? isis.authentication;
    }

    static ipv4Networks(device: Device, iface: string): string[] {
        const addresses = (Derive.settings(device, iface)?.addresses ?? []).map((entry) =>
            typeof entry === "string" ? entry : entry.address
        );

        return addresses.filter((address) => Address.family(address) === "ipv4").map((address) => Address.prefixOf(address));
    }

    static unbuilt(device: Device, built: readonly BuiltFeature[] = []): string[] {
        const found: string[] = [];
        const notBuilt = "Circuit does not have this for this platform. Remove it.";
        const has = (feature: BuiltFeature) => built.includes(feature);

        if (!has("eoip")) for (const name of Object.keys(device.interfaces?.eoip ?? {})) found.push(`interfaces.eoip.${name}: ${notBuilt}`);

        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {})) {
            if (lag?.mode === "round_robin" && !has("round-robin-lag")) found.push(`interfaces.lag.${name}.mode round_robin: ${notBuilt}`);
            if (lag?.link_check && !has("link-check")) found.push(`interfaces.lag.${name}.link_check: ${notBuilt}`);
        }

        if (!has("shaping"))
            for (const { name, kind, settings } of Derive.interfaces(device))
                if (settings.shaping) found.push(`interfaces.${kind}.${name}.shaping: ${notBuilt}`);

        if (device.firewall?.tcp_mss && !has("tcp-mss")) found.push(`firewall.tcp_mss: ${notBuilt}`);

        for (const [name, port] of Derive.ports(device)) {
            if (port.dhcp_client && !has("dhcp-client")) found.push(`interfaces.ethernet.${name}.dhcp_client: ${notBuilt}`);
            if (port.shaping && !has("port-shaping")) found.push(`interfaces.ethernet.${name}.shaping: ${notBuilt}`);
        }
        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {}))
            if (lag?.mac && !has("lag-mac")) found.push(`interfaces.lag.${name}.mac: ${notBuilt}`);
        for (const [name, wireguard] of Object.entries(device.interfaces?.wireguard ?? {}))
            if (wireguard?.routing_table && !has("wireguard-table")) found.push(`interfaces.wireguard.${name}.routing_table: ${notBuilt}`);
        if (device.services?.upnp && !has("upnp")) found.push(`services.upnp: ${notBuilt}`);

        const chains: { where: string; rules: readonly (FilterRule | NatRule)[] | undefined }[] = [
            ...Object.entries(device.firewall?.filter ?? {}).map(([chain, settings]) => ({
                where: `firewall.filter.${chain}.rules`,
                rules: settings?.rules,
            })),
            { where: "firewall.nat.source", rules: device.firewall?.nat?.source },
            { where: "firewall.nat.destination", rules: device.firewall?.nat?.destination },
        ];
        if (!has("nat-state"))
            for (const { where, rules } of chains)
                (rules ?? []).forEach((rule, index) => {
                    if (rule.if?.connection_nat_state) found.push(`${where}[${index}].if.connection_nat_state: ${notBuilt}`);
                });

        if (!has("proxy-arp"))
            for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {}))
                if (iface?.proxy_arp) found.push(`interfaces.vlan_interface.${name}.proxy_arp: ${notBuilt}`);

        if (!has("urpf"))
            for (const { where, settings } of Derive.holders(device)) if (settings.urpf) found.push(`${where}.urpf: ${notBuilt}`);

        if (device.routing?.vrf_imports && !has("vrf-imports")) found.push(`routing.vrf_imports: ${notBuilt}`);

        for (const { where, rateLimit } of Derive.rateLimited(device)) {
            if (!has("rate-limit")) found.push(`${where}.rate_limit: ${notBuilt}`);
            else if (rateLimit.per_prefix && !has("rate-limit-per-prefix")) found.push(`${where}.rate_limit.per_prefix: ${notBuilt}`);
        }
        if (device.qos?.marking && !has("marking")) found.push(`qos.marking: ${notBuilt}`);
        if (!has("queues")) {
            for (const field of ["classes", "default_class", "schedulers"] as const)
                if (device.qos?.[field] !== undefined) found.push(`qos.${field}: ${notBuilt}`);
            for (const { where } of Derive.scheduled(device)) found.push(`${where}.scheduler: ${notBuilt}`);
        }
        if (!has("qos-trust")) for (const { where } of Derive.trusting(device)) found.push(`${where}.qos_trust: ${notBuilt}`);
        if (has("marking") && !has("marking-class"))
            (device.qos?.marking ?? []).forEach((rule, index) => {
                if (rule.then.class !== undefined) found.push(`qos.marking[${index}].then.class: ${notBuilt}`);
            });

        found.push(...Derive.unbuiltOspf(device, has));
        return found;
    }

    private static unbuiltOspf(device: Device, has: (feature: BuiltFeature) => boolean): string[] {
        const found: string[] = [];
        const untried = "This is not tested on a device of this platform. Remove it.";

        for (const [areaId, area] of Object.entries(device.routing?.ospf?.areas ?? {})) {
            const where = `routing.ospf.areas.${areaId}`;
            if (area.ranges && !has("ospf-ranges")) found.push(`${where}.ranges: ${untried}`);
            (area.ranges ?? []).forEach((range, index) => {
                if (range.cost !== undefined && !has("ospf-range-cost")) found.push(`${where}.ranges[${index}].cost: ${untried}`);
            });
            if (area.virtual_links && !has("ospf-virtual-links")) found.push(`${where}.virtual_links: ${untried}`);
            if (area.traffic_engineering && !has("ospf-traffic-engineering")) found.push(`${where}.traffic_engineering: ${untried}`);

            for (const [name, settings] of Object.entries(area.interfaces)) {
                const at = `${where}.interfaces.${name}`;
                if (settings?.priority !== undefined && !has("ospf-priority")) found.push(`${at}.priority: ${untried}`);
                if (has("ospf-unicast-links")) continue;
                if (settings?.network === "point-to-multipoint" || settings?.network === "non-broadcast")
                    found.push(`${at}.network ${settings.network}: ${untried}`);
                if (settings?.neighbors) found.push(`${at}.neighbors: ${untried}`);
            }
        }

        return found;
    }

    static radiusLeases(device: Device): string[] {
        const servers = [
            ...Object.entries(device.services?.dhcp_server ?? {}).map(([name, server]) => [`dhcp_server.${name}`, server] as const),
            ...Object.entries(device.services?.dhcpv6_server ?? {}).map(([name, server]) => [`dhcpv6_server.${name}`, server] as const),
        ];
        return servers.flatMap(([where, server]) =>
            (["radius", "acct_interim_interval"] as const)
                .filter((key) => server[key] !== undefined)
                .map((key) => `services.${where}.${key}`)
        );
    }

    static serviceVrfs(device: Device): { where: string; vrf: string }[] {
        const { management, monitoring, system } = device;
        const named: { where: string; vrf: string | undefined }[] = [
            ...Derive.MANAGEMENT_SERVICES.map((name) => ({ where: `management.${name}.vrf`, vrf: management?.[name]?.vrf })),
            { where: "monitoring.snmp.vrf", vrf: monitoring?.snmp?.vrf },
            { where: "system.ntp.vrf", vrf: system?.ntp?.vrf },
            { where: "system.dns.vrf", vrf: system?.dns?.vrf },
            ...(monitoring?.syslog ?? []).map((collector, index) => ({ where: `monitoring.syslog[${index}].vrf`, vrf: collector.vrf })),
            ...(system?.aaa?.radius ?? []).map((server, index) => ({ where: `system.aaa.radius[${index}].vrf`, vrf: server.vrf })),
        ];
        return named.flatMap(({ where, vrf }) => (vrf ? [{ where, vrf }] : []));
    }

    static unbuiltMonitoring(device: Device): string[] {
        const monitoring = device.monitoring;
        const notBuilt = "Circuit does not have this for this platform. Remove it.";
        const found: string[] = [];

        if (monitoring?.snmp?.traps) found.push(`monitoring.snmp.traps: ${notBuilt}`);
        (monitoring?.syslog ?? []).forEach((collector, index) => {
            if (collector.transport_security) found.push(`monitoring.syslog[${index}].transport_security: ${notBuilt}`);
        });
        for (const key of ["active_timeout", "idle_timeout"] as const)
            if (monitoring?.flow_export?.[key] !== undefined) found.push(`monitoring.flow_export.${key}: ${notBuilt}`);

        return found;
    }

    static untested(device: Device, tested: readonly TestedFeature[] = []): string[] {
        const found: string[] = [];
        const routing = device.routing;
        const untested = "This is not tested on a device of this platform. Remove it.";
        const has = (feature: TestedFeature) => tested.includes(feature);

        if (routing?.bfd && !has("bfd-timers")) found.push(`routing.bfd: ${untested}`);
        if (device.system?.vdoms && !has("management-vdom")) found.push(`system.vdoms: ${untested}`);

        for (const route of routing?.static_routes ?? []) {
            if (route.bfd && !has("static-route-bfd")) found.push(`routing.static_routes ${route.prefix} bfd: ${untested}`);
            if (Utils.otherTable(route.routing_table) && !has("routing-tables"))
                found.push(`routing.static_routes ${route.prefix} routing_table: ${untested}`);
        }

        if (!has("routing-tables")) {
            if (routing?.tables) found.push(`routing.tables: ${untested}`);
            if (routing?.policy_routing) found.push(`routing.policy_routing: ${untested}`);
        }

        const bgp = routing?.bgp;

        for (const [name, group] of Object.entries(bgp?.neighbor_groups ?? {})) {
            if (Utils.otherTable(group?.routing_table) && !has("routing-tables"))
                found.push(`routing.bgp.neighbor_groups.${name}.routing_table: ${untested}`);
        }

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            if (!neighbor) continue;
            if (Utils.otherTable(neighbor.routing_table) && !has("routing-tables"))
                found.push(`routing.bgp.neighbors.${name}.routing_table: ${untested}`);

            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const bfd = neighbor.bfd ?? group?.bfd;
            const multihop = neighbor.multihop ?? group?.multihop;

            if (bfd && multihop && !has("multihop-bfd")) found.push(`routing.bgp.neighbors.${name}.bfd with multihop: ${untested}`);
        }

        if (!has("alarm-severity")) {
            for (const name of Object.keys(device.system?.alarms ?? {})) {
                found.push(`system.alarms.${name}: ${untested}`);
            }
        }

        const holders: { where: string; settings: Pick<Port, (typeof Derive.UNTESTED_PORT_FIELDS)[number][0]> | undefined }[] = [
            ...Derive.ports(device).map(([name, settings]) => ({ where: `interfaces.ethernet.${name}`, settings })),
            ...Object.entries(device.interfaces?.lag ?? {}).map(([name, settings]) => ({ where: `interfaces.lag.${name}`, settings })),
        ];

        for (const { where, settings } of holders) {
            for (const [field, feature] of Derive.UNTESTED_PORT_FIELDS) {
                if (settings?.[field] !== undefined && !has(feature)) found.push(`${where}.${field}: ${untested}`);
            }
        }

        return found;
    }

    static switchUnsupported(device: Device, ownSources: readonly ("ssh" | "telnet" | "snmp")[] = [], takesKeys = false): string[] {
        const found: string[] = [];

        for (const service of Derive.SWITCH_SERVICES) {
            const group = service === "snmp" ? "monitoring" : "management";
            const settings = service === "snmp" ? device.monitoring?.snmp : device.management?.[service];
            if (settings?.allow && !ownSources.includes(service))
                found.push(`${group}.${service}.allow: On this platform, each service uses management.allow. Remove it.`);
            if (settings?.port) found.push(`${group}.${service}.port`);
        }

        for (const [name, user] of Object.entries(device.system?.users ?? {})) {
            if (user?.description) found.push(`system.users.${name}.description`);
            if (user?.ssh_keys?.length && !takesKeys) found.push(`system.users.${name}.ssh_keys`);
        }

        if (device.system?.ip_stack) found.push("system.ip_stack");

        for (const [name, port] of Derive.ports(device)) {
            if (port.hardware_offload !== undefined) found.push(`interfaces.ethernet.${name}.hardware_offload`);
        }

        for (const { where, settings } of Derive.holders(device))
            if (settings.addresses?.some((entry) => typeof entry !== "string")) found.push(`${where}.addresses with peer_address`);
        for (const { name, kind, settings } of Derive.interfaces(device)) {
            if (settings.hardware_offload !== undefined) found.push(`interfaces.${kind}.${name}.hardware_offload`);
        }

        return found;
    }
}
