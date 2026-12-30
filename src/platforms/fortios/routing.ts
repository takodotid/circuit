import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import { Utils } from "../../core/utils";
import type {
    Device,
    Family,
    Neighbor,
    NeighborSettings,
    Ospf,
    OspfArea,
    OspfInterface,
    PolicyRule,
    PrefixSet,
    RouteMatch,
    RouteRule,
} from "../../model";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

type Lengths = { ge?: number; le?: number };

class RouteMaps {
    private readonly built = new Set<string>();

    constructor(
        private readonly root: FortiOsNode,
        private readonly device: Device
    ) {}

    private static slug(value: string): string {
        return value.replace(/\*/g, "any").replace(/[^A-Za-z0-9]+/g, "-");
    }

    private static patternOf(pattern: string): string {
        return `^${pattern.replace(/\*/g, "[0-9]+")}$`;
    }

    of(policy: string | undefined, family: Family): string {
        if (!policy) {
            if (!this.built.has(FortiOsRouting.REJECT_ALL)) {
                this.built.add(FortiOsRouting.REJECT_ALL);
                this.root.block("router route-map").entry(FortiOsRouting.REJECT_ALL).block("rule").entry(1).set("action", "deny");
            }

            return FortiOsRouting.REJECT_ALL;
        }

        const name = family === "ipv4" ? policy : `${policy}-v6`;
        if (this.built.has(name)) return name;
        this.built.add(name);

        const map = this.root.block("router route-map").entry(name);
        let number = 0;

        for (const rule of FortiOsRouting.flatten(this.device, policy)) {
            const only = FortiOsRouting.familyOfRule(this.device, rule);
            if (only && only !== family) continue;

            this.rule(map.block("rule").entry(++number), rule, family, `${name}-${number}`);
        }

        return name;
    }

    private rule(entry: FortiOsNode, rule: RouteRule, family: Family, label: string): void {
        const match = rule.if ?? {};
        const set = rule.set ?? {};
        const address = family === "ipv4" ? "match-ip-address" : "match-ip6-address";
        const bits = FortiOsRouting.BITS[family];

        if (match.prefix) {
            this.list(label, family, [[match.prefix, {}]]);
            entry.set(address, FortiOsTree.quote(label));
        } else if (match.prefix_set && match.prefix_length) {
            const name = `${match.prefix_set}-${match.prefix_length.min ?? 0}-${match.prefix_length.max ?? bits}`;
            const prefixes = this.prefixesOf(match.prefix_set);
            this.list(
                name,
                family,
                prefixes.map((prefix) => [
                    prefix,
                    FortiOsRouting.bounds(prefix, family, match.prefix_length?.min, match.prefix_length?.max),
                ])
            );
            entry.set(address, FortiOsTree.quote(name));
        } else if (match.prefix_set) {
            entry.set(address, FortiOsTree.quote(match.prefix_set));
        } else if (match.prefix_length) {
            const { min = 0, max = bits } = match.prefix_length;
            const name = `circuit-length-${min}-${max}`;
            const everything = family === "ipv4" ? "0.0.0.0/0" : "::/0";
            this.list(name, family, [[everything, FortiOsRouting.bounds(everything, family, min, max)]]);
            entry.set(address, FortiOsTree.quote(name));
        }

        const asPath = FortiOsRouting.asPathRegexes(match);
        if (asPath.length) entry.set("match-as-path", FortiOsTree.quote(this.asPathList(label, asPath)));

        if (match.standard_community) {
            const values = [match.standard_community].flat();
            const name = values.length === 1 ? `circuit-match-${RouteMaps.slug(values[0]!)}` : label;
            const patterns = values.some((value) => value.includes("*"));
            entry.set("match-community", FortiOsTree.quote(this.communities(name, values, patterns)));
        }

        if (set.local_pref !== undefined) entry.set("set-local-preference", set.local_pref);
        if (set.med !== undefined) entry.set("set-metric", set.med);
        if (set.prepend !== undefined)
            entry.set("set-aspath", FortiOsTree.quote(Array(set.prepend).fill(this.device.routing?.bgp?.asn).join(" ")));

        if (set.standard_communities) {
            entry.set("set-community", FortiOsTree.quoteAll([...set.standard_communities, ...(set.add_standard_communities ?? [])]));
        } else {
            if (set.add_standard_communities)
                entry.set("set-community", FortiOsTree.quoteAll(set.add_standard_communities)).set("set-community-additive", "enable");

            if (set.remove_standard_communities) {
                const name = `circuit-remove-${RouteMaps.slug(set.remove_standard_communities.join(" "))}`;
                entry.set("set-community-delete", FortiOsTree.quote(this.communities(name, set.remove_standard_communities, true)));
            }
        }

        if (set.next_hop && Address.family(set.next_hop) === family)
            entry.set(family === "ipv4" ? "set-ip-nexthop" : "set-ip6-nexthop", set.next_hop);

        if (rule.then === "reject") entry.set("action", "deny");
    }

