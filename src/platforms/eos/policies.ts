import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { AsNumbers, Device, Family, PolicyRule, Prefix, PrefixSet, RouteMatch, RouteRule, RouteSet } from "../../model";
import { EosNames } from "./names";

type Step = { rule: RouteRule; policy: string; index: number };

type Held = { prefixes: Record<Family, Prefix[]>; unfetched?: Family };

type AddressMatch = { kind: "any" } | { kind: "never" } | { kind: "lists"; lists: { family: Family; entries: string[]; set?: string }[] };

type Statement = { sequence: number; action: "permit" | "deny"; lines: string[]; continues: boolean };

type CommunityKind = "standard" | "large";

export class EosPolicies {
    static readonly RENDERED: readonly string[] = [
        ...["description", "then", "call"].map((key) => `routing.policies.*[].${key}`),
        ...[
            "family",
            "prefix",
            "prefix_set",
            "prefix_length",
            "as_path_length",
            "as_path_contains",
            "first_as",
            "origin_as",
            "standard_community",
            "large_community",
        ].map((key) => `routing.policies.*[].if.${key}`),
        ...[
            "local_pref",
            "med",
            "prepend",
            "standard_communities",
            "add_standard_communities",
            "remove_standard_communities",
            "large_communities",
            "add_large_communities",
            "remove_large_communities",
            "next_hop",
        ].map((key) => `routing.policies.*[].set.${key}`),
        "routing.prefix_sets.*.prefixes",
        "routing.prefix_sets.*.source",
    ];

    private static readonly STEP = 10;

    private static readonly PREFIX_LIST_SEQUENCE_MAX = 65535;

    private static readonly AS_PATH_LENGTH_MAX = 4000;

    private static readonly SET_MINIMUM = 1;

    private static readonly WHOLE_SPACE: Readonly<Record<Family, string>> = { ipv4: "0.0.0.0/0", ipv6: "::/0" };

    private static readonly ANY_ORIGIN = "any";

    private static readonly COMMUNITY_NUMBER = "[0-9]+";

    private static readonly ADDRESS_KEYWORD: Readonly<Record<Family, string>> = { ipv4: "ip", ipv6: "ipv6" };

    private static readonly AS_FIELDS = ["as_path_contains", "first_as", "origin_as"] as const;

    private static readonly AS_ANCHORS = {
        as_path_contains: { before: "_", after: "_" },
        first_as: { before: "^", after: "_" },
        origin_as: { before: "_", after: "$" },
    } as const;

    private static readonly PREPENDED_MATCHES = ["as_path_length", "as_path_contains", "first_as"] as const;

    private static readonly COMMUNITY_KINDS = {
        standard: {
            set: "set community",
            setList: "set community community-list",
            list: "ip community-list",
            keys: {
                replace: "standard_communities",
                add: "add_standard_communities",
                remove: "remove_standard_communities",
                match: "standard_community",
            },
            match: "match community",
            name: "community",
        },
        large: {
            set: "set large-community",
            setList: "set large-community large-community-list",
            list: "ip large-community-list",
            keys: {
                replace: "large_communities",
                add: "add_large_communities",
                remove: "remove_large_communities",
                match: "large_community",
            },
            match: "match large-community",
            name: "large-community",
        },
    } as const;

    private readonly prefixLists = new Map<string, string[]>();

    private readonly listLines = new Set<string>();

    private constructor(private readonly device: Device) {}

    static lines(device: Device): string[] {
        const writer = new EosPolicies(device);
        writer.prefixSets();
        const routeMaps = Object.keys(device.routing?.policies ?? {}).flatMap((policy) => writer.routeMap(policy));

        return [
            ...[...writer.prefixLists].flatMap(([header, entries]) => [header, ...EosPolicies.indent(entries)]),
            ...writer.listLines,
            ...routeMaps,
        ];
    }

