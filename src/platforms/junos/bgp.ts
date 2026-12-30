import { presets } from "../../config/presets";
import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { AsNumbers, Device, Family, Neighbor, NeighborSettings, PolicyRule, Prefix, PrefixSet, RouteRule } from "../../model";
import { JunosStatements } from "./statements";

export class JunosBgp {
    private static readonly REJECT_ALL = "circuit-reject-all";

    private static readonly ORIGIN = "circuit-bgp-origin";

    private static readonly AGGREGATE_CONTRIBUTORS = "circuit-aggregate-contributors";

    private static readonly DEFAULT_ROUTE = "circuit-default-route";

    private static readonly LEAST_PREFERRED = 4294967295;

    private static readonly RPKI_GROUP = "circuit";

    private static readonly EVPN = "circuit-evpn";

    static readonly GENERATED = "# generated ";

    private static readonly FAMILY = { ipv4: "inet", ipv6: "inet6" } as const;

    private static readonly VALIDATION = { valid: "valid", invalid: "invalid", "not-found": "unknown" } as const;

    static readonly AS_FIELDS = ["as_path_contains", "first_as", "origin_as"] as const;

    private static readonly AS_LIST_MATCH = {
        as_path_contains: "as-path-transits",
        first_as: "as-path-neighbors",
        origin_as: "as-path-origins",
    } as const;

    private static readonly AS_REGEX = {
        as_path_contains: { name: "through", before: ".* ", after: " .*" },
        first_as: { name: "first", before: "", after: " .*" },
        origin_as: { name: "origin", before: ".* ", after: "" },
    } as const;

    private static readonly MAX_ASN = 4294967295;

    static readonly SECONDS_PER_MINUTE = 60;
    static readonly MAX_IDLE_MINUTES = 2400;

    private static readonly VRF_IMPORT = "circuit-vrf-import";

    private readonly used = new Set<string>();

    private constructor(
        private readonly out: JunosStatements,
        private readonly device: Device
    ) {}

    static render(out: JunosStatements, device: Device): void {
        const bgp = new JunosBgp(out, device);

        bgp.prefixSets();
        bgp.rpki();
        bgp.sessions();
        bgp.vrfImports();
        const leak = device.routing?.isis?.level2_to_level1;
        if (leak) bgp.used.add(leak.import_policy);
        for (const policy of [...bgp.used].sort()) bgp.policyStatement(policy);
    }

    static instance(vrf: string | undefined): string {
        return vrf ? `routing-instances ${vrf} ` : "";
    }

    static options(family: Family, vrf?: string): string {
        const table = family === "ipv6" ? ` rib ${vrf ? `${vrf}.` : ""}inet6.0` : "";
        return `${JunosBgp.instance(vrf)}routing-options${table}`;
    }

    static gtsmNeighbors(device: Device): string[] {
        return Object.values(device.routing?.bgp?.neighbors ?? {}).flatMap((neighbor) =>
            neighbor && JunosBgp.settingsOf(device, neighbor).ttl_security ? [neighbor.address] : []
        );
    }

    static settingsOf(device: Device, neighbor: Neighbor): NeighborSettings {
        const group = neighbor.neighbor_group ? device.routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
        return { ...group, ...neighbor };
    }

    static prefixesOf(set: PrefixSet): Prefix[] {
        if (!("prefixes" in set)) return [];

        return Array.isArray(set.prefixes) ? [...(set.prefixes as readonly Prefix[])] : Object.values(set.prefixes);
    }

    static isRouteRule(rule: PolicyRule): rule is RouteRule {
        return !("call" in rule && rule.call !== undefined) && !("communities" in rule && rule.communities !== undefined);
    }

    private static slug(value: string): string {
        return value.replace(/\*/g, "any").replace(/[^A-Za-z0-9]+/g, "-");
    }

    private static member(community: string, large: boolean): string {
        return large ? `large:${community}` : community;
    }

    private static termName(label: string, rule: RouteRule): string {
        return JunosStatements.quote(rule.description ? `${label} ${rule.description}` : label);
    }

