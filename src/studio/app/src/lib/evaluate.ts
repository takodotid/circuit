import type {
    AsNumbers,
    Device,
    Family,
    FilterMatch,
    FilterRule,
    PolicyRule,
    Ports,
    Protocol,
    RouteRule,
    RouteSet,
} from "../../../../model";
import type { StudioData } from "../../../types";
import { Net } from "./net";

export type Answer = "yes" | "no" | "unknown";

export type Check = { answer: Answer; why: string[] };

export type ConnectionState = NonNullable<FilterMatch["connection_state"]>[number];
export type TcpFlag = NonNullable<NonNullable<FilterMatch["tcp_flags"]>["set"]>[number];

export type Packet = {
    family?: Family;
    protocol?: Protocol;
    src?: string;
    dst?: string;
    srcPort?: number;
    dstPort?: number;
    inInterface?: string;
    outInterface?: string;
    state?: ConnectionState;
    nat?: "none" | "srcnat" | "dstnat" | "both";
    flags?: TcpFlag[];
};

export type FirewallStep = { rule: number; written: FilterRule; check: Check };

export type FirewallResult = {
    steps: FirewallStep[];
    verdict?: "accept" | "drop" | "reject";
    by: string;
    needs: string[];
};

export type Route = {
    prefix: string;
    asPath?: number[];
    rpki?: "valid" | "invalid" | "not-found";
    communities: string[];
    largeCommunities: string[];
    inRegistrySets: string[];
};

export type Attributes = {
    localPref?: number;
    med?: number;
    prepend: number;
    communities: string[];
    largeCommunities: string[];
    nextHop?: string;
    preferredSource?: string;
    blackhole?: true;
};

export type PolicyStep = {
    policy: string;
    rule: number;
    depth: number;
    written: PolicyRule;
    check?: Check;
    changed: string[];
    decision?: "accept" | "reject";
    note?: string;
};

export type PolicyResult = {
    steps: PolicyStep[];
    decision?: "accept" | "reject";
    by: string;
    needs: string[];
    attributes: Attributes;
};

/** Gives the result of the rules in the project, which can be different from the behavior of a device. */
export class Evaluate {
    static readonly BLACKHOLE = "blackhole: the device drops the traffic to this route";

    static textOf(check: Check | undefined): string {
        if (!check) return "";
        if (check.answer === "yes") return "Yes.";
        return check.answer === "no" ? `No. ${check.why.join(" ")}` : `This data is missing: ${check.why.join(", ")}.`;
    }

    private static all(checks: Check[]): Check {
        const no = checks.filter((check) => check.answer === "no");
        if (no.length) return { answer: "no", why: no.flatMap((check) => check.why) };

        const unknown = checks.filter((check) => check.answer === "unknown");
        if (unknown.length) return { answer: "unknown", why: unknown.flatMap((check) => check.why) };

        return { answer: "yes", why: [] };
    }

    private static test(holds: boolean, why: string): Check {
        return { answer: holds ? "yes" : "no", why: holds ? [] : [why] };
    }

    private static needs(what: string): Check {
        return { answer: "unknown", why: [what] };
    }

    private static list<T>(value: T | readonly T[] | undefined): T[] {
        return value === undefined ? [] : Array.isArray(value) ? [...(value as readonly T[])] : [value as T];
    }

    private static familyOf(text: string): Family | undefined {
        return Net.parseRange(text)?.family;
    }

    private static numberIn(numbers: Ports | AsNumbers, value: number): boolean {
        return Evaluate.list(numbers).some((entry) =>
            typeof entry === "number" ? entry === value : entry.min <= value && value <= entry.max
        );
    }

    private static numbersText(numbers: Ports | AsNumbers): string {
        return Evaluate.list(numbers)
            .map((entry) => (typeof entry === "number" ? String(entry) : `${entry.min}-${entry.max}`))
            .join(", ");
    }