    private prefixesOf(set: string): string[] {
        return FortiOsRouting.listed(this.device.routing?.prefix_sets?.[set]) ?? [];
    }

    private list(name: string, family: Family, rules: [string, Lengths | undefined][]): void {
        const rulesBlock = this.root.block(FortiOsRouting.PREFIX_LIST[family]).entry(name).block("rule");
        let number = 0;

        for (const [prefix, lengths] of rules) if (lengths) FortiOsRouting.listRule(rulesBlock.entry(++number), family, prefix, lengths);
    }

    private asPathList(name: string, regexes: readonly string[]): string {
        const rules = this.root.block("router aspath-list").entry(name).block("rule");
        regexes.forEach((regexp, index) =>
            rules
                .entry(index + 1)
                .set("action", "permit")
                .set("regexp", FortiOsTree.quote(regexp))
        );
        return name;
    }

    private communities(name: string, values: readonly string[], patterns: boolean): string {
        const list = this.root.block("router community-list").entry(name);
        if (patterns) list.set("type", "expanded");

        values.forEach((value, index) => {
            const rule = list
                .block("rule")
                .entry(index + 1)
                .set("action", "permit");
            if (patterns) rule.set("regexp", FortiOsTree.quote(RouteMaps.patternOf(value)));
            else rule.set("match", FortiOsTree.quote(value));
        });

        return name;
    }
}

export class FortiOsRouting {
    static readonly REJECT_ALL = "circuit-reject-all";

    static readonly UNFETCHED = "Fetched by circuit diff and apply";

    static readonly PREFIX_LIST = { ipv4: "router prefix-list", ipv6: "router prefix-list6" } as const;

    static readonly ACCESS_LIST = { ipv4: "router access-list", ipv6: "router access-list6" } as const;

    private static readonly NO_RPKI = "FortiOS 6.2 has no route origin validation. FortiOS 8.0 adds RPKI.";

    static readonly BITS = { ipv4: 32, ipv6: 128 } as const;

    private static readonly AS_FIELDS = ["as_path_contains", "first_as", "origin_as"] as const;

    private static readonly AS_ANCHORS = {
        as_path_contains: { before: "_", after: "_" },
        first_as: { before: "^", after: "_" },
        origin_as: { before: "_", after: "$" },
    } as const;

    private static readonly AS_PATH_FIELDS = ["as_path_length", ...FortiOsRouting.AS_FIELDS] as const;

    private static readonly ISIS_LEVELS = {
        "level-1": { type: "level-1", levels: [1] },
        "level-2": { type: "level-2-only", levels: [2] },
        "level-1-2": { type: "level-1-2", levels: [1, 2] },
    } as const;

    private static readonly ISIS_KEY_CHAIN = "circuit-isis-l";

    private static readonly KEY_LIFETIME = "00:00:00 01 01 2001 infinite";

    static neighborSettings(device: Device, neighbor: Neighbor): NeighborSettings {
        const group = neighbor.neighbor_group ? device.routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
        return { ...group, ...neighbor };
    }

    static familiesOfNeighbor(device: Device, neighbor: Neighbor): Family[] {
        return Derive.unicastFamilies(FortiOsRouting.neighborSettings(device, neighbor), neighbor.address);
    }

    static listed(set: PrefixSet | undefined): string[] | undefined {
        if (!set || !("prefixes" in set)) return undefined;
        return Array.isArray(set.prefixes) ? [...set.prefixes] : Object.values(set.prefixes);
    }

    static usesBfd(device: Device): boolean {
        const routes = (device.routing?.static_routes ?? []).some((route) => route.bfd);
        const areas = Object.values(device.routing?.ospf?.areas ?? {});
        const ospf = areas.some((area) => Object.values(area.interfaces).some((settings) => settings?.bfd));
        const bgp = Object.values(device.routing?.bgp?.neighbors ?? {}).some(
            (neighbor) => FortiOsRouting.neighborSettings(device, neighbor).bfd
        );
        return routes || ospf || bgp;
    }

    static render(root: FortiOsNode, device: Device): void {
        FortiOsRouting.prefixLists(root, device);
        FortiOsRouting.ospf(root, device);
        FortiOsRouting.ospf6(root, device);
        FortiOsRouting.isis(root, device);
        FortiOsRouting.bgp(root, device);
    }

    private static listPrefix(prefix: string, family: Family): string {
        return family === "ipv4" ? FortiOsNames.subnet(FortiOsNames.network(prefix)) : FortiOsNames.network(prefix);
    }