    static refused(device: Device): string[] {
        const found = new Set<string>();

        for (const [name, set] of Object.entries(device.routing?.prefix_sets ?? {})) {
            const where = `routing.prefix_sets.${name}`;
            if (!EosPolicies.oneWord(name)) found.add(`${where}: The name of a prefix list is one word without "?". Rename the set.`);
            if (!set) continue;

            const held = EosPolicies.held(set);
            for (const family of ["ipv4", "ipv6"] as const)
                if (held.prefixes[family].length > EosPolicies.PREFIX_LIST_SEQUENCE_MAX)
                    found.add(
                        `${where}.prefixes: EOS numbers the ${family} entries of a prefix list to a maximum of ${EosPolicies.PREFIX_LIST_SEQUENCE_MAX}. Divide the set into two sets.`
                    );
        }

        for (const [name, rules] of Object.entries(device.routing?.policies ?? {})) {
            if (!EosPolicies.oneWord(name))
                found.add(`routing.policies.${name}: The name of a route map is one word without "?". Rename the policy.`);

            (rules ?? []).forEach((rule, index) => {
                if (EosPolicies.isRouteRule(rule)) EosPolicies.refuseRule(device, `routing.policies.${name}[${index}]`, rule, found);
            });

            EosPolicies.refuseLateReads(EosPolicies.flatten(device, name), found);
        }

        return [...found];
    }

    private static oneWord(name: string): boolean {
        return !/[\s?]/.test(name);
    }

    private static isRouteRule(rule: PolicyRule): rule is RouteRule {
        return !("call" in rule && rule.call !== undefined) && !("communities" in rule && rule.communities !== undefined);
    }

    private static refuseRule(device: Device, where: string, rule: RouteRule, found: Set<string>): void {
        const match = rule.if ?? {};
        const set = rule.set ?? {};

        if (rule.description !== undefined && /[?\n]/.test(rule.description))
            found.add(`${where}.description: EOS accepts no "?" or line break in a description. Write it on one line without them.`);

        const minimum = EosPolicies.SET_MINIMUM;
        if (set.local_pref !== undefined && set.local_pref < minimum)
            found.add(`${where}.set.local_pref: EOS accepts a local preference from ${minimum}. Write ${minimum} or more.`);
        if (set.med !== undefined && set.med < minimum)
            found.add(`${where}.set.med: EOS accepts a metric from ${minimum}. Write ${minimum} or more.`);
        if (set.prepend !== undefined && device.routing?.bgp?.asn === undefined)
            found.add(`${where}.set.prepend: EOS prepends the local AS by its number. Write routing.bgp.asn.`);

        const fields = EosPolicies.AS_FIELDS.filter((field) => match[field] !== undefined);
        if (fields.length > 1)
            found.add(
                `${where}.if.${fields[1]} with ${fields[0]}: A route map statement matches one AS path list. Put each key in a different rule, with then at the end of each rule.`
            );
        for (const field of fields)
            if (Derive.asRanges(match[field]!).length === 0)
                found.add(`${where}.if.${field}: The list has no AS. Write a minimum of one, or remove the key.`);

        const length = match.as_path_length;
        for (const bound of ["min", "max"] as const)
            if ((length?.[bound] ?? 0) > EosPolicies.AS_PATH_LENGTH_MAX)
                found.add(
                    `${where}.if.as_path_length.${bound} ${length![bound]}: EOS matches an AS path length to a maximum of ${EosPolicies.AS_PATH_LENGTH_MAX}. Write ${EosPolicies.AS_PATH_LENGTH_MAX} or less.`
                );

        for (const kind of Object.values(EosPolicies.COMMUNITY_KINDS)) {
            const wanted = match[kind.keys.match];
            if (wanted !== undefined && [wanted].flat().length === 0)
                found.add(`${where}.if.${kind.keys.match}: The list has no community. Write a minimum of one, or remove the key.`);

            if (set[kind.keys.add]?.length && set[kind.keys.remove]?.length && set[kind.keys.replace] === undefined)
                found.add(
                    `${where}.set.${kind.keys.remove} with ${kind.keys.add}: A route map statement makes one change to the communities of a type. Put each key in a different rule, without then. The rule that removes comes first.`
                );
        }

        if (EosPolicies.address(device, match).kind === "never")
            found.add(
                `${where}.if: No route can match all these prefix conditions. For example, the set has no prefix of the family, or the prefix is not in the set. Fix the conditions, or remove the rule.`
            );
    }