    private static packetMeets(match: FilterMatch, packet: Packet, device: Device): Check {
        const checks: Check[] = [];
        const addressSets = (device.firewall?.address_sets ?? {}) as Record<string, readonly string[] | "external" | undefined>;
        const members = (name: string) => {
            const set = addressSets[name];
            return Array.isArray(set) ? set : [];
        };
        const interfaceSets = (device.firewall?.interface_sets ?? {}) as Record<string, readonly string[] | undefined>;
        const family = packet.family ?? Evaluate.familyOf(packet.src ?? "") ?? Evaluate.familyOf(packet.dst ?? "");

        if (match.family)
            checks.push(
                family ? Evaluate.test(match.family === family, `The rule is for ${match.family} only.`) : Evaluate.needs("the family")
            );

        const ruleAddresses = [
            ...Evaluate.list(match.src),
            ...Evaluate.list(match.dst),
            ...[match.src_address_set, match.dst_address_set].flatMap((name) => (name ? members(name) : [])),
        ];
        const ruleFamilies = new Set(ruleAddresses.map(Evaluate.familyOf).filter(Boolean));
        if (family && ruleFamilies.size === 1 && !ruleFamilies.has(family))
            checks.push(Evaluate.test(false, `The addresses in the rule are ${[...ruleFamilies][0]}.`));

        if (match.protocol)
            checks.push(
                packet.protocol
                    ? Evaluate.test(match.protocol === packet.protocol, `The rule is for ${match.protocol}.`)
                    : Evaluate.needs("the protocol")
            );

        const address = (rule: string | readonly string[] | undefined, given: string | undefined, side: string) => {
            const prefixes = Evaluate.list(rule);
            if (!prefixes.length) return;
            checks.push(
                given
                    ? Evaluate.test(
                          prefixes.some((prefix) => Net.covers(prefix, given)),
                          `The ${side} in the rule is ${prefixes.join(" or ")}.`
                      )
                    : Evaluate.needs(`the ${side} address`)
            );
        };
        address(match.src, packet.src, "source");
        address(match.dst, packet.dst, "destination");

        const addressSet = (name: string | undefined, given: string | undefined, side: string) => {
            if (!name) return;
            if (addressSets[name] === "external") {
                checks.push(Evaluate.needs(`the members of ${name}, which only the device knows`));
                return;
            }
            checks.push(
                given
                    ? Evaluate.test(
                          members(name).some((entry) => Net.covers(entry, given)),
                          `The ${side} is not in the address set ${name}.`
                      )
                    : Evaluate.needs(`the ${side} address`)
            );
        };
        addressSet(match.src_address_set, packet.src, "source");
        addressSet(match.dst_address_set, packet.dst, "destination");

        const port = (rule: Ports | undefined, given: number | undefined, side: string) => {
            if (rule === undefined) return;
            if (packet.protocol && packet.protocol !== "tcp" && packet.protocol !== "udp")
                return checks.push(Evaluate.test(false, "The rule has ports, which only TCP and UDP have."));
            checks.push(
                given !== undefined
                    ? Evaluate.test(Evaluate.numberIn(rule, given), `The ${side} port in the rule is ${Evaluate.numbersText(rule)}.`)
                    : Evaluate.needs(`the ${side} port`)
            );
        };
        port(match.src_port, packet.srcPort, "source");
        port(match.dst_port, packet.dstPort, "destination");

        const interfaces = (names: string[], given: string | undefined, side: string) => {
            if (!names.length) return;
            checks.push(
                given
                    ? Evaluate.test(names.includes(given), `The ${side} interface in the rule is ${names.join(" or ")}.`)
                    : Evaluate.needs(`the ${side} interface`)
            );
        };
        interfaces(
            [...Evaluate.list(match.in_interface), ...(match.in_interface_set ? (interfaceSets[match.in_interface_set] ?? []) : [])],
            packet.inInterface,
            "input"
        );
        interfaces(
            [...Evaluate.list(match.out_interface), ...(match.out_interface_set ? (interfaceSets[match.out_interface_set] ?? []) : [])],
            packet.outInterface,
            "output"
        );

        if (match.connection_state)
            checks.push(
                packet.state
                    ? Evaluate.test(
                          match.connection_state.includes(packet.state),
                          `The rule is for ${match.connection_state.join(" or ")} packets.`
                      )
                    : Evaluate.needs("the connection state")
            );

        if (match.connection_nat_state) {
            const translated: string[] = { none: [], srcnat: ["srcnat"], dstnat: ["dstnat"], both: ["srcnat", "dstnat"] }[
                packet.nat ?? "none"
            ];
            checks.push(
                packet.nat
                    ? Evaluate.test(
                          match.connection_nat_state.some((state) => translated.includes(state)),
                          `The rule is for connections with ${match.connection_nat_state.join(" or ")}.`
                      )
                    : Evaluate.needs("the translation of the connection")
            );
        }

        if (match.tcp_flags) {
            const set = match.tcp_flags.set ?? [];
            const unset = match.tcp_flags.unset ?? [];
            if (packet.protocol && packet.protocol !== "tcp")
                checks.push(Evaluate.test(false, "The rule has TCP flags, which only TCP has."));
            else if (!packet.flags?.length) checks.push(Evaluate.needs("the TCP flags"));
            else {
                const flags = packet.flags;
                const wanted = [set.length ? `${set.join(", ")} set` : "", unset.length ? `${unset.join(", ")} not set` : ""];
                checks.push(
                    Evaluate.test(
                        set.every((flag) => flags.includes(flag)) && unset.every((flag) => !flags.includes(flag)),
                        `The rule is for packets with ${wanted.filter(Boolean).join(" and ")}.`
                    )
                );
            }
        }

        return Evaluate.all(checks);
    }