    static listRule(rule: FortiOsNode, family: Family, prefix: string, lengths: Lengths = {}): void {
        rule.set(family === "ipv4" ? "prefix" : "prefix6", FortiOsRouting.listPrefix(prefix, family));
        rule.set("ge", lengths.ge ?? FortiOsTree.UNSET);
        rule.set("le", lengths.le ?? FortiOsTree.UNSET);
    }

    static bounds(prefix: string, family: Family, min = 0, max: number = FortiOsRouting.BITS[family]): Lengths | undefined {
        const own = Address.split(FortiOsNames.network(prefix)).len;
        const low = Math.max(min, own);
        if (max < low) return undefined;
        if (low === own && max === own) return {};

        return { ...(low > own ? { ge: low } : {}), le: max };
    }

    private static prefixLists(root: FortiOsNode, device: Device): void {
        for (const [name, set] of Object.entries(device.routing?.prefix_sets ?? {})) {
            if (!set) continue;

            if ("source" in set) {
                const { registry, query, family } = set.source;
                const entry = root
                    .block(FortiOsRouting.PREFIX_LIST[family])
                    .entry(name)
                    .set("comments", FortiOsTree.quote(`${FortiOsRouting.UNFETCHED} from ${registry} ${query}`));
                const rule = entry.block("rule").entry(1);
                FortiOsRouting.listRule(rule, family, family === "ipv4" ? "0.0.0.0/0" : "::/0", { le: FortiOsRouting.BITS[family] });
                rule.set("action", "deny");
                continue;
            }

            const prefixes = FortiOsRouting.listed(set) ?? [];
            const family = prefixes[0] ? FortiOsNames.familyOfPrefix(prefixes[0]) : "ipv4";
            const entry = root.block(FortiOsRouting.PREFIX_LIST[family]).entry(name);
            prefixes.forEach((prefix, index) =>
                FortiOsRouting.listRule(entry.block("rule").entry(index + 1), family, prefix, FortiOsRouting.bounds(prefix, family))
            );
        }
    }

    private static networksOf(device: Device, name: string, family: Family): string[] {
        return FortiOsNames.addressesOf(FortiOsNames.settingsOf(device, name))
            .filter((address) => FortiOsNames.familyOfPrefix(address) === family)
            .map(FortiOsNames.network);
    }

    private static ospf(root: FortiOsNode, device: Device): void {
        const ospf = device.routing?.ospf;
        if (!ospf || !(ospf.address_families ?? ["ipv4"]).includes("ipv4")) return;

        const block = root.block("router ospf");
        if (device.routing?.router_id) block.set("router-id", device.routing.router_id);

        const passive: string[] = [];
        let networks = 0;
        let neighbors = 0;

        for (const [areaId, area] of Object.entries(ospf.areas)) {
            FortiOsRouting.ospfArea(block.block("area").entry(areaId, true), area, "ipv4");

            for (const [name, settings] of Object.entries(area.interfaces)) {
                const iface = FortiOsNames.of(device, name);
                if (settings?.passive) passive.push(iface);

                const { passive: _passive, ...own } = settings ?? {};
                if (Object.keys(own).length) {
                    const entry = block.block("ospf-interface").entry(iface);
                    entry.set("interface", FortiOsTree.quote(iface));
                    if (own.cost !== undefined) entry.set("cost", own.cost);
                    if (own.priority !== undefined) entry.set("priority", own.priority);
                    const type = FortiOsRouting.networkType(own);
                    if (type) entry.set("network-type", type);
                    if (own.hello_interval !== undefined) entry.set("hello-interval", own.hello_interval);
                    if (own.dead_interval !== undefined) entry.set("dead-interval", own.dead_interval);
                    if (own.authentication) {
                        entry.set("authentication", "md5");
                        entry.block("md5-keys").entry(own.authentication.key_id).set("key-string", Secrets.marker(own.authentication.key));
                    }
                    if (own.bfd) entry.set("bfd", "enable");
                }

                for (const address of settings?.neighbors ?? []) {
                    const neighbor = block.block("neighbor").entry(++neighbors).set("ip", address);
                    if (settings?.network === "point-to-multipoint" && settings.cost !== undefined) neighbor.set("cost", settings.cost);
                }

                for (const prefix of FortiOsRouting.networksOf(device, name, "ipv4")) {
                    const entry = block.block("network").entry(++networks);
                    entry.set("prefix", FortiOsNames.subnet(prefix));
                    if (areaId !== "0.0.0.0") entry.set("area", areaId);
                }
            }
        }

        FortiOsRouting.virtualLinks(block, ospf.areas);
        if (passive.length) block.set("passive-interface", FortiOsTree.quoteAll(passive));
        for (const source of ospf.redistribute ?? []) block.block(`redistribute "${source}"`).set("status", "enable");
    }

