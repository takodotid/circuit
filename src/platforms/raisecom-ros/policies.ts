import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { AsNumbers, Device, PolicyRule, Prefix, PrefixSet, RouteMatch, RouteRule, RouteSet } from "../../model";

type Entry = { sequence: number; rule: RouteRule };

export class RaisecomRosPolicies {
    static readonly REJECT_ALL = "circuit-reject-all";

    static readonly UNFETCHED = "!Fetched by circuit diff and apply: ip prefix-list ";

    static readonly AS_FIELDS = ["as_path_contains", "first_as", "origin_as"] as const;

    static readonly AS_PATH_LISTS = { min: 1, max: 500 };

    static readonly NAME_MAX = 20;
    static readonly COMMUNITY_LIST_MAX = 32;
    static readonly DESCRIPTION_MAX = 80;

    private static readonly STEP = 10;

    private static readonly IPV4_BITS = 32;

    private static readonly IPV4_HALVES = ["0.0.0.0/1", "128.0.0.0/1"] as const;

    private static readonly AS_ANCHORS = {
        as_path_contains: { before: "_", after: "_" },
        first_as: { before: "^", after: "_" },
        origin_as: { before: "_", after: "$" },
    } as const;

    private readonly lists = new Map<string, string[]>();

    private readonly asPaths = new Map<string, number>();

    private constructor(private readonly device: Device) {}

    static lines(device: Device, policies: readonly string[]): string[] {
        const writer = new RaisecomRosPolicies(device);
        const routeMaps = policies.flatMap((policy) => writer.routeMap(policy));
        const sets = Object.entries(device.routing?.prefix_sets ?? {}).flatMap(([name, set]) =>
            set ? RaisecomRosPolicies.setLines(name, set) : []
        );

        return [...sets, ...[...writer.lists.values()].flat(), ...routeMaps];
    }

    static asPathLists(device: Device, policies: readonly string[]): number {
        const writer = new RaisecomRosPolicies(device);
        for (const policy of policies) writer.routeMap(policy);
        return writer.asPaths.size;
    }

    static isRouteRule(rule: PolicyRule): rule is RouteRule {
        return !("call" in rule && rule.call !== undefined) && !("communities" in rule && rule.communities !== undefined);
    }

    static entries(device: Device, policy: string): Entry[] {
        return RaisecomRosPolicies.flatten(device, policy, [policy]).map((rule, index) => ({
            sequence: (index + 1) * RaisecomRosPolicies.STEP,
            rule,
        }));
    }

    static prefixesOf(set: PrefixSet): Prefix[] {
        if (!("prefixes" in set)) return [];
        return Array.isArray(set.prefixes) ? [...(set.prefixes as readonly Prefix[])] : Object.values(set.prefixes);
    }

    static holdsIpv4(set: PrefixSet): boolean {
        if ("source" in set) return set.source.family === "ipv4";
        return RaisecomRosPolicies.prefixesOf(set).some((prefix) => Address.family(Address.host(prefix)) === "ipv4");
    }

    static prefixConditions(match: RouteMatch): ("prefix" | "prefix_set" | "prefix_length")[] {
        return (["prefix", "prefix_set", "prefix_length"] as const).filter((key) => match[key] !== undefined);
    }

    static entry(prefix: Prefix, from: number, to: number): string {
        const { addr, len } = Address.split(prefix);
        const bits = RaisecomRosPolicies.IPV4_BITS;
        if (len === 0 && from === 0) return to === bits ? "any" : "default";
        if (from === len && to === len) return `${addr}/${len}`;
        if (from === len) return `${addr}/${len} le ${to}`;
        return `${addr}/${len} ge ${from}${to === bits ? "" : ` le ${to}`}`;
    }

    private static setLines(name: string, set: PrefixSet): string[] {
        if ("source" in set) return set.source.family === "ipv4" ? [`${RaisecomRosPolicies.UNFETCHED}${name}`] : [];

        const ipv4 = RaisecomRosPolicies.prefixesOf(set).filter((prefix) => Address.family(Address.host(prefix)) === "ipv4");
        return ipv4.map((prefix, index) => {
            const { len } = Address.split(prefix);
            const sequence = (index + 1) * RaisecomRosPolicies.STEP;
            return `ip prefix-list ${name} seq ${sequence} permit ${RaisecomRosPolicies.entry(prefix, len, RaisecomRosPolicies.IPV4_BITS)}`;
        });
    }

    private static flatten(device: Device, policy: string, seen: string[]): RouteRule[] {
        const flat: RouteRule[] = [];

        for (const rule of device.routing?.policies?.[policy] ?? []) {
            if ("call" in rule && rule.call !== undefined) {
                if (!seen.includes(rule.call)) flat.push(...RaisecomRosPolicies.flatten(device, rule.call, [...seen, rule.call]));
                continue;
            }

            if (RaisecomRosPolicies.isRouteRule(rule) && (rule.if || rule.set || rule.then)) flat.push(rule);
        }

        return flat;
    }