    static firewall(device: Device, chain: "input" | "forward" | "output", packet: Packet): FirewallResult {
        const settings = device.firewall?.filter?.[chain];
        const steps: FirewallStep[] = [];

        for (const [index, written] of (settings?.rules ?? []).entries()) {
            const check = Evaluate.packetMeets(written.if ?? {}, packet, device);
            steps.push({ rule: index + 1, written, check });

            if (check.answer === "yes") return { steps, verdict: written.then, by: `rule ${index + 1}`, needs: [] };
            if (check.answer === "unknown") return { steps, by: `rule ${index + 1}`, needs: check.why };
        }

        return settings?.default_action
            ? { steps, verdict: settings.default_action, by: "the default_action of the chain", needs: [] }
            : { steps, verdict: "accept", by: "no rule matches, and a chain without a default_action accepts the packet", needs: [] };
    }

    private static routeMeets(match: NonNullable<RouteRule["if"]>, route: Route, attributes: Attributes, device: Device): Check {
        const checks: Check[] = [];
        const range = Net.parseRange(route.prefix);
        const length = range?.length ?? 0;

        if (match.family) checks.push(Evaluate.test(match.family === range?.family, `The rule is for ${match.family} only.`));
        if (match.prefix)
            checks.push(Evaluate.test(Net.samePrefix(match.prefix, route.prefix), `The rule is only for the prefix ${match.prefix}.`));

        if (match.prefix_set) {
            const set = device.routing?.prefix_sets?.[match.prefix_set];
            if (set && "source" in set)
                checks.push(
                    Evaluate.test(
                        route.inRegistrySets.includes(match.prefix_set),
                        `You did not select the set ${match.prefix_set} from ${set.source.registry}.`
                    )
                );
            else {
                const prefixes = set ? (Array.isArray(set.prefixes) ? set.prefixes : Object.values(set.prefixes)) : [];
                checks.push(
                    Evaluate.test(
                        prefixes.some((prefix: string) => Net.covers(prefix, route.prefix)),
                        `The route is not in the prefix set ${match.prefix_set}.`
                    )
                );
            }
        }

        const { min, max } = match.prefix_length ?? {};
        if (min !== undefined) checks.push(Evaluate.test(length >= min, `The minimum prefix length in the rule is ${min}.`));
        if (max !== undefined) checks.push(Evaluate.test(length <= max, `The maximum prefix length in the rule is ${max}.`));

        if (match.as_path_length) {
            const { min: shortest, max: longest } = match.as_path_length;
            if (!route.asPath) checks.push(Evaluate.needs("the AS path"));
            else {
                const hops = route.asPath.length;
                if (shortest !== undefined)
                    checks.push(Evaluate.test(hops >= shortest, `The minimum length of the AS path in the rule is ${shortest}.`));
                if (longest !== undefined)
                    checks.push(Evaluate.test(hops <= longest, `The maximum length of the AS path in the rule is ${longest}.`));
            }
        }

        const asCheck = (numbers: AsNumbers | undefined, ases: (path: number[]) => number[], why: string) => {
            if (numbers === undefined) return;
            const path = route.asPath;
            const holds = path && ases(path).some((asn) => Evaluate.numberIn(numbers, asn));
            checks.push(path ? Evaluate.test(Boolean(holds), `${why} ${Evaluate.numbersText(numbers)}.`) : Evaluate.needs("the AS path"));
        };
        asCheck(match.as_path_contains, (path) => path, "The rule is for AS paths that contain");
        asCheck(match.first_as, (path) => path.slice(0, 1), "The rule is for routes with the first AS");
        asCheck(match.origin_as, (path) => path.slice(-1), "The rule is for routes with the origin AS");

        if (match.rpki)
            checks.push(
                route.rpki
                    ? Evaluate.test(match.rpki === route.rpki, `The rule is for routes with the RPKI state ${match.rpki}.`)
                    : Evaluate.needs("the RPKI state")
            );

        const communityCheck = (wanted: string | readonly string[] | undefined, carried: readonly string[]) => {
            if (wanted === undefined) return;
            const patterns = Evaluate.list(wanted);
            const holds = carried.some((community) => patterns.some((pattern) => Evaluate.fits(pattern, community)));
            checks.push(Evaluate.test(holds, `The route does not have ${patterns.join(" or ")}.`));
        };
        communityCheck(match.standard_community, attributes.communities);
        communityCheck(match.large_community, attributes.largeCommunities);

        return Evaluate.all(checks);
    }

    private static fits(pattern: string, community: string): boolean {
        const want = pattern.split(":");
        const have = community.split(":");
        return want.length === have.length && want.every((part, index) => part === "*" || part === have[index]);
    }