    private static networkType(settings: OspfInterface): string | undefined {
        if (settings.network === "point-to-multipoint")
            return settings.neighbors?.length ? "point-to-multipoint-non-broadcast" : "point-to-multipoint";
        return settings.network === "broadcast" ? undefined : settings.network;
    }

    private static virtualLinks(block: FortiOsNode, areas: Ospf["areas"]): void {
        for (const link of areas["0.0.0.0"]?.virtual_links ?? [])
            block.block("area").entry(link.transit_area_id, true).block("virtual-link").entry(link.router_id).set("peer", link.router_id);
    }

    private static ospfArea(entry: FortiOsNode, area: OspfArea, family: Family): void {
        const ranges = (area.ranges ?? []).filter((range) => FortiOsNames.familyOfPrefix(range.prefix) === family);
        ranges.forEach((range, index) => {
            const each = entry.block("range").entry(index + 1);
            each.set(family === "ipv4" ? "prefix" : "prefix6", FortiOsRouting.listPrefix(range.prefix, family));
            each.set("advertise", range.advertise ? "enable" : "disable");
        });

        if (!area.type) return;

        entry.set("type", area.type);
        if (area.no_summaries) entry.set("stub-type", "no-summary");

        const cost = area.stub_default_cost;
        if (cost === undefined) return;
        if (area.type === "stub" || area.no_summaries) {
            entry.set("default-cost", cost);
            return;
        }
        entry.set("nssa-default-information-originate", "always");
        entry.set("nssa-default-information-originate-metric", cost);
    }

    private static ospf6(root: FortiOsNode, device: Device): void {
        const ospf = device.routing?.ospf;
        if (!ospf?.address_families?.includes("ipv6")) return;

        const block = root.block("router ospf6");
        if (device.routing?.router_id) block.set("router-id", device.routing.router_id);

        const passive: string[] = [];

        for (const [areaId, area] of Object.entries(ospf.areas)) {
            FortiOsRouting.ospfArea(block.block("area").entry(areaId, true), area, "ipv6");

            for (const [name, settings] of Object.entries(area.interfaces)) {
                const iface = FortiOsNames.of(device, name);
                if (settings?.passive) passive.push(iface);

                const entry = block.block("ospf6-interface").entry(iface);
                entry.set("interface", FortiOsTree.quote(iface));
                if (areaId !== "0.0.0.0") entry.set("area-id", areaId);
                if (settings?.cost !== undefined) entry.set("cost", settings.cost);
                if (settings?.priority !== undefined) entry.set("priority", settings.priority);
                if (settings?.network === "point-to-point") entry.set("network-type", "point-to-point");
                if (settings?.hello_interval !== undefined) entry.set("hello-interval", settings.hello_interval);
                if (settings?.dead_interval !== undefined) entry.set("dead-interval", settings.dead_interval);
                if (settings?.bfd) entry.set("bfd", "enable");
            }
        }

        FortiOsRouting.virtualLinks(block, ospf.areas);
        if (passive.length) block.set("passive-interface", FortiOsTree.quoteAll(passive));
        for (const source of ospf.redistribute ?? []) block.block(`redistribute "${source}"`).set("status", "enable");
    }

    private static isis(root: FortiOsNode, device: Device): void {
        const isis = device.routing?.isis;
        if (!isis) return;

        const { type, levels } = FortiOsRouting.ISIS_LEVELS[isis.level_capability];
        const block = root.block("router isis");
        block.set("is-type", type);
        block.set("metric-style", "wide");
        const chains = new Map<number, string>();
        for (const level of levels) {
            const key = Derive.isisAuthentication(isis, level)?.key;
            if (!key) continue;

            const chain = `${FortiOsRouting.ISIS_KEY_CHAIN}${level}`;
            chains.set(level, chain);
            const entry = root.block("router key-chain").entry(chain).block("key").entry(1);
            entry.set("key-string", FortiOsTree.quote(Secrets.marker(key)));
            entry.set("accept-lifetime", FortiOsRouting.KEY_LIFETIME);
            entry.set("send-lifetime", FortiOsRouting.KEY_LIFETIME);
        }
        const sign = (node: FortiOsNode) => {
            for (const [level, chain] of chains) {
                node.set(`auth-mode-l${level}`, "md5");
                node.set(`auth-keychain-l${level}`, FortiOsTree.quote(chain));
            }
        };
        sign(block);
        block.block("isis-net").entry(1).set("net", isis.net);

        for (const [name, settings] of Object.entries(isis.interfaces)) {
            const iface = FortiOsNames.of(device, name);
            const entry = block.block("isis-interface").entry(iface);
            sign(entry);
            if (isis.address_families.includes("ipv4")) entry.set("status", "enable");
            if (isis.address_families.includes("ipv6")) entry.set("status6", "enable");
            if (device.interfaces?.loopback?.[name]) entry.set("network-type", "loopback");
            else if (settings?.network === "point-to-point") entry.set("network-type", "point-to-point");
            const metric = settings?.metric;
            if (metric !== undefined) for (const level of levels) entry.set(`wide-metric-l${level}`, metric);
        }

        if (isis.overload_bit) block.set("overload-bit", "enable");

        const leak = isis.level2_to_level1?.import_policy;
        if (!leak) return;
        for (const family of isis.address_families) {
            const suffix = family === "ipv4" ? "" : "6";
            block.set(`redistribute${suffix}-l2`, "enable");
            block.set(`redistribute${suffix}-l2-list`, FortiOsTree.quote(FortiOsRouting.accessList(root, device, leak, family)));
        }
    }