    private sessions(): void {
        const bgp = this.device.routing?.bgp;
        if (bgp?.asn === undefined) return;

        this.out.set("routing-options autonomous-system", bgp.asn);
        if (bgp.confederation) {
            this.out.set("routing-options confederation", bgp.confederation.identifier);
            for (const member of [bgp.asn, ...bgp.confederation.member_as]) this.out.set("routing-options confederation members", member);
        }

        const defaults = new Map<string, Set<Family>>();
        let rejectAll = false;
        let exports = false;
        let evpn = false;

        for (const [name, neighbor] of Object.entries(bgp.neighbors ?? {})) {
            if (!neighbor) continue;

            const settings = JunosBgp.settingsOf(this.device, neighbor);
            const instance = JunosBgp.instance(settings.vrf);
            const group = `${instance}protocols bgp group ${name}`;

            this.out.set(group, "type", settings.remote_as === bgp.asn ? "internal" : "external");
            this.out.set(group, "peer-as", settings.remote_as!);
            if (settings.description) this.out.set(group, "description", JunosStatements.quote(settings.description));
            if (settings.local_address) this.out.set(group, "local-address", Address.host(settings.local_address));
            if (settings.multihop) this.out.set(group, "multihop");
            if (settings.ttl_security) this.out.set(group, "ttl 255");
            if (settings.route_reflector_client && bgp.cluster_id) this.out.set(group, "cluster", bgp.cluster_id);
            if (settings.passive) this.out.set(group, "passive");
            if (settings.hold_time !== undefined) this.out.set(group, "hold-time", settings.hold_time);
            if (settings.password) this.out.set(group, "authentication-key", Secrets.marker(settings.password));
            if (settings.bfd) this.out.bfd(group, this.device.routing?.bfd);
            if (settings.graceful_restart) this.out.set(`${instance}routing-options graceful-restart`);
            if (settings.vrf && this.device.routing?.router_id)
                this.out.set(`${instance}routing-options router-id`, this.device.routing.router_id);

            const carriesEvpn = Derive.carriesEvpn(settings);
            evpn ||= carriesEvpn;
            if (carriesEvpn) this.out.set(group, "import", JunosBgp.EVPN);
            this.out.set(group, "import", settings.import_policy ?? JunosBgp.REJECT_ALL);
            if (carriesEvpn) this.out.set(group, "export", JunosBgp.EVPN);

            const families = Derive.unicastFamilies(settings, neighbor.address);
            if (settings.send_default_route) {
                this.out.set(group, "export", JunosBgp.DEFAULT_ROUTE);
                const wanted = defaults.get(settings.vrf ?? "") ?? new Set<Family>();
                for (const family of families) wanted.add(family);
                defaults.set(settings.vrf ?? "", wanted);
            }

            if (settings.export_policy) {
                exports = true;
                this.out.set(group, "export", JunosBgp.ORIGIN);
                this.out.set(group, "export", settings.export_policy);
            } else this.out.set(group, "export", JunosBgp.REJECT_ALL);

            for (const policy of [settings.import_policy, settings.export_policy]) {
                if (policy) this.used.add(policy);
                else rejectAll = true;
            }

            const limit = Derive.prefixLimit(settings);

            for (const family of families) {
                const nlri = `${group} family ${JunosBgp.FAMILY[family]} unicast`;
                this.out.set(nlri);
                if (!limit) continue;

                this.out.set(nlri, "prefix-limit maximum", limit.limit);
                if (limit.warn_only) continue;

                const idle = limit.restart_after === undefined ? "forever" : limit.restart_after / JunosBgp.SECONDS_PER_MINUTE;
                this.out.set(nlri, "prefix-limit teardown idle-timeout", idle);
            }

            if (carriesEvpn) this.out.set(group, "family evpn signaling");

            this.out.set(group, "neighbor", neighbor.address);
        }

        if (rejectAll) this.out.set(`policy-options policy-statement ${JunosBgp.REJECT_ALL} then reject`);
        if (evpn) {
            this.out.set(`policy-options policy-statement ${JunosBgp.EVPN} term evpn from family evpn`);
            this.out.set(`policy-options policy-statement ${JunosBgp.EVPN} term evpn then accept`);
        }

        if (exports) this.origin();

        this.aggregates();
        for (const [vrf, families] of defaults) for (const family of families) this.defaultRoute(family, vrf || undefined);
    }