    private routeMap(policy: string): string[] {
        const entries = RaisecomRosPolicies.entries(this.device, policy);
        if (!entries.length) return [`route-map ${policy} deny ${RaisecomRosPolicies.STEP}`, "!"];

        return [
            ...entries.flatMap(({ sequence, rule }) => [
                `route-map ${policy} ${rule.then === "reject" ? "deny" : "permit"} ${sequence}`,
                ...this.lines(policy, sequence, rule).map((line) => ` ${line}`),
            ]),
            "!",
        ];
    }

    private lines(policy: string, sequence: number, rule: RouteRule): string[] {
        const match = rule.if ?? {};
        const lines = rule.description ? [`description ${rule.description}`] : [];

        const list = this.prefixList(match);
        if (list) lines.push(`match ip address prefix-list ${list}`);

        const communities = [match.standard_community ?? []].flat().map((value) => this.communityList(value));
        if (communities.length) lines.push(`match community ${communities.join(" ")}`);

        const field = RaisecomRosPolicies.AS_FIELDS.find((each) => match[each] !== undefined);
        if (field) lines.push(`match as-path ${this.asPathList(field, match[field]!)}`);

        if (rule.then !== "reject") lines.push(...this.sets(policy, sequence, rule.set ?? {}));
        return lines;
    }

    private sets(policy: string, sequence: number, set: RouteSet): string[] {
        const lines: string[] = [];

        if (set.local_pref !== undefined) lines.push(`set local-preference ${set.local_pref}`);
        if (set.med !== undefined) lines.push(`set metric ${set.med}`);
        if (set.next_hop) lines.push(`set ip next-hop ${set.next_hop}`);

        const asn = this.device.routing?.bgp?.asn;
        if (set.prepend !== undefined && asn !== undefined)
            lines.push(`set as-path prepend ${Array<number>(set.prepend).fill(asn).join(" ")}`);

        const removed = set.standard_communities ? [] : (set.remove_standard_communities ?? []);
        if (removed.length) lines.push(`set comm-list ${this.removalList(policy, sequence, removed)} delete`);

        const unique = (values: readonly string[]) => [...new Set(values)].join(" ");
        if (set.standard_communities) {
            const all = [...set.standard_communities, ...(set.add_standard_communities ?? [])];
            lines.push(all.length ? `set community ${unique(all)}` : "set community none");
        } else if (set.add_standard_communities?.length) {
            lines.push(`set community ${unique(set.add_standard_communities)} additive`);
        }

        return lines;
    }

    private prefixList(match: RouteMatch): string | undefined {
        if (match.prefix_set) return match.prefix_set;

        if (match.prefix) {
            const name = `p-${Address.canonical(match.prefix).replace("/", "-")}`;
            const { len } = Address.split(match.prefix);
            this.lists.set(name, [
                `ip prefix-list ${name} seq ${RaisecomRosPolicies.STEP} permit ${RaisecomRosPolicies.entry(match.prefix, len, len)}`,
            ]);
            return name;
        }

        if (!match.prefix_length) return undefined;
        const bits = RaisecomRosPolicies.IPV4_BITS;
        const min = match.prefix_length.min ?? 0;
        const max = Math.min(match.prefix_length.max ?? bits, bits);
        if (min === 0 && max === bits) return undefined;

        const name = `len-${min}-${max}`;
        const entries = min === 0 ? ["default"] : [];
        const from = Math.max(min, 1);
        for (const half of RaisecomRosPolicies.IPV4_HALVES) if (from <= max) entries.push(RaisecomRosPolicies.entry(half, from, max));

        this.lists.set(
            name,
            entries.map((entry, index) => `ip prefix-list ${name} seq ${(index + 1) * RaisecomRosPolicies.STEP} permit ${entry}`)
        );
        return name;
    }

    private communityList(value: string): string {
        const name = `circuit-${value.replace(":", "-")}`;
        this.lists.set(name, [`ip community-list standard ${name} permit ${value}`]);
        return name;
    }

    private removalList(policy: string, sequence: number, values: readonly string[]): string {
        const name = `del-${policy}-${sequence}`;
        this.lists.set(
            name,
            values.map((value) => `ip community-list standard ${name} permit ${value}`)
        );
        return name;
    }

    private asPathList(field: (typeof RaisecomRosPolicies.AS_FIELDS)[number], numbers: AsNumbers): number {
        const { before, after } = RaisecomRosPolicies.AS_ANCHORS[field];
        const patterns = Derive.asRanges(numbers)
            .flatMap(({ min, max }) => Derive.numberPatterns(min, max))
            .map((pattern) => `${before}${pattern}${after}`);
        const key = patterns.join(" ");

        let number = this.asPaths.get(key);
        if (number === undefined) {
            number = RaisecomRosPolicies.AS_PATH_LISTS.min + this.asPaths.size;
            this.asPaths.set(key, number);
            this.lists.set(
                `as-path ${number}`,
                patterns.map((pattern) => `ip as-path access-list ${number} permit ${pattern}`)
            );
        }

        return number;
    }
}