    private static apply(set: RouteSet, attributes: Attributes): string[] {
        const changed: string[] = [];

        if (set.local_pref !== undefined) changed.push(`local_pref ${(attributes.localPref = set.local_pref)}`);
        if (set.med !== undefined) changed.push(`med ${(attributes.med = set.med)}`);
        if (set.prepend) {
            attributes.prepend += set.prepend;
            changed.push(`add our AS number ${set.prepend} ${set.prepend === 1 ? "time" : "times"} (total: ${attributes.prepend})`);
        }

        const communities = (
            key: "communities" | "largeCommunities",
            replace: readonly string[] | undefined,
            add: readonly string[] | undefined,
            remove: readonly string[] | undefined,
            name: string
        ) => {
            if (replace) changed.push(`${name} replaced: ${(attributes[key] = [...replace]).join(", ") || "none"}`);
            if (remove?.length) {
                const removed = attributes[key].filter((community) => remove.some((pattern) => Evaluate.fits(pattern, community)));
                attributes[key] = attributes[key].filter((community) => !removed.includes(community));
                changed.push(`${name} removed (${remove.join(", ")}): ${removed.join(", ") || "none"}`);
            }
            if (add?.length) {
                attributes[key] = [...new Set([...attributes[key], ...add])];
                changed.push(`${name} added: ${add.join(", ")}`);
            }
        };
        communities("communities", set.standard_communities, set.add_standard_communities, set.remove_standard_communities, "communities");
        communities(
            "largeCommunities",
            set.large_communities,
            set.add_large_communities,
            set.remove_large_communities,
            "large communities"
        );

        if (set.next_hop) changed.push(`next_hop ${(attributes.nextHop = set.next_hop)}`);
        if (set.preferred_source) changed.push(`preferred_source ${(attributes.preferredSource = set.preferred_source)}`);
        if (set.blackhole) {
            attributes.blackhole = true;
            changed.push(Evaluate.BLACKHOLE);
        }

        return changed;
    }

    static policy(device: Device, policy: string, route: Route): PolicyResult {
        const policies = (device.routing?.policies ?? {}) as Record<string, readonly PolicyRule[] | undefined>;
        const steps: PolicyStep[] = [];
        const attributes: Attributes = { prepend: 0, communities: [...route.communities], largeCommunities: [...route.largeCommunities] };
        let needs: string[] = [];

        type Outcome = { decision: "accept" | "reject" | "unknown"; by: string } | undefined;

        const run = (name: string, running: string[]): Outcome => {
            for (const [index, written] of (policies[name] ?? []).entries()) {
                const step = { policy: name, rule: index + 1, depth: running.length - 1, written };
                const by = `rule ${index + 1} of ${name}`;

                if ("call" in written && written.call !== undefined) {
                    const called = written.call;
                    if (running.includes(called)) {
                        steps.push({ ...step, changed: [], note: `The policy calls ${called} again. Studio does not run it again.` });
                        continue;
                    }
                    if (!policies[called]) {
                        steps.push({ ...step, changed: [], note: `The device has no policy ${called}.` });
                        continue;
                    }
                    steps.push({ ...step, changed: [], note: `Studio runs ${called}.` });
                    const outcome = run(called, [...running, called]);
                    if (outcome) return outcome;
                    continue;
                }

                const rule = written as RouteRule;
                const check = Evaluate.routeMeets(rule.if ?? {}, route, attributes, device);

                if (check.answer === "unknown") {
                    steps.push({ ...step, check, changed: [] });
                    needs = check.why;
                    return { decision: "unknown", by };
                }
                if (check.answer === "no") {
                    steps.push({ ...step, check, changed: [] });
                    continue;
                }

                const changed = Evaluate.apply(rule.set ?? {}, attributes);
                steps.push({ ...step, check, changed, ...(rule.then ? { decision: rule.then } : {}) });
                if (rule.then) return { decision: rule.then, by };
            }

            return undefined;
        };

        const outcome = run(policy, [policy]);
        if (!outcome) return { steps, decision: "reject", by: "no rule accepts the route", needs, attributes };
        if (outcome.decision === "unknown") return { steps, by: outcome.by, needs, attributes };
        return { steps, decision: outcome.decision, by: outcome.by, needs, attributes };
    }

    static policiesOf(data: StudioData, device: Device): { policy: string; users: string[] }[] {
        const sessions = data.sessions.filter((session) => session.device === device.name);

        return Object.keys(device.routing?.policies ?? {})
            .map((policy) => ({
                policy,
                users: sessions.flatMap((session) => [
                    ...(session.import === policy ? [`import of ${session.name}`] : []),
                    ...(session.export === policy ? [`export of ${session.name}`] : []),
                ]),
            }))
            .sort((a, b) => Number(!a.users.length) - Number(!b.users.length));
    }
}