    private vrfImports(): void {
        const imports = this.device.routing?.vrf_imports ?? [];

        for (const table of new Set(imports.map(({ to }) => to))) {
            const name = `${JunosBgp.VRF_IMPORT}-${table}`;
            this.out.set(`${JunosBgp.instance(table === "main" ? undefined : table)}routing-options instance-import`, name);

            const statement = `policy-options policy-statement ${name}`;
            for (const { from, policy } of imports.filter(({ to }) => to === table)) {
                this.out.set(`${statement} term ${from} from instance`, from === "main" ? "master" : from);
                this.out.set(`${statement} term ${from} from policy`, policy);
                this.out.set(`${statement} term ${from} then accept`);
                this.used.add(policy);
            }

            this.out.set(`${statement} term others then reject`);
        }
    }

    private origin(): void {
        const statement = `policy-options policy-statement ${JunosBgp.ORIGIN}`;
        const aggregates = this.device.routing?.bgp?.aggregates ?? [];

        const summaries = aggregates.filter((aggregate) => aggregate.summary_only).map(({ prefix }) => prefix);
        this.termsByFamily(statement, "summary-only", summaries, "longer", "reject");

        this.out.set(statement, "term bgp from protocol bgp");
        this.out.set(statement, "term bgp then next policy");

        this.termsByFamily(statement, "networks", this.device.routing?.bgp?.originated_prefixes ?? [], "exact", "next policy");

        const prefixes = aggregates.map(({ prefix }) => prefix);
        this.termsByFamily(statement, "aggregates", prefixes, "exact", "next policy", ["protocol aggregate"]);

        this.out.set(statement, "term others then reject");
    }

    private termsByFamily(
        statement: string,
        name: string,
        prefixes: readonly Prefix[],
        match: "exact" | "longer",
        then: string,
        from: string[] = []
    ): void {
        for (const family of ["ipv4", "ipv6"] as const) {
            const own = prefixes.filter((prefix) => Address.family(Address.host(prefix)) === family);
            if (!own.length) continue;

            const term = `${statement} term ${family === "ipv4" ? name : `${name}-v6`}`;
            for (const condition of from) this.out.set(term, "from", condition);
            for (const prefix of own) this.out.set(term, "from route-filter", prefix, match);
            this.out.set(term, "then", then);
        }
    }

    private aggregates(): void {
        const bgp = this.device.routing!.bgp!;
        if (!bgp.aggregates?.length) return;

        for (const { prefix } of bgp.aggregates) {
            this.out.set(
                `${JunosBgp.options(Address.family(Address.host(prefix)))} aggregate route ${prefix} policy ${JunosBgp.AGGREGATE_CONTRIBUTORS}`
            );
        }

        const statement = `policy-options policy-statement ${JunosBgp.AGGREGATE_CONTRIBUTORS}`;
        this.out.set(statement, "term bgp from protocol bgp");
        this.out.set(statement, "term bgp then accept");

        this.termsByFamily(statement, "networks", bgp.originated_prefixes ?? [], "exact", "accept");

        this.out.set(statement, "term others then reject");
    }

    private defaultRoute(family: Family, vrf?: string): void {
        const route = `${JunosBgp.options(family, vrf)} aggregate route ${presets.default_routes[family]}`;
        this.out.set(route, "passive");
        this.out.set(route, "preference", JunosBgp.LEAST_PREFERRED);

        const term = `policy-options policy-statement ${JunosBgp.DEFAULT_ROUTE} term ${family}`;
        this.out.set(term, "from route-filter", presets.default_routes[family], "exact");
        this.out.set(term, "then next-hop self");
        this.out.set(term, "then accept");
    }

    private prefixSets(): void {
        for (const [name, set] of Object.entries(this.device.routing?.prefix_sets ?? {})) {
            if (!set) continue;

            const list = `policy-options prefix-list ${name}`;
            const prefixes = JunosBgp.prefixesOf(set);

            if (prefixes.length) for (const prefix of prefixes) this.out.set(list, prefix);
            else this.out.set(list);

            if ("source" in set) this.out.note(`${JunosBgp.GENERATED}${list}`);
        }
    }

    private rpki(): void {
        for (const server of this.device.routing?.rpki ?? []) {
            this.out.set(`routing-options validation group ${JunosBgp.RPKI_GROUP} session`, server.address, "port", server.port);
        }
    }

    private familyOfRule(rule: RouteRule): Family | undefined {
        const match = rule.if;
        if (match?.family) return match.family;

        if (match?.prefix) return Address.family(Address.host(match.prefix));

        const set = match?.prefix_set ? this.device.routing?.prefix_sets?.[match.prefix_set] : undefined;
        if (set && "source" in set) return set.source.family;

        const first = set && JunosBgp.prefixesOf(set)[0];
        if (first) return Address.family(Address.host(first));

        return undefined;
    }