    private static accessList(root: FortiOsNode, device: Device, policy: string, family: Family): string {
        const rules = root.block(FortiOsRouting.ACCESS_LIST[family]).entry(policy).block("rule");
        const key = family === "ipv4" ? "prefix" : "prefix6";
        let number = 0;

        for (const rule of FortiOsRouting.flatten(device, policy)) {
            const only = FortiOsRouting.familyOfRule(device, rule);
            if (only && only !== family) continue;

            const match = rule.if ?? {};
            const set = match.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
            const prefixes = match.prefix ? [match.prefix] : match.prefix_set ? (FortiOsRouting.listed(set) ?? []) : [undefined];
            for (const prefix of prefixes) {
                const entry = rules.entry(++number);
                if (rule.then === "reject") entry.set("action", "deny");
                entry.set(key, prefix ? FortiOsRouting.listPrefix(prefix, family) : "any");
                if (match.prefix) entry.set("exact-match", "enable");
            }
        }

        return policy;
    }

    private static bgp(root: FortiOsNode, device: Device): void {
        const bgp = device.routing?.bgp;
        if (!bgp) return;

        const block = root.block("router bgp");
        if (bgp.asn !== undefined) block.set("as", bgp.asn);
        if (device.routing?.router_id) block.set("router-id", device.routing.router_id);
        if (bgp.cluster_id) block.set("cluster-id", bgp.cluster_id);
        if (bgp.confederation) block.set("confederation-identifier", bgp.confederation.identifier);
        if (bgp.confederation?.member_as.length)
            block.set("confederation-peers", FortiOsTree.quoteAll(bgp.confederation.member_as.map(String)));

        const graceful = Object.values(bgp.neighbors ?? {}).some(
            (neighbor) => neighbor && FortiOsRouting.neighborSettings(device, neighbor).graceful_restart
        );
        if (graceful) block.set("graceful-restart", "enable");

        const maps = new RouteMaps(root, device);

        for (const neighbor of Object.values(bgp.neighbors ?? {})) {
            if (!neighbor) continue;

            const settings = FortiOsRouting.neighborSettings(device, neighbor);
            const families = FortiOsRouting.familiesOfNeighbor(device, neighbor);
            const entry = block.block("neighbor").entry(neighbor.address);

            if (!families.includes("ipv4")) entry.set("activate", "disable");
            if (!families.includes("ipv6")) entry.set("activate6", "disable");
            if (settings.bfd) entry.set("bfd", "enable");
            if (settings.multihop) entry.set("ebgp-enforce-multihop", "enable");
            if (settings.passive) entry.set("passive", "enable");
            if (settings.description) entry.set("description", FortiOsTree.quote(settings.description));
            if (settings.remote_as !== undefined) entry.set("remote-as", settings.remote_as);

            const limit = Derive.prefixLimit(settings);

            for (const family of families) {
                const suffix = family === "ipv4" ? "" : "6";
                if (settings.send_default_route) entry.set(`capability-default-originate${suffix}`, "enable");
                if (settings.graceful_restart) entry.set(`capability-graceful-restart${suffix}`, "enable");
                if (limit) entry.set(`maximum-prefix${suffix}`, limit.limit);
                if (limit?.warn_only) entry.set(`maximum-prefix-warning-only${suffix}`, "enable");
                entry.set(`route-map-in${suffix}`, FortiOsTree.quote(maps.of(settings.import_policy, family)));
                entry.set(`route-map-out${suffix}`, FortiOsTree.quote(maps.of(settings.export_policy, family)));
                if (settings.route_reflector_client) entry.set(`route-reflector-client${suffix}`, "enable");
            }

            if (settings.keepalive !== undefined) entry.set("keep-alive-timer", settings.keepalive);
            if (settings.hold_time !== undefined) entry.set("holdtime-timer", settings.hold_time);

            const source = settings.local_address ? FortiOsNames.holderOf(device, settings.local_address) : undefined;
            if (source) entry.set("update-source", FortiOsTree.quote(FortiOsNames.of(device, source)));

            if (settings.password) entry.set("password", FortiOsTree.quote(Secrets.marker(settings.password)));
        }

        const networks = { ipv4: 0, ipv6: 0 };

        for (const prefix of bgp.originated_prefixes ?? []) {
            const family = FortiOsNames.familyOfPrefix(prefix);
            const entry = block.block(family === "ipv4" ? "network" : "network6").entry(++networks[family]);
            entry.set(family === "ipv4" ? "prefix" : "prefix6", FortiOsRouting.listPrefix(prefix, family));
        }

        const aggregates = { ipv4: 0, ipv6: 0 };

        for (const aggregate of bgp.aggregates ?? []) {
            const family = FortiOsNames.familyOfPrefix(aggregate.prefix);
            const entry = block.block(family === "ipv4" ? "aggregate-address" : "aggregate-address6").entry(++aggregates[family]);
            entry.set(family === "ipv4" ? "prefix" : "prefix6", FortiOsRouting.listPrefix(aggregate.prefix, family));
            if (aggregate.summary_only) entry.set("summary-only", "enable");
        }
    }