    private static refuseLateReads(steps: readonly Step[], found: Set<string>): void {
        steps.forEach(({ rule, policy, index }, position) => {
            if (rule.then !== undefined || !rule.set) return;
            const later = steps.slice(position + 1).map((step) => step.rule.if ?? {});
            const where = `routing.policies.${policy}[${index}].set`;
            const advice = "Move this rule below the rules that match on it.";

            for (const kind of Object.values(EosPolicies.COMMUNITY_KINDS)) {
                const changed = [kind.keys.replace, kind.keys.add, kind.keys.remove].find((key) => rule.set?.[key] !== undefined);
                if (changed && later.some((match) => match[kind.keys.match] !== undefined))
                    found.add(
                        `${where}.${changed}: A rule below this rule matches ${kind.keys.match}, but EOS matches the route as it was before this change. ${advice}`
                    );
            }

            if (
                rule.set.prepend !== undefined &&
                later.some((match) => EosPolicies.PREPENDED_MATCHES.some((key) => match[key] !== undefined))
            )
                found.add(
                    `${where}.prepend: A rule below this rule matches the AS path, but EOS matches the route as it was before this change. ${advice}`
                );
        });
    }

    private static flatten(device: Device, policy: string, seen: readonly string[] = [policy]): Step[] {
        const steps: Step[] = [];

        (device.routing?.policies?.[policy] ?? []).forEach((rule, index) => {
            if ("call" in rule && rule.call !== undefined) {
                if (!seen.includes(rule.call)) steps.push(...EosPolicies.flatten(device, rule.call, [...seen, rule.call]));
            } else if (EosPolicies.isRouteRule(rule)) steps.push({ rule, policy, index });
        });

        return steps;
    }

    private static held(set: PrefixSet): Held {
        const held: Held = { prefixes: { ipv4: [], ipv6: [] } };
        if ("source" in set) return { ...held, unfetched: set.source.family };

        for (const prefix of new Set(Object.values(set.prefixes).map((each) => Address.prefixOf(each))))
            held.prefixes[Address.family(Address.host(prefix))].push(prefix);

        return held;
    }

    private static entry(network: string, length: number, from: number, to: number, bits: number): string {
        if (from === length && to === length) return network;
        if (from === length) return `${network} le ${to}`;
        if (from === to) return `${network} eq ${from}`;
        return to === bits ? `${network} ge ${from}` : `${network} ge ${from} le ${to}`;
    }

    private static address(device: Device, match: RouteMatch): AddressMatch {
        const length = match.prefix_length;
        const widest = Address.bits("ipv6");
        const open = match.family === undefined && match.prefix === undefined && match.prefix_set === undefined;
        if (open && (length === undefined || ((length.min ?? 0) <= 0 && (length.max ?? widest) >= widest))) return { kind: "any" };

        const set = match.prefix_set === undefined ? undefined : device.routing?.prefix_sets?.[match.prefix_set];
        const held = set && EosPolicies.held(set);
        const own = match.prefix === undefined ? undefined : Address.prefixOf(match.prefix);
        const families: Family[] = match.family ? [match.family] : own ? [Address.family(Address.host(own))] : ["ipv4", "ipv6"];

        const lists: { family: Family; entries: string[]; set?: string }[] = [];
        for (const family of families) {
            const bits = Address.bits(family);
            const shortest = Math.max(length?.min ?? 0, 0);
            const longest = Math.min(length?.max ?? bits, bits);

            let ranges: { network: string; length: number; from: number; to: number }[];
            if (own) {
                const inside =
                    !held || held.unfetched !== undefined || held.prefixes[family].some((prefix) => Address.contains(prefix, own));
                const size = Address.split(own).len;
                ranges =
                    Address.family(Address.host(own)) === family && inside ? [{ network: own, length: size, from: size, to: size }] : [];
            } else if (held) {
                ranges = held.prefixes[family].map((network) => {
                    const size = Address.split(network).len;
                    return { network, length: size, from: size, to: bits };
                });
            } else {
                ranges = [{ network: EosPolicies.WHOLE_SPACE[family], length: 0, from: 0, to: bits }];
            }

            const entries = ranges
                .map((range) => ({ ...range, from: Math.max(range.from, shortest), to: Math.min(range.to, longest) }))
                .filter((range) => range.from <= range.to)
                .map((range) => EosPolicies.entry(range.network, range.length, range.from, range.to, bits));

            const waiting = held?.unfetched === family;
            if (!entries.length && !waiting) continue;

            const alone = held !== undefined && own === undefined && length === undefined;
            lists.push({ family, entries, ...(alone ? { set: match.prefix_set } : {}) });
        }

        return lists.length ? { kind: "lists", lists } : { kind: "never" };
    }