    private flatten(policy: string, label: string, seen: string[]): { label: string; rule: RouteRule }[] {
        const rules = this.device.routing?.policies?.[policy] ?? [];
        const flat: { label: string; rule: RouteRule }[] = [];

        rules.forEach((rule, index) => {
            const here = label ? `${label}.${index + 1}` : `${index + 1}`;

            if ("call" in rule && rule.call && !seen.includes(rule.call)) flat.push(...this.flatten(rule.call, here, [...seen, rule.call]));

            if (JunosBgp.isRouteRule(rule) && (rule.if || rule.set || rule.then)) flat.push({ label: here, rule });
        });

        return flat;
    }

    private policyStatement(policy: string): void {
        const statement = `policy-options policy-statement ${policy}`;
        const flat = this.flatten(policy, "", [policy]);

        for (const { label, rule } of flat) {
            const family = this.familyOfRule(rule);
            const split = !family && (rule.set?.next_hop || rule.if?.prefix_length) ? (["ipv4", "ipv6"] as const) : [family];

            for (const part of split) {
                const name =
                    split.length > 1
                        ? JunosBgp.termName(`${label}-${part === "ipv4" ? "v4" : "v6"}`, rule)
                        : JunosBgp.termName(label, rule);
                this.term(`${statement} term ${name}`, rule, part, split.length > 1);
            }
        }

        const last = flat.at(-1)?.rule;
        const decides = last !== undefined && !last.if && last.then !== undefined;
        if (!decides) this.out.set(statement, "term circuit-default then reject");
    }

    private term(term: string, rule: RouteRule, family: Family | undefined, splitFamily: boolean): void {
        const match = rule.if ?? {};
        const set = rule.set ?? {};
        const from: (string | number)[][] = [];
        const then: (string | number)[][] = [];

        if (match.family || splitFamily) from.push(["family", JunosBgp.FAMILY[(match.family ?? family)!]]);
        if (match.prefix) from.push(["route-filter", match.prefix, "exact"]);
        if (match.prefix_set) from.push(["prefix-list-filter", match.prefix_set, "orlonger"]);

        if (match.prefix_length) {
            const families = family ? [family] : (["ipv4", "ipv6"] as const);

            for (const each of families) {
                const longest = each === "ipv4" ? 32 : 128;
                const range = `/${match.prefix_length.min ?? 0}-/${match.prefix_length.max ?? longest}`;
                from.push(["route-filter", each === "ipv4" ? "0.0.0.0/0" : "::/0", "prefix-length-range", range]);
            }
        }

        if (match.as_path_length) {
            const { min = 0, max } = match.as_path_length;
            const name = `circuit-path-length-${min}-${max ?? "any"}`;
            this.out.set(`policy-options as-path ${name}`, JunosStatements.quote(`.{${min},${max ?? ""}}`));
            from.push(["as-path", name]);
        }

        for (const field of JunosBgp.AS_FIELDS) {
            const numbers = match[field];
            if (numbers !== undefined) from.push(this.asPathMatch(field, numbers));
        }

        if (match.rpki) from.push(["validation-database", JunosBgp.VALIDATION[match.rpki]]);

        const standard = [match.standard_community ?? []].flat().map((value) => JunosBgp.member(value, false));
        const large = [match.large_community ?? []].flat().map((value) => JunosBgp.member(value, true));
        const wanted =
            standard.length && large.length
                ? standard.flatMap((one) => large.map((other) => [one, other]))
                : [...standard, ...large].map((one) => [one]);

        for (const members of wanted) from.push(["community", this.community("match", members)]);

        if (set.local_pref !== undefined) then.push(["local-preference", set.local_pref]);
        if (set.med !== undefined) then.push(["metric", set.med]);

        if (set.prepend !== undefined) {
            const asn = this.device.routing!.bgp!.asn!;
            then.push(["as-path-prepend", JunosStatements.quote(Array(set.prepend).fill(asn).join(" "))]);
        }

        const removed = [
            ...(set.standard_communities ? ["*:*"] : (set.remove_standard_communities ?? [])).map((pattern) =>
                JunosBgp.member(pattern, false)
            ),
            ...(set.large_communities ? ["*:*:*"] : (set.remove_large_communities ?? [])).map((pattern) => JunosBgp.member(pattern, true)),
        ];

        const added = [
            ...(set.standard_communities ?? set.add_standard_communities ?? []).map((value) => JunosBgp.member(value, false)),
            ...(set.large_communities ?? set.add_large_communities ?? []).map((value) => JunosBgp.member(value, true)),
        ];

        if (set.standard_communities && set.add_standard_communities)
            added.push(...set.add_standard_communities.map((value) => JunosBgp.member(value, false)));
        if (set.large_communities && set.add_large_communities)
            added.push(...set.add_large_communities.map((value) => JunosBgp.member(value, true)));

        for (const pattern of removed) then.push(["community delete", this.community("remove", [pattern])]);
        if (added.length) then.push(["community add", this.community("add", added)]);

        if (set.next_hop && (!family || Address.family(set.next_hop) === family)) then.push(["next-hop", set.next_hop]);
        if (set.blackhole) then.push(["next-hop discard"]);
        if (rule.then) then.push([rule.then]);

        for (const words of from) this.out.set(term, "from", ...words);
        for (const words of then) this.out.set(term, "then", ...words);

        if (!from.length && !then.length) this.out.set(term);
    }