    static asPathRegexes(match: RouteMatch): string[] {
        const length = match.as_path_length;
        if (length) return FortiOsRouting.lengthRegexes(length.min ?? 0, length.max);

        const field = FortiOsRouting.AS_FIELDS.find((each) => match[each] !== undefined);
        if (!field) return [];

        const { before, after } = FortiOsRouting.AS_ANCHORS[field];
        const numbers = Derive.asRanges(match[field]!).flatMap(({ min, max }) => Derive.numberPatterns(min, max));
        return numbers.map((number) => `${before}${number}${after}`);
    }

    private static lengthRegexes(min: number, max: number | undefined): string[] {
        if (max === 0) return ["^$"];

        const after = Math.max(min, 1) - 1;
        const ases = max === undefined ? `^[0-9]+( [0-9]+){${after}}` : `^[0-9]+( [0-9]+){${after},${max - 1}}$`;
        return min === 0 ? ["^$", ases] : [ases];
    }

    static familyOfRule(device: Device, rule: RouteRule): Family | undefined {
        const match = rule.if;
        if (match?.family) return match.family;
        if (match?.prefix) return FortiOsNames.familyOfPrefix(match.prefix);

        const set = match?.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
        if (set && "source" in set) return set.source.family;

        const first = FortiOsRouting.listed(set)?.[0];
        if (first) return FortiOsNames.familyOfPrefix(first);

        return undefined;
    }

    static flatten(device: Device, policy: string, seen: string[] = [policy]): RouteRule[] {
        const flat: RouteRule[] = [];

        for (const rule of device.routing?.policies?.[policy] ?? []) {
            if ("call" in rule && rule.call !== undefined) {
                if (!seen.includes(rule.call)) flat.push(...FortiOsRouting.flatten(device, rule.call, [...seen, rule.call]));
                continue;
            }

            if (FortiOsRouting.isRouteRule(rule) && (rule.if || rule.set || rule.then)) flat.push(rule);
        }

        return flat;
    }

    private static called(device: Device, policy: string, seen: string[] = []): string[] {
        if (seen.includes(policy)) return seen;
        seen.push(policy);

        for (const rule of device.routing?.policies?.[policy] ?? [])
            if ("call" in rule && rule.call !== undefined) FortiOsRouting.called(device, rule.call, seen);
        return seen;
    }