    private static lengthCondition(range: RouteMatch["as_path_length"]): string | undefined {
        const min = range?.min ?? 0;
        if (min <= 0 && range?.max === undefined) return undefined;

        const max = range?.max ?? EosPolicies.AS_PATH_LENGTH_MAX;
        if (min === max) return `= ${min}`;
        return min > 0 ? `>= ${min} and <= ${max}` : `<= ${max}`;
    }

    private static communityPattern(community: string): string {
        const parts = community.split(":").map((part) => (part === "*" ? EosPolicies.COMMUNITY_NUMBER : part));
        return `_${parts.join(":")}_`;
    }

    private static isWildcard(community: string): boolean {
        return community.includes("*");
    }

    private static indent(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    private prefixSets(): void {
        for (const [name, set] of Object.entries(this.device.routing?.prefix_sets ?? {})) {
            if (!set) continue;
            const held = EosPolicies.held(set);

            for (const family of ["ipv4", "ipv6"] as const) {
                const bits = Address.bits(family);
                const entries = held.prefixes[family].map((network) => {
                    const length = Address.split(network).len;
                    return EosPolicies.entry(network, length, length, bits, bits);
                });
                this.prefixList(family, name, entries);
            }
        }
    }

    private prefixList(family: Family, name: string, entries: readonly string[]): void {
        if (!entries.length) return;

        const step = entries.length * EosPolicies.STEP <= EosPolicies.PREFIX_LIST_SEQUENCE_MAX ? EosPolicies.STEP : 1;
        const command = family === "ipv4" ? "ip prefix-list" : "ipv6 prefix-list";
        this.prefixLists.set(
            `${command} ${name}`,
            entries.map((entry, index) => `seq ${(index + 1) * step} permit ${entry}`)
        );
    }

    private routeMap(policy: string): string[] {
        const steps = EosPolicies.flatten(this.device, policy);
        const built = steps.flatMap((step, index) => this.statements(policy, (index + 1) * EosPolicies.STEP, step.rule));

        if (!built.length) return [`route-map ${policy} deny ${EosPolicies.STEP}`];

        const last = (steps.length + 1) * EosPolicies.STEP;
        const statements: Statement[] = built.map((statement, index) => ({
            ...statement,
            lines: statement.continues ? [...statement.lines, `continue ${built[index + 1]?.sequence ?? last}`] : statement.lines,
        }));
        if (built.some((statement) => statement.continues))
            statements.push({ sequence: last, action: "deny", lines: [], continues: false });

        return statements.flatMap(({ sequence, action, lines }) => [
            `route-map ${policy} ${action} ${sequence}`,
            ...EosPolicies.indent(lines),
        ]);
    }

    private statements(policy: string, base: number, rule: RouteRule): Statement[] {
        const match = rule.if ?? {};
        const address = EosPolicies.address(this.device, match);
        if (address.kind === "never") return [];

        const description = rule.description === undefined ? [] : [`description ${rule.description}`];
        const conditions = this.conditions(`${policy}-${base}`, match);
        const reject = rule.then === "reject";

        const scopes = address.kind === "any" ? [undefined] : address.lists;
        return scopes.map((scope, offset) => {
            const list = scope?.set ?? `${policy}-${base}-prefix`;
            if (scope && !scope.set) this.prefixList(scope.family, list, scope.entries);

            return {
                sequence: base + offset,
                action: reject ? "deny" : "permit",
                lines: [
                    ...description,
                    ...(scope ? [`match ${EosPolicies.ADDRESS_KEYWORD[scope.family]} address prefix-list ${list}`] : []),
                    ...conditions,
                    ...(reject ? [] : this.sets(`${policy}-${base}`, rule.set ?? {}, scope?.family)),
                ],
                continues: rule.then === undefined,
            };
        });
    }

    private conditions(name: string, match: RouteMatch): string[] {
        const lines: string[] = [];

        const field = EosPolicies.AS_FIELDS.find((each) => match[each] !== undefined);
        if (field) lines.push(`match as-path ${this.asPathList(`${name}-as-path`, field, match[field]!)}`);

        const length = EosPolicies.lengthCondition(match.as_path_length);
        if (length) lines.push(`match as-path length ${length}`);

        for (const kind of ["standard", "large"] as const) {
            const settings = EosPolicies.COMMUNITY_KINDS[kind];
            const wanted = match[settings.keys.match];
            if (wanted !== undefined)
                lines.push(`${settings.match} ${this.communityList(`${name}-${settings.name}`, kind, [wanted].flat())}`);
        }

        return lines;
    }

    private communityList(name: string, kind: CommunityKind, values: readonly string[]): string {
        const command = EosPolicies.COMMUNITY_KINDS[kind].list;
        const plain = !values.some(EosPolicies.isWildcard);

        for (const value of values)
            this.listLines.add(
                plain ? `${command} ${name} permit ${value}` : `${command} regexp ${name} permit ${EosPolicies.communityPattern(value)}`
            );

        return name;
    }

    private asPathList(name: string, field: (typeof EosPolicies.AS_FIELDS)[number], numbers: AsNumbers): string {
        const { before, after } = EosPolicies.AS_ANCHORS[field];
        const patterns = Derive.asRanges(numbers).flatMap(({ min, max }) => Derive.numberPatterns(min, max));
        for (const pattern of patterns)
            this.listLines.add(`ip as-path access-list ${name} permit ${before}${pattern}${after} ${EosPolicies.ANY_ORIGIN}`);

        return name;
    }

    private sets(name: string, set: RouteSet, family: Family | undefined): string[] {
        const lines: string[] = [];

        if (set.local_pref !== undefined) lines.push(`set local-preference ${set.local_pref}`);
        if (set.med !== undefined) lines.push(`set metric ${set.med}`);

        const asn = this.device.routing?.bgp?.asn;
        if (set.prepend !== undefined && asn !== undefined)
            lines.push(`set as-path prepend ${Array<number>(set.prepend).fill(asn).join(" ")}`);

        for (const kind of ["standard", "large"] as const) lines.push(...this.communitySets(name, kind, set));

        if (set.next_hop && (!family || Address.family(set.next_hop) === family))
            lines.push(`set ${EosPolicies.ADDRESS_KEYWORD[Address.family(set.next_hop)]} next-hop ${Address.canonical(set.next_hop)}`);

        return lines;
    }

    private communitySets(name: string, kind: CommunityKind, set: RouteSet): string[] {
        const { keys, set: command, setList, list, name: label } = EosPolicies.COMMUNITY_KINDS[kind];
        const replace = set[keys.replace];
        const add = set[keys.add] ?? [];
        const remove = set[keys.remove] ?? [];
        const unique = (values: readonly string[]) => [...new Set(values)].join(" ");

        if (replace) {
            const all = [...replace, ...add];
            return [all.length ? `${command} ${unique(all)}` : `${command} none`];
        }
        if (add.length) return [`${command} ${unique(add)} additive`];
        if (!remove.length) return [];

        if (!remove.some(EosPolicies.isWildcard)) return [`${command} ${unique(remove)} delete`];

        const removed = `${name}-remove-${label}`;
        for (const value of remove) this.listLines.add(`${list} regexp ${removed} permit ${EosPolicies.communityPattern(value)}`);
        return [`${setList} ${removed} delete`];
    }
}