    private asPathMatch(field: (typeof JunosBgp.AS_FIELDS)[number], numbers: AsNumbers): (string | number)[] {
        const ranges = Derive.asRanges(numbers);
        const slug = ranges.map(({ min, max }) => (min === max ? `${min}` : `${min}to${max}`)).join("-");
        const each = ranges.map(({ min, max }) => (min === max ? `${min}` : `${min}-${max}`));

        if (JunosBgp.listable(numbers)) {
            const list = `circuit-as-${slug}`;
            for (const member of each) this.out.set(`policy-options as-list ${list} members`, member);
            return [JunosBgp.AS_LIST_MATCH[field], "as-list", list];
        }

        const { name, before, after } = JunosBgp.AS_REGEX[field];
        const regex = `${before}${each.length === 1 ? each[0] : `(${each.join("|")})`}${after}`;
        this.out.set(`policy-options as-path circuit-${name}-${slug}`, JunosStatements.quote(regex));
        return ["as-path", `circuit-${name}-${slug}`];
    }

    static listable(numbers: AsNumbers): boolean {
        return Derive.asRanges(numbers).every(({ min, max }) => min > 0 && max < JunosBgp.MAX_ASN);
    }

    private community(purpose: string, members: string[]): string {
        const name = `circuit-${purpose}-${JunosBgp.slug(members.join(" "))}`;
        for (const value of members) this.out.set(`policy-options community ${name} members`, JunosStatements.quote(value));
        return name;
    }

    private static matchesRpki(device: Device, policy: string, seen: Set<string>): boolean {
        if (seen.has(policy)) return false;
        seen.add(policy);

        return (device.routing?.policies?.[policy] ?? []).some((rule) =>
            JunosBgp.isRouteRule(rule)
                ? rule.if?.rpki !== undefined
                : "call" in rule && !!rule.call && JunosBgp.matchesRpki(device, rule.call, seen)
        );
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const bgp = device.routing?.bgp;

        if (bgp && bgp.asn === undefined) found.push("routing.bgp.asn: The AS number is missing. Write it here or in circuit.ts.");

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            if (!neighbor) continue;

            const settings = JunosBgp.settingsOf(device, neighbor);
            if (settings.role)
                found.push(
                    `routing.bgp.neighbors.${name}.role: Junos 21.4 has no BGP roles, and a QFX5100 rejects otc-local-role. Juniper has them from 25.2R1. Remove role.`
                );
            if (settings.ttl_security && settings.remote_as === bgp?.asn)
                found.push(
                    `routing.bgp.neighbors.${name}.ttl_security: This is an iBGP session. Junos sets TTL 255 only on single-hop eBGP sessions. Remove it.`
                );
            if (Address.family(neighbor.address) === "ipv6" && settings.address_families?.includes("ipv4")) {
                found.push(
                    `routing.bgp.neighbors.${name}.address_families: Circuit does not build IPv4 routes on an IPv6 session. Write a session for each family.`
                );
            }

            if (settings.keepalive !== undefined)
                found.push(`routing.bgp.neighbors.${name}.keepalive: Junos always uses a third of hold_time. Remove it.`);

            const restart = Derive.prefixLimit(settings)?.restart_after;
            const minutes = (restart ?? 0) / JunosBgp.SECONDS_PER_MINUTE;
            if (restart !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > JunosBgp.MAX_IDLE_MINUTES))
                found.push(
                    `routing.bgp.neighbors.${name}.max_prefixes.restart_after ${restart}: Junos waits in steps of ${JunosBgp.SECONDS_PER_MINUTE} seconds, to a maximum of ${JunosBgp.MAX_IDLE_MINUTES} minutes. Write a time in those steps.`
                );
            if (settings.route_reflector_client && !bgp?.cluster_id)
                found.push(
                    `routing.bgp.neighbors.${name}.route_reflector_client: Junos needs a cluster ID for a client. Write routing.bgp.cluster_id.`
                );