    static isRouteRule(rule: PolicyRule): rule is RouteRule {
        return !("call" in rule && rule.call !== undefined) && !("communities" in rule && rule.communities !== undefined);
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const routing = device.routing;

        if (routing?.rpki) found.push(`routing.rpki: ${FortiOsRouting.NO_RPKI}`);
        if (routing?.vrf_imports)
            found.push(
                "routing.vrf_imports: FortiOS 6.2 cannot import routes from one VRF into a different VRF. FortiOS 6.4 adds this. Remove vrf_imports."
            );
        if (routing?.router_id && !routing.ospf && !routing.bgp)
            found.push("routing.router_id without OSPF or BGP: On FortiOS, only OSPF and BGP have a router ID. Remove router_id.");
        found.push(...FortiOsRouting.tableGaps(device));
        if (routing?.bgp && routing.bgp.asn === undefined)
            found.push("routing.bgp without asn: BGP on FortiOS must have an AS number. Write asn.");

        const ospf = routing?.ospf;
        if (ospf?.address_families?.includes("ipv6") && !routing?.router_id)
            found.push(
                "routing.ospf for IPv6 without routing.router_id: OSPFv3 on FortiOS must have a router ID. Write routing.router_id."
            );
        if (ospf?.vrf && ospf.address_families?.includes("ipv6"))
            found.push(
                "routing.ospf.vrf with ipv6 in address_families: FortiOS 6.2 has OSPFv3 only in the default VRF. Remove vrf, or remove ipv6."
            );

        for (const [areaId, area] of Object.entries(ospf?.areas ?? {})) {
            (area.ranges ?? []).forEach((range, index) => {
                if (range.cost !== undefined)
                    found.push(
                        `routing.ospf.areas.${areaId}.ranges[${index}].cost: FortiOS 6.2 has no cost setting for a range, and uses the largest cost in the range. Remove cost.`
                    );
            });

            for (const [name, settings] of Object.entries(area.interfaces)) {
                if (settings?.network === "point-to-multipoint" && settings.neighbors?.length && settings.cost === undefined)
                    found.push(
                        `routing.ospf.areas.${areaId}.interfaces.${name}.neighbors on a point-to-multipoint link without cost: On such a link, FortiOS 6.2 must have a cost for each neighbor. Write cost on ${name}.`
                    );

                const authentication = settings?.authentication;
                const where = `routing.ospf.areas.${areaId}.interfaces.${name}.authentication`;
                if (authentication && authentication.algorithm !== "md5")
                    found.push(`${where}.algorithm ${authentication.algorithm}: FortiOS 6.2 has only md5 for OSPF. Write md5.`);
                if (authentication?.key_id === 0)
                    found.push(`${where}.key_id 0: The first key ID on FortiOS is 1. Write a different key ID.`);

                const ipv4 = FortiOsNames.addressesOf(FortiOsNames.settingsOf(device, name)).some(
                    (address) => Address.family(Address.host(address)) === "ipv4"
                );
                if ((ospf?.address_families ?? ["ipv4"]).includes("ipv4") && !ipv4)
                    found.push(
                        `routing.ospf on ${name}: This interface has no IPv4 address, and OSPF must have one. Write an IPv4 address.`
                    );
            }
        }

        const noVrf = "FortiOS 6.2 has BGP only in the default VRF. FortiOS 6.4 adds BGP in a VRF.";
        for (const [name, group] of Object.entries(routing?.bgp?.neighbor_groups ?? {}))
            if (group?.vrf) found.push(`routing.bgp.neighbor_groups.${name}.vrf: ${noVrf}`);
        if (routing?.isis?.multi_topology)
            found.push("routing.isis.multi_topology: FortiOS has only one IS-IS topology for IPv4 and IPv6. Remove it.");
        for (const { where, authentication } of Derive.isisAuthentications(device))
            if (authentication.algorithm !== "hmac-md5")
                found.push(
                    `${where} with algorithm ${authentication.algorithm}: FortiOS 6.2 has only hmac-md5 for IS-IS. Write algorithm: "hmac-md5", and remove key_id.`
                );
        const leak = routing?.isis?.level2_to_level1?.import_policy;
        for (const name of leak ? FortiOsRouting.called(device, leak) : [])
            (routing?.policies?.[name] ?? []).forEach((rule, index) => {
                if (FortiOsRouting.isRouteRule(rule) && rule.if?.prefix_length)
                    found.push(
                        `routing.policies.${name}[${index}].if.prefix_length, in routing.isis.level2_to_level1: FortiOS uses an access list here, and an access list cannot match a prefix length. Match prefix or prefix_set.`
                    );
            });
        for (const [name, settings] of Object.entries(routing?.isis?.interfaces ?? {})) {
            const where = `routing.isis.interfaces.${name}`;
            if (settings?.passive)
                found.push(
                    `${where}.passive: FortiOS has no passive interface for IS-IS. Only a loopback makes no adjacency. Remove passive.`
                );
            if (settings?.network && device.interfaces?.loopback?.[name])
                found.push(`${where}.network: On FortiOS, the network type of a loopback is always loopback. Remove network.`);
            if (settings?.bfd) found.push(`${where}.bfd: FortiOS 6.2 has no BFD for IS-IS. Remove bfd.`);
        }

        for (const [name, neighbor] of Object.entries(routing?.bgp?.neighbors ?? {})) {
            if (!neighbor) continue;

            const where = `routing.bgp.neighbors.${name}`;
            const settings = FortiOsRouting.neighborSettings(device, neighbor);

            if (neighbor.vrf) found.push(`${where}.vrf: ${noVrf}`);

            if (settings.role) found.push(`${where}.role: FortiOS 6.2 has no BGP roles (RFC 9234). Remove role.`);
            if (settings.ttl_security)
                found.push(
                    `${where}.ttl_security: BGP on FortiOS sets only the TTL of the packets that it sends. It has no setting to drop received packets with a TTL less than 255. Remove ttl_security.`
                );
            if (settings.bfd && settings.multihop)
                found.push(
                    `${where}.bfd: FortiOS 6.2 uses single-hop BFD on a multihop session, and a peer with multihop BFD does not reply to it. Remove bfd.`
                );
            if (Derive.prefixLimit(settings)?.restart_after !== undefined)
                found.push(
                    `${where}.max_prefixes.restart_after: FortiOS 6.2 keeps the session closed until you clear it manually. Remove restart_after.`
                );
            if (settings.local_address && !FortiOsNames.holderOf(device, settings.local_address)) {
                found.push(
                    `${where}.local_address: No interface has the address ${settings.local_address}. Write the address of an interface.`
                );
            }

            if (Address.family(neighbor.address) === "ipv6" && FortiOsRouting.familiesOfNeighbor(device, neighbor).includes("ipv4")) {
                found.push(
                    `${where}.address_families ipv4 on an IPv6 session: Circuit does not build this on FortiOS at this time. Add a neighbor with an IPv4 address.`
                );
            }
        }

        for (const [name, rules] of Object.entries(routing?.policies ?? {})) {
            (rules ?? []).forEach((rule, index) =>
                found.push(...FortiOsRouting.ruleGaps(device, `routing.policies.${name}[${index}]`, rule))
            );
        }

        return found;
    }