            const validated = [settings.import_policy, settings.export_policy].find(
                (policy) => policy && JunosBgp.matchesRpki(device, policy, new Set())
            );
            if (settings.vrf && validated)
                found.push(
                    `routing.bgp.neighbors.${name}.vrf: The policy ${validated} matches rpki. Circuit configures route validation only in the main routing instance.`
                );
        }

        const graceful = Object.entries(bgp?.neighbors ?? {}).map(([name, neighbor]) => ({
            name,
            on: !!neighbor && JunosBgp.settingsOf(device, neighbor).graceful_restart,
        }));
        const first = graceful.find(({ on }) => on)?.name;
        const without = graceful.filter(({ on }) => !on).map(({ name }) => name);
        if (first && without.length)
            found.push(
                `routing.bgp.neighbors.${first}.graceful_restart: These neighbors do not have it: ${without.join(", ")}. Junos sets it for all sessions together. Write it on all neighbors or on none.`
            );
        if (first && device.routing?.ospf)
            found.push(
                `routing.bgp.neighbors.${first}.graceful_restart: The device also runs routing.ospf, and Junos sets graceful restart for OSPF too. Remove graceful_restart.`
            );

        const clients = Object.values(bgp?.neighbors ?? {}).some(
            (neighbor) => neighbor && JunosBgp.settingsOf(device, neighbor).route_reflector_client
        );
        if (bgp?.cluster_id && !clients)
            found.push(
                "routing.bgp.cluster_id: No neighbor has route_reflector_client. Junos keeps the cluster ID on the sessions of the clients. Write a client, or remove cluster_id."
            );

        for (const server of device.routing?.rpki ?? []) {
            if (server.description)
                found.push(`routing.rpki ${server.address} description: Circuit does not write it on Junos. Remove it.`);
        }

        for (const [name, rules] of Object.entries(device.routing?.policies ?? {})) {
            (rules ?? []).forEach((rule, index) => {
                const where = `routing.policies.${name}[${index}]`;
                if ("communities" in rule && rule.communities !== undefined)
                    found.push(`${where}.communities: Circuit does not write this rule on Junos. Remove it.`);
                if (!JunosBgp.isRouteRule(rule)) return;

                if (rule.set?.preferred_source) found.push(`${where}.set.preferred_source`);
                if (rule.if?.prefix && rule.if.prefix_length)
                    found.push(`${where}.if.prefix: The rule also has prefix_length. Write only one of them.`);

                const match = rule.if ?? {};
                const regexes = [
                    ...(match.as_path_length ? (["as_path_length"] as const) : []),
                    ...JunosBgp.AS_FIELDS.filter((field) => match[field] !== undefined && !JunosBgp.listable(match[field])),
                ];
                if (regexes.length > 1)
                    found.push(
                        `${where}.if.${regexes[1]} with ${regexes[0]}: Junos matches the two with regular expressions, and one match is enough. Match each in a different rule. As an alternative, remove AS 0 and AS 4294967295, which only a regular expression can match.`
                    );
            });
        }

        for (const [name, set] of Object.entries(device.routing?.prefix_sets ?? {})) {
            const families = new Set(JunosBgp.prefixesOf(set ?? { prefixes: [] }).map((prefix) => Address.family(Address.host(prefix))));
            if (families.size > 1)
                found.push(
                    `routing.prefix_sets.${name}.prefixes: The set has IPv4 and IPv6 prefixes, but a policy rule gets its family from the set. Write a set for each family.`
                );
        }

        return found;
    }
}