    private static tableGaps(device: Device): string[] {
        const routing = device.routing;
        const noTables = "FortiOS 6.2 has no routing tables other than its VRFs. Use a VRF.";
        const found: string[] = [];

        if (routing?.tables) found.push(`routing.tables: ${noTables}`);
        if (routing?.policy_routing)
            found.push(
                "routing.policy_routing: A policy route on FortiOS 6.2 sends traffic to a next hop, and not to a routing table. Remove policy_routing."
            );
        for (const route of routing?.static_routes ?? [])
            if (Utils.otherTable(route.routing_table)) found.push(`routing.static_routes ${route.prefix} routing_table: ${noTables}`);
        for (const [name, group] of Object.entries(routing?.bgp?.neighbor_groups ?? {}))
            if (Utils.otherTable(group?.routing_table)) found.push(`routing.bgp.neighbor_groups.${name}.routing_table: ${noTables}`);
        for (const [name, neighbor] of Object.entries(routing?.bgp?.neighbors ?? {}))
            if (Utils.otherTable(neighbor?.routing_table)) found.push(`routing.bgp.neighbors.${name}.routing_table: ${noTables}`);

        return found;
    }

    private static ruleGaps(device: Device, where: string, rule: PolicyRule): string[] {
        if (!FortiOsRouting.isRouteRule(rule)) {
            return "communities" in rule && rule.communities !== undefined
                ? [`${where}.communities: Circuit must change this rule into route rules before the FortiOS adapter reads it.`]
                : [];
        }

        const found: string[] = [];
        const match = rule.if ?? {};
        const set = rule.set ?? {};

        if ((rule.if || rule.set) && !rule.then)
            found.push(`${where}: This rule has no then, but FortiOS stops at the first rule that matches. Write then.`);

        if (match.rpki !== undefined) found.push(`${where}.if.rpki: ${FortiOsRouting.NO_RPKI}`);
        if (match.large_community !== undefined)
            found.push(`${where}.if.large_community: FortiOS 6.2 has no large communities. Remove it.`);

        const asPath = FortiOsRouting.AS_PATH_FIELDS.filter((field) => match[field] !== undefined);
        if (asPath.length > 1)
            found.push(
                `${where}.if.${asPath[1]} with ${asPath[0]}: A route map rule can match only one AS path list. Write a rule for each.`
            );

        for (const field of [
            "large_communities",
            "add_large_communities",
            "remove_large_communities",
            "preferred_source",
            "blackhole",
        ] as const) {
            if (set[field] !== undefined)
                found.push(`${where}.set.${field}: Circuit does not write this in a route map of FortiOS. Remove it.`);
        }

        if (match.prefix && match.prefix_length)
            found.push(
                `${where}.if.prefix with prefix_length: Circuit writes only one of the two in a route map rule of FortiOS. Remove one.`
            );
        if (match.prefix && match.prefix_set)
            found.push(
                `${where}.if.prefix with prefix_set: Circuit writes only one of the two in a route map rule of FortiOS. Remove one.`
            );

        const prefixSet = match.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
        if (prefixSet && "source" in prefixSet && match.prefix_length) {
            found.push(
                `${where}.if.prefix_length with a prefix set from a registry: Circuit does not build this on FortiOS at this time. Remove prefix_length.`
            );
        }

        return found;
    }
}
