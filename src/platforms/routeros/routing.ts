import { presets } from "../../config/presets";
import { Utils } from "../../core/utils";
import { Address } from "../../core/address";
import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type {
    AsNumbers,
    BgpFamily,
    Device,
    Family,
    Finding,
    Neighbor,
    NeighborSettings,
    OspfAuthentication,
    OspfInterface,
    PolicyRule,
    RouteRule,
} from "../../model";
import { RouterOsEvpn } from "./evpn";
import { RouterOsRsvpTe } from "./rsvp-te";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsRouting {
    private static readonly MOST_PREPENDS = 15;

    private static readonly RPKI_GROUP = "rpki";

    private static readonly REJECT_ALL = "REJECT-ALL";

    private static readonly WITH_DEFAULT = "DEFAULT";

    private static readonly IMPORTED = "VRF";

    private static readonly FROM_VPN = "FROM-VPN";

    private static readonly EXPORTED = "connected,static,ospf,bgp";

    private static readonly VPN = "VPN";

    private static readonly VPN_FAMILIES = ["vpnv4", "vpnv6", "l2vpn-vpls"] as const satisfies readonly BgpFamily[];

    private static readonly AFI = {
        ipv4: "ip",
        ipv6: "ipv6",
        "l2vpn-vpls": "l2vpn,l2vpn-cisco",
        vpnv4: "vpnv4",
        vpnv6: "vpnv6",
        "l2vpn-evpn": "evpn",
    } as const satisfies Record<BgpFamily, string>;

    private static readonly GTSM_TTL = 255;

    private static readonly ROLES = {
        provider: "ebgp-customer",
        customer: "ebgp-provider",
        peer: "ebgp-peer",
        rs: "ebgp-rs-client",
        "rs-client": "ebgp-rs",
    } as const;

    private static readonly OSPF_AUTH = {
        md5: "md5",
        "hmac-sha-1": "sha1",
        "hmac-sha-256": "sha256",
        "hmac-sha-384": "sha384",
        "hmac-sha-512": "sha512",
    } as const satisfies Record<OspfAuthentication["algorithm"], string>;

    private static readonly OSPF_NETWORK = {
        broadcast: undefined,
        "point-to-point": "ptp",
        "point-to-multipoint": "ptmp",
        "non-broadcast": "nbma",
    } as const satisfies Record<NonNullable<OspfInterface["network"]>, string | undefined>;

    private static readonly ISIS_INSTANCE = "isis";

    private static readonly ISIS_LEVELS = { "level-1": ["l1"], "level-2": ["l2"], "level-1-2": ["l1", "l2"] } as const;

    private constructor(
        private readonly render: RouterOsRender,
        private readonly device: Device
    ) {}

    static render(render: RouterOsRender, device: Device): void {
        const routing = new RouterOsRouting(render, device);

        routing.tables();
        routing.rules();
        routing.staticRoutes();
        routing.rpki();
        if (device.routing?.bgp) {
            routing.bgpInstance();
            routing.policies();
            routing.bgpConnections();
            routing.vrfImports();
            routing.vpns();
            RouterOsEvpn.instances(render, device);
        }

        routing.ospf();
        routing.isis();
        routing.mpls();
        RouterOsRsvpTe.render(render, device);
        routing.bfd();
    }

    static policyGaps(device: Device): string[] {
        const found: string[] = [];
        for (const [name, rules] of Object.entries(device.routing?.policies ?? {})) {
            (rules ?? []).forEach((rule, index) => {
                if (rule.communities !== undefined) found.push(`routing.policies.${name}[${index}].communities ${rule.communities}`);
                const prepend = "set" in rule ? rule.set?.prepend : undefined;
                if (prepend !== undefined && prepend > RouterOsRouting.MOST_PREPENDS)
                    found.push(
                        `routing.policies.${name}[${index}].set.prepend ${prepend}: RouterOS sends its AS a maximum of 16 times, and it always sends the AS one time. Write a maximum of ${RouterOsRouting.MOST_PREPENDS}.`
                    );
            });
        }
        return found;
    }

    static findings(device: Device): Finding[] {
        return [...RouterOsRouting.passiveWithoutAddress(device), ...RouterOsRouting.isisLeaks(device)];
    }

    private static passiveWithoutAddress(device: Device): Finding[] {
        const bgp = device.routing?.bgp;

        return Object.entries(bgp?.neighbors ?? {}).flatMap(([name, neighbor]): Finding[] => {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const settings = { ...group, ...neighbor };
            if (!settings.passive || !settings.multihop || settings.local_address) return [];

            return [
                {
                    level: "error",
                    device: device.name,
                    message: `routing.bgp.neighbors.${name} is passive and multihop, but it has no local_address. RouterOS then listens only on one address that it selects. If ${neighbor.address} connects to a different address, RouterOS rejects it. Write local_address, the address to which ${neighbor.address} connects.`,
                },
            ];
        });
    }

    static vrfGaps(device: Device): string[] {
        const found: string[] = [];
        const vrfs = Object.keys(device.routing?.vrfs ?? {});
        const interfaceNames = new Set(
            vrfs.length
                ? [
                      ...Derive.interfaces(device).map(({ name }) => name),
                      ...Derive.ports(device).map(([name]) => Catalog.spell(device.platform, device.model, name)),
                  ]
                : []
        );
        for (const name of vrfs)
            if (interfaceNames.has(name))
                found.push(
                    `routing.vrfs.${name}: An interface has this name, and RouterOS makes an interface with the name of each VRF. Give one of them a different name.`
                );
        const members = new Set(
            [...Derive.ports(device), ...Derive.interfaces(device).map(({ name, settings }) => [name, settings] as const)].map(
                ([, settings]) => settings.vrf
            )
        );
        for (const name of vrfs.filter((vrf) => !members.has(vrf)))
            found.push(
                `routing.vrfs.${name}: The VRF has no interface, and RouterOS needs an interface in each VRF. Write vrf on its interfaces, or remove the VRF.`
            );

        if (device.routing?.vrf_imports && !device.routing.bgp)
            found.push(
                "routing.vrf_imports without routing.bgp: RouterOS sends routes between tables through BGP. Write bgp: {} in routing."
            );
        if (device.routing?.vrf_imports && Derive.l3vpn(device).length)
            found.push(
                "routing.vrf_imports with an L3VPN: RouterOS uses route targets to send routes between VRFs, and its VPN sessions also send those targets to the other PEs. Circuit does not build this. Remove vrf_imports."
            );
        (device.routing?.vrf_imports ?? []).forEach(({ from, to }, index) => {
            if (from === "main" || to === "main")
                found.push(
                    `routing.vrf_imports[${index}] with main: On RouterOS 7.24, the VPN table of BGP sends routes only between VRFs. In a test, no route left or entered the main routing table. Use only VRFs in from and to.`
                );
        });
        return found;
    }

    private static isisLeaks(device: Device): Finding[] {
        const isis = device.routing?.isis;
        if (isis?.level_capability !== "level-1-2" || isis.level2_to_level1) return [];

        return [
            {
                level: "warning",
                device: device.name,
                message:
                    "routing.isis.level_capability is level-1-2. On RouterOS 7.24, a router on the two levels leaks all level 2 routes into level 1, and no setting stops this. The level 1 routers of its area get all routes of level 2, but no default route.",
            },
        ];
    }

    static isisGaps(device: Device): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const found: string[] = [];
        const noAuthentication = "RouterOS 7.24 has no IS-IS authentication. Remove authentication.";
        if (isis.authentication) found.push(`routing.isis.authentication: ${noAuthentication}`);
        for (const [level, settings] of Object.entries(isis.levels ?? {}))
            if (settings?.authentication) found.push(`routing.isis.levels.${level}.authentication: ${noAuthentication}`);
        if (isis.overload_bit) found.push("routing.isis.overload_bit: RouterOS 7.24 has no IS-IS overload bit. Remove overload_bit.");
        if (isis.multi_topology)
            found.push("routing.isis.multi_topology: RouterOS 7.24 routes IPv6 only in the topology of IPv4. Remove multi_topology.");
        if (isis.level2_to_level1)
            found.push(
                "routing.isis.level2_to_level1: RouterOS 7.24 leaks all level 2 routes into level 1, and l1.out-filter-chain does not stop them. Remove level2_to_level1."
            );

        for (const [name, settings] of Object.entries(isis.interfaces)) {
            const where = `routing.isis.interfaces.${name}`;
            if (settings?.bfd) found.push(`${where}.bfd: RouterOS 7.24 has no BFD for IS-IS. Remove bfd.`);
            if (settings?.passive && settings.metric !== undefined)
                found.push(`${where}.metric with passive: RouterOS rejects a metric on a passive interface. Remove metric.`);
        }
        return found;
    }

    static ospfGaps(device: Device): string[] {
        const ospf = device.routing?.ospf;
        const families = ospf?.address_families ?? ["ipv4"];
        if (!ospf?.areas["0.0.0.0"]?.virtual_links?.length || families.length < 2) return [];
        return [
            "routing.ospf.areas.0.0.0.0.virtual_links with OSPF for IPv4 and IPv6: If RouterOS 7.24 has an OSPFv2 and an OSPFv3 virtual link, it does not run them. Run OSPF for one family on this router.",
        ];
    }

    static ldpGaps(device: Device): string[] {
        const ldp = device.routing?.mpls?.ldp;
        const policies = device.routing?.policies ?? {};
        const named = [ldp, ...Object.values(ldp?.neighbors ?? {})].flatMap((holder) => [holder?.import_policy, holder?.export_policy]);
        const pending = [...new Set(named.filter((policy) => policy !== undefined))];
        const families = RouterOsRouting.ldpFamilies(device);
        const found: string[] = [];

        if (families.includes("ipv6") && !ldp?.prefer_ipv4_transport) {
            const why = `with ipv6 in routing.mpls.ldp.address_families: RouterOS 7.24 then holds LDP sessions through IPv6, as RFC 7552 prefers. In a test, a session to an LSR ID stayed down. Write routing.mpls.ldp.prefer_ipv4_transport: true here and on each LDP router that has a session with this router.`;
            if (ldp?.targets?.length) found.push(`routing.mpls.ldp.targets ${why}`);
            for (const name of Object.keys(device.interfaces?.pseudowire ?? {})) found.push(`interfaces.pseudowire.${name} ${why}`);
        }

        for (const policy of pending) {
            (policies[policy] ?? []).forEach((rule, index) => {
                if (rule.call !== undefined && !pending.includes(rule.call)) pending.push(rule.call);
                const match = RouterOsRouting.onRoutes(rule) ? rule.if : undefined;
                const where = `routing.policies.${policy}[${index}].if`;
                const prefix = match?.prefix;
                const family = prefix && Address.family(Address.host(prefix));
                if (prefix && family && families.includes(family) && !prefix.endsWith(`/${Address.bits(family)}`))
                    found.push(
                        `${where}.prefix ${prefix} in an LDP policy: A RouterOS label filter also matches the longer prefixes in this prefix. Write a prefix set, because it also matches them.`
                    );
                if (prefix && match.prefix_set)
                    found.push(
                        `${where} with prefix and prefix_set in an LDP policy: A RouterOS label filter matches only one prefix. Remove one of the two keys.`
                    );
                if (match?.prefix_length)
                    found.push(
                        `${where}.prefix_length in an LDP policy: A RouterOS label filter matches only a prefix. Remove prefix_length.`
                    );
                const set = match?.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
                if (set && "source" in set)
                    found.push(
                        `${where}.prefix_set ${match!.prefix_set} in an LDP policy: The set comes from a registry, and each of its prefixes must have a label filter. Write the prefixes.`
                    );
            });
        }
        return found;
    }

    static onRoutes(rule: PolicyRule): rule is RouteRule {
        return rule.call === undefined && rule.communities === undefined;
    }

    private static familySuffix(family: Family): string {
        return family === "ipv4" ? "V4" : "V6";
    }

    private static communityPattern(patterns: readonly string[]): string {
        const each = patterns.map((pattern) => pattern.replace(/\*/g, "[0-9]+"));
        return `^${each.length === 1 ? each[0] : `(${each.join("|")})`}$`;
    }

    private static chainName(policy: string, family: Family): string {
        return `${policy}-${RouterOsRouting.familySuffix(family)}`;
    }

    private static exportChain(settings: NeighborSettings, family: Family): string {
        const policy = settings.export_policy ?? RouterOsRouting.REJECT_ALL;
        return RouterOsRouting.chainName(settings.send_default_route ? `${policy}-${RouterOsRouting.WITH_DEFAULT}` : policy, family);
    }

    private static conditions(rule: RouteRule): string[] {
        const match = rule.if ?? {};
        const tests: string[] = [];
        if (match.prefix) tests.push(`dst==${match.prefix}`);
        if (match.prefix_set) tests.push(`dst in ${match.prefix_set}`);
        if (match.prefix_length?.min !== undefined) tests.push(`dst-len>${match.prefix_length.min - 1}`);
        if (match.prefix_length?.max !== undefined) tests.push(`dst-len<${match.prefix_length.max + 1}`);
        if (match.as_path_length?.min !== undefined) tests.push(`bgp-path-len>${match.as_path_length.min - 1}`);
        if (match.as_path_length?.max !== undefined) tests.push(`bgp-path-len<${match.as_path_length.max + 1}`);
        if (match.as_path_contains !== undefined) tests.push(RouterOsRouting.asPath(match.as_path_contains));
        if (match.first_as !== undefined) tests.push(RouterOsRouting.asPath(match.first_as, "^"));
        if (match.origin_as !== undefined) tests.push(RouterOsRouting.asPath(match.origin_as, "", "$"));
        if (match.rpki) tests.push(`rpki ${match.rpki}`);
        if (match.standard_community) tests.push(RouterOsRouting.communities("bgp-communities", match.standard_community));
        if (match.large_community) tests.push(RouterOsRouting.communities("bgp-large-communities", match.large_community));
        return tests;
    }

    private static asPath(numbers: AsNumbers, before = "", after = ""): string {
        const ranges = Derive.asRanges(numbers);
        const single = ranges.length === 1 && ranges[0]!.min === ranges[0]!.max;
        const set = ranges.map(({ min, max }) => (min === max ? `${min}` : `${min}-${max}`)).join(" ");
        const regexp = `${before}${single ? set : `[${set}]`}${after}`;
        return `bgp-as-path ${regexp.includes(" ") ? `"${regexp}"` : regexp}`;
    }

    private static communities(property: string, values: string | readonly string[]): string {
        const list = [values].flat();
        if (list.some((value) => value.includes("*"))) return `${property} any-regexp "${RouterOsRouting.communityPattern(list)}"`;

        return list.length === 1 ? `${property} includes ${list[0]}` : `${property} any ${list.join(",")}`;
    }

    private static actions(rule: RouteRule, family: Family): string[] {
        const set = rule.set ?? {};
        const steps: string[] = [];
        if (set.local_pref !== undefined) steps.push(`set bgp-local-pref ${set.local_pref}`);
        if (set.med !== undefined) steps.push(`set bgp-med ${set.med}`);
        if (set.prepend !== undefined) steps.push(`set bgp-path-prepend ${set.prepend + 1}`);
        for (const pattern of set.remove_standard_communities ?? []) {
            steps.push(`delete bgp-communities regexp "${RouterOsRouting.communityPattern([pattern])}"`);
        }
        if (set.standard_communities) steps.push(`set bgp-communities ${set.standard_communities.join(",")}`);
        if (set.add_standard_communities) steps.push(`append bgp-communities ${set.add_standard_communities.join(",")}`);

        for (const pattern of set.remove_large_communities ?? []) {
            steps.push(`delete bgp-large-communities regexp "${RouterOsRouting.communityPattern([pattern])}"`);
        }

        if (set.large_communities) steps.push(`set bgp-large-communities ${set.large_communities.join(",")}`);
        if (set.add_large_communities) steps.push(`append bgp-large-communities ${set.add_large_communities.join(",")}`);
        if (set.next_hop && Address.family(set.next_hop) === family) steps.push(`set gw ${set.next_hop}`);
        const preferredSource = set.preferred_source && Address.host(set.preferred_source);
        if (preferredSource && Address.family(preferredSource) === family) steps.push(`set pref-src ${preferredSource}`);
        if (set.blackhole) steps.push("set blackhole yes");
        if (rule.then) steps.push(rule.then);
        return steps;
    }

    private static ruleText(rule: PolicyRule, family: Family): string {
        if (rule.call) return `jump ${RouterOsRouting.chainName(rule.call, family)}`;
        if (!RouterOsRouting.onRoutes(rule)) return "";

        const parts: string[] = [];
        if (rule.if?.rpki) parts.push(`rpki-verify ${RouterOsRouting.RPKI_GROUP}`);

        const tests = RouterOsRouting.conditions(rule);
        const steps = RouterOsRouting.actions(rule, family);
        if (tests.length) parts.push(`if (${tests.join(" && ")})${steps.length ? ` { ${steps.join("; ")} }` : ""}`);
        else parts.push(...steps);
        return parts.join("; ");
    }

    private tables(): void {
        for (const [name, table] of RouterOsSyntax.entries(this.device.routing?.tables)) {
            this.render.add("/routing table", "add fib", { comment: table.description, name });
        }
    }

    private rules(): void {
        for (const rule of this.device.routing?.policy_routing ?? []) {
            const onlyInTable = rule.routing_table !== "main" && (rule.fallback ?? "none") === "none";
            this.render.add("/routing rule", "add", {
                action: onlyInTable ? "lookup-only-in-table" : "lookup",
                comment: rule.description,
                "dst-address": rule.match?.dst,
                interface: rule.match?.in_interface && this.render.name(rule.match.in_interface),
                "src-address": rule.match?.src,
                table: rule.routing_table,
            });
        }
    }

    private staticRoutes(): void {
        for (const route of this.device.routing?.static_routes ?? []) {
            const menu = Address.family(Address.host(route.prefix)) === "ipv4" ? "/ip route" : "/ipv6 route";
            const verb = route.blackhole ? "add blackhole" : "add";
            const nextHop = route.next_hop && Address.host(route.next_hop);
            const out = route.interface && this.render.name(route.interface);
            const through = nextHop && out ? `${nextHop}%${out}` : (nextHop ?? out);
            const gateway = through && route.vrf ? `${through}@${route.vrf}` : through;
            this.render.add(menu, verb, {
                comment: route.description,
                distance: route.distance,
                "dst-address": route.prefix,
                gateway,
                "routing-table": route.vrf ?? Utils.otherTable(route.routing_table),
            });
        }
    }

    private rpki(): void {
        for (const server of this.device.routing?.rpki ?? []) {
            this.render.add("/routing rpki", "add", {
                address: server.address,
                comment: server.description,
                group: RouterOsRouting.RPKI_GROUP,
                port: server.port,
            });
        }
    }

    private bgpInstance(): void {
        const bgp = this.device.routing!.bgp!;
        this.render.add("/routing bgp instance", "add", {
            as: bgp.asn,
            "cluster-id": bgp.cluster_id,
            name: "default",
            "router-id": this.device.routing?.router_id,
        });
    }

    private static roleOf(settings: NeighborSettings, internal: boolean): string {
        if (settings.route_reflector_client) return "ibgp-rr";
        if (settings.role) return RouterOsRouting.ROLES[settings.role];
        return internal ? "ibgp" : "ebgp";
    }

    private settingsOf(neighbor: Neighbor): NeighborSettings {
        const group = neighbor.neighbor_group ? this.device.routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
        return { ...group, ...neighbor };
    }

    private familiesOf(neighbor: Neighbor): readonly Family[] {
        return Derive.unicastFamilies(this.settingsOf(neighbor), neighbor.address);
    }

    private static sessionChain(chain: string | undefined, vpn: boolean): string | undefined {
        if (!vpn) return chain;
        return chain ? `${chain}-${RouterOsRouting.VPN}` : RouterOsRouting.VPN;
    }

    private appliesTo(rule: PolicyRule, family: Family): boolean {
        const match = RouterOsRouting.onRoutes(rule) ? rule.if : undefined;
        if (match?.family && match.family !== family) return false;

        if (match?.prefix && Address.family(Address.host(match.prefix)) !== family) return false;

        if (match?.prefix_set) {
            const set = this.device.routing?.prefix_sets?.[match.prefix_set];
            if (!set) return false;

            const prefixes = RouterOsSyntax.prefixesOf(this.device, match.prefix_set) ?? [];
            const families = "source" in set ? [set.source.family] : prefixes.map((prefix) => Address.family(Address.host(prefix)));
            if (!families.includes(family)) return false;
        }

        return true;
    }

    private policies(): void {
        const bgp = this.device.routing!.bgp!;
        const policies = this.device.routing?.policies ?? {};

        const wanted = new Map<string, Set<Family>>();
        const want = (policy: string, family: Family) => {
            const families = wanted.get(policy) ?? new Set();
            if (families.has(family)) return;

            families.add(family);
            wanted.set(policy, families);
            for (const rule of policies[policy] ?? []) if (rule.call && this.appliesTo(rule, family)) want(rule.call, family);
        };

        let rejectAllNeeded = false;
        const withDefault = new Map<string, Set<Family>>();

        for (const neighbor of Object.values(bgp.neighbors ?? {})) {
            const settings = this.settingsOf(neighbor);

            for (const family of this.familiesOf(neighbor)) {
                for (const policy of [settings.import_policy, settings.export_policy]) {
                    if (policy) want(policy, family);
                    else rejectAllNeeded = true;
                }

                if (settings.send_default_route) {
                    const policy = settings.export_policy ?? RouterOsRouting.REJECT_ALL;
                    withDefault.set(policy, (withDefault.get(policy) ?? new Set()).add(family));
                }
            }
        }

        const vrfs = Object.values(this.device.routing?.vrfs ?? {});
        const unique = (names: (string | undefined)[]) => [...new Set(names.filter((name) => name !== undefined))].sort();
        const imported = unique([
            ...(this.device.routing?.vrf_imports ?? []).map(({ policy }) => policy),
            ...vrfs.map((vrf) => vrf?.export_policy),
        ]);
        const fromVpn = unique(vrfs.map((vrf) => vrf?.import_policy));
        for (const policy of [...imported, ...fromVpn]) for (const family of ["ipv4", "ipv6"] as const) want(policy, family);

        const called = new Set(Object.values(policies).flatMap((rules) => (rules ?? []).flatMap((rule) => (rule.call ? [rule.call] : []))));

        for (const policy of [...wanted.keys()].sort()) {
            for (const family of ["ipv4", "ipv6"] as const) {
                if (!wanted.get(policy)!.has(family)) continue;

                const chain = RouterOsRouting.chainName(policy, family);
                const rules = (policies[policy] ?? []).filter((rule) => this.appliesTo(rule, family));

                for (const rule of rules) {
                    const text = RouterOsRouting.ruleText(rule, family);
                    const comment = RouterOsRouting.onRoutes(rule) ? rule.description : undefined;
                    if (text) this.render.add("/routing filter rule", "add", { chain, comment, rule: text });
                }

                const last = rules.at(-1);
                const decides = last !== undefined && RouterOsRouting.onRoutes(last) && !last.if && last.then !== undefined;
                if (!called.has(policy) && !decides) this.render.add("/routing filter rule", "add", { chain, rule: "reject" });
            }
        }

        if (rejectAllNeeded) {
            for (const family of ["ipv4", "ipv6"] as const)
                this.render.add("/routing filter rule", "add", {
                    chain: RouterOsRouting.chainName(RouterOsRouting.REJECT_ALL, family),
                    rule: "reject",
                });
        }

        for (const policy of [...withDefault.keys()].sort()) {
            for (const family of ["ipv4", "ipv6"] as const) {
                if (!withDefault.get(policy)!.has(family)) continue;

                const chain = RouterOsRouting.chainName(`${policy}-${RouterOsRouting.WITH_DEFAULT}`, family);
                this.render.add("/routing filter rule", "add", { chain, rule: `if (dst==${presets.default_routes[family]}) { accept }` });
                this.render.add("/routing filter rule", "add", { chain, rule: `jump ${RouterOsRouting.chainName(policy, family)}` });
            }
        }

        this.vpnChains();

        const chains = [
            ...imported.map((policy) => ({ chain: `${policy}-${RouterOsRouting.IMPORTED}`, policy, afi: { ipv4: "ipv4", ipv6: "ipv6" } })),
            ...fromVpn.map((policy) => ({ chain: `${policy}-${RouterOsRouting.FROM_VPN}`, policy, afi: { ipv4: "vpnv4", ipv6: "vpnv6" } })),
        ];
        for (const { chain, policy, afi } of chains) {
            for (const family of ["ipv4", "ipv6"] as const)
                this.render.add("/routing filter rule", "add", {
                    chain,
                    rule: `if (afi ${afi[family]}) { jump ${RouterOsRouting.chainName(policy, family)} }`,
                });
            this.render.add("/routing filter rule", "add", { chain, rule: "reject" });
        }
    }

    private vpnChains(): void {
        const chains = new Map<string, { next: string | undefined; families: Set<BgpFamily> }>();
        for (const neighbor of Object.values(this.device.routing!.bgp!.neighbors ?? {})) {
            const settings = this.settingsOf(neighbor);
            const vpn = Derive.vpnFamilies(settings);
            if (!vpn.length) continue;

            const [family] = this.familiesOf(neighbor);
            const own = family && [
                RouterOsRouting.chainName(settings.import_policy ?? RouterOsRouting.REJECT_ALL, family),
                RouterOsRouting.exportChain(settings, family),
            ];
            for (const next of own || [undefined]) {
                const chain = RouterOsRouting.sessionChain(next, true)!;
                const families = chains.get(chain)?.families ?? new Set<BgpFamily>();
                for (const carried of vpn) families.add(carried);
                chains.set(chain, { next, families });
            }
        }

        for (const [chain, { next, families }] of [...chains].sort(([a], [b]) => a.localeCompare(b))) {
            for (const family of RouterOsRouting.VPN_FAMILIES.filter((carried) => families.has(carried)))
                for (const afi of RouterOsRouting.AFI[family].split(","))
                    this.render.add("/routing filter rule", "add", { chain, rule: `if (afi ${afi}) { accept }` });
            this.render.add("/routing filter rule", "add", { chain, rule: next ? `jump ${next}` : "reject" });
        }
    }

    private vrfImports(): void {
        const imports = this.device.routing?.vrf_imports ?? [];
        const asn = this.device.routing!.bgp!.asn;
        const target = (index: number) => `${asn}:${index + 1}`;

        imports.forEach(({ from, to, policy }, index) => {
            this.render.add("/routing bgp vpn", "add", {
                "export.filter-chain": `${policy}-${RouterOsRouting.IMPORTED}`,
                "export.redistribute": RouterOsRouting.EXPORTED,
                "export.route-targets": target(index),
                instance: "default",
                "label-allocation-policy": "per-vrf",
                name: `${from}-to-${to}`,
                "route-distinguisher": target(index),
                vrf: from,
            });
        });

        const tables = [...new Set(imports.map(({ to }) => to))];
        tables.forEach((table, index) => {
            this.render.add("/routing bgp vpn", "add", {
                "import.route-targets": imports.flatMap(({ to }, place) => (to === table ? [target(place)] : [])).join(","),
                instance: "default",
                "label-allocation-policy": "per-vrf",
                name: table,
                "route-distinguisher": target(imports.length + index),
                vrf: table,
            });
        });
    }

    private bgpConnections(): void {
        const bgp = this.device.routing!.bgp!;

        for (const [name, neighbor] of Object.entries(bgp.neighbors ?? {})) {
            const settings = this.settingsOf(neighbor);
            const [family] = this.familiesOf(neighbor);
            const addressFamily = Address.family(neighbor.address);
            const families = settings.address_families ?? [addressFamily];
            const vpn = Derive.vpnFamilies(settings).length > 0;
            const internal = settings.remote_as === bgp.asn;
            const originates = bgp.originated_prefixes?.some((prefix) => Address.family(Address.host(prefix)) === family);
            const role = RouterOsRouting.roleOf(settings, internal);
            const importChain = family && RouterOsRouting.chainName(settings.import_policy ?? RouterOsRouting.REJECT_ALL, family);

            this.render.add("/routing bgp connection", "add", {
                afi:
                    families.length === 1 && families[0] === addressFamily
                        ? undefined
                        : Object.entries(RouterOsRouting.AFI)
                              .filter(([written]) => families.includes(written as BgpFamily))
                              .map(([, afi]) => afi)
                              .join(","),
                as: bgp.asn,
                comment: settings.description,
                connect: settings.passive ? "no" : undefined,
                "hold-time": settings.hold_time ? RouterOsSyntax.duration(settings.hold_time) : undefined,
                "input.filter": RouterOsRouting.sessionChain(importChain, vpn),
                instance: "default",
                [`input.limit-process-routes-${family}`]: family && Derive.prefixLimit(settings)?.limit,
                "keepalive-time": settings.keepalive ? RouterOsSyntax.duration(settings.keepalive) : undefined,
                listen: settings.passive ? "yes" : undefined,
                "local.address": settings.local_address && Address.host(settings.local_address),
                "local.role": role,
                "local.ttl": settings.ttl_security ? RouterOsRouting.GTSM_TTL : undefined,
                multihop: settings.multihop ? "yes" : undefined,
                name,
                "output.default-originate": settings.send_default_route ? "always" : undefined,
                "output.filter-chain": RouterOsRouting.sessionChain(family && RouterOsRouting.exportChain(settings, family), vpn),
                "output.network": family && originates ? RouterOsSyntax.NETWORKS[family] : undefined,
                "remote.address": `${neighbor.address}/${addressFamily === "ipv4" ? 32 : 128}`,
                "remote.as": settings.remote_as,
                "remote.ttl": settings.ttl_security ? RouterOsRouting.GTSM_TTL : undefined,
                "routing-table": settings.vrf ?? Utils.otherTable(settings.routing_table),
                "tcp-md5-key": settings.password && Secrets.marker(settings.password),
                "use-bfd": settings.bfd ? "yes" : undefined,
                vrf: settings.vrf,
            });
        }
    }

    private ospf(): void {
        const ospf = this.device.routing?.ospf;
        if (!ospf) return;

        const teArea = Object.entries(ospf.areas).find(([, area]) => area.traffic_engineering)?.[0];
        for (const family of ospf.address_families ?? ["ipv4"]) {
            const version = family === "ipv4" ? 2 : 3;
            const instance = `ospf-v${version}`;
            const te = family === "ipv4" ? teArea : undefined;
            this.render.add("/routing ospf instance", "add", {
                "mpls-te-address": te && this.device.routing?.mpls?.ldp.lsr_id,
                "mpls-te-area": te,
                name: instance,
                redistribute: ospf.redistribute?.join(","),
                "router-id": this.device.routing?.router_id,
                version,
                vrf: ospf.vrf,
            });

            for (const [areaId, area] of Object.entries(ospf.areas)) {
                this.render.add("/routing ospf area", area.no_summaries ? "add no-summaries" : "add", {
                    "area-id": areaId,
                    "default-cost": area.stub_default_cost,
                    instance,
                    name: `${instance}-${areaId}`,
                    type: area.type,
                });
            }

            for (const [areaId, area] of Object.entries(ospf.areas)) {
                for (const range of area.ranges ?? []) {
                    if (Address.family(range.prefix) !== family) continue;
                    this.render.add("/routing ospf area range", "add", {
                        advertise: range.advertise ? "yes" : "no",
                        area: `${instance}-${areaId}`,
                        cost: range.cost,
                        prefix: Address.prefixOf(range.prefix),
                    });
                }
            }

            for (const [areaId, area] of Object.entries(ospf.areas))
                for (const [iface, settings] of Object.entries(area.interfaces))
                    this.ospfTemplate(`${instance}-${areaId}`, iface, settings ?? {});

            for (const [areaId, area] of Object.entries(ospf.areas))
                for (const link of area.virtual_links ?? [])
                    this.render.add("/routing ospf interface", "add", {
                        area: `${instance}-${areaId}`,
                        type: "virtual-link",
                        "vlink-neighbor-id": link.router_id,
                        "vlink-transit-area": `${instance}-${link.transit_area_id}`,
                    });
        }
    }

    private ospfTemplate(areaName: string, iface: string, settings: OspfInterface): void {
        const name = this.render.name(iface);
        const verb = settings.passive ? "add passive" : "add";
        const authentication = settings.authentication;
        this.render.add("/routing ospf interface-template", verb, {
            area: areaName,
            auth: authentication && RouterOsRouting.OSPF_AUTH[authentication.algorithm],
            "auth-id": authentication?.key_id,
            "auth-key": authentication && Secrets.marker(authentication.key),
            cost: settings.cost,
            "dead-interval": settings.dead_interval && RouterOsSyntax.duration(settings.dead_interval),
            "hello-interval": settings.hello_interval && RouterOsSyntax.duration(settings.hello_interval),
            interfaces: name,
            priority: settings.priority,
            type: settings.network && RouterOsRouting.OSPF_NETWORK[settings.network],
            "use-bfd": settings.bfd ? "yes" : undefined,
        });

        for (const neighbor of settings.neighbors ?? [])
            this.render.add("/routing ospf static-neighbor", "add", { address: `${neighbor}%${name}`, area: areaName });
    }

    private isis(): void {
        const isis = this.device.routing?.isis;
        if (!isis) return;

        const groups = isis.net.split(".");
        this.render.add("/routing isis instance", "add", {
            afi: isis.address_families.map((family) => (family === "ipv4" ? "ip" : "ipv6")).join(","),
            areas: groups.slice(0, -4).join("."),
            "metric-type": "wide",
            name: RouterOsRouting.ISIS_INSTANCE,
            "system-id": groups.slice(-4, -1).join("."),
        });

        const levels = RouterOsRouting.ISIS_LEVELS[isis.level_capability];
        for (const [iface, settings] of Object.entries(isis.interfaces)) {
            const ptp = settings?.network === "point-to-point";
            const verb = ["add", settings?.passive && "passive", ptp && "ptp"].filter(Boolean).join(" ");
            const metrics = levels.map((level) => [`${ptp ? "ptp" : "bcast"}.${level}.metric`, settings?.metric]);
            this.render.add("/routing isis interface-template", verb, {
                instance: RouterOsRouting.ISIS_INSTANCE,
                interfaces: this.render.name(iface),
                levels: levels.join(","),
                ...Object.fromEntries(metrics),
            });
        }
    }

    private vpns(): void {
        for (const [vrf, settings] of RouterOsSyntax.entries(this.device.routing?.vrfs)) {
            const distinguisher = settings.route_distinguisher;
            if (distinguisher === undefined) continue;

            const exported = settings.route_targets?.export ?? [];
            const imported = settings.route_targets?.import ?? [];
            const { export_policy: exportPolicy, import_policy: importPolicy } = settings;
            this.render.add("/routing bgp vpn", "add", {
                "export.filter-chain": exportPolicy && `${exportPolicy}-${RouterOsRouting.IMPORTED}`,
                "export.redistribute": exported.length ? RouterOsRouting.EXPORTED : undefined,
                "export.route-targets": exported.length ? exported.join(",") : undefined,
                "import.filter-chain": importPolicy && `${importPolicy}-${RouterOsRouting.FROM_VPN}`,
                "import.route-targets": imported.length ? imported.join(",") : undefined,
                instance: "default",
                "label-allocation-policy": "per-prefix",
                name: vrf,
                "route-distinguisher": distinguisher,
                vrf,
            });
        }
    }

    private mpls(): void {
        const ldp = this.device.routing?.mpls?.ldp;
        if (!ldp) return;

        const families = RouterOsRouting.ldpFamilies(this.device);
        const interfaces = ldp.interfaces.map((iface) => this.render.name(iface));
        for (const iface of interfaces) this.render.add("/mpls interface", "add", { interface: iface });
        this.render.add("/mpls ldp", "add", {
            afi: families.map((family) => RouterOsRouting.AFI[family]).join(","),
            "lsr-id": ldp.lsr_id,
            "preferred-afi": ldp.prefer_ipv4_transport && families.includes("ipv6") ? RouterOsRouting.AFI.ipv4 : undefined,
            "transport-addresses": [ldp.lsr_id, families.includes("ipv6") ? ldp.ipv6_transport_address : undefined]
                .filter((address) => address !== undefined)
                .join(","),
        });
        for (const iface of interfaces) this.render.add("/mpls ldp interface", "add", { interface: iface });
        for (const target of ldp.targets ?? []) this.render.add("/mpls ldp neighbor", "add", { "send-targeted": "yes", transport: target });
        const neighbors = Object.entries(ldp.neighbors ?? {});
        for (const [lsrId, neighbor] of neighbors) this.ldpFilters("/mpls ldp accept-filter", "accept", neighbor?.import_policy, lsrId);
        this.ldpFilters("/mpls ldp accept-filter", "accept", ldp.import_policy);
        for (const [lsrId, neighbor] of neighbors)
            this.ldpFilters("/mpls ldp advertise-filter", "advertise", neighbor?.export_policy, lsrId);
        this.ldpFilters("/mpls ldp advertise-filter", "advertise", ldp.export_policy);
    }

    private static ldpFamilies(device: Device): Family[] {
        const written = device.routing?.mpls?.ldp?.address_families ?? ["ipv4"];
        return (["ipv4", "ipv6"] as const).filter((family) => written.includes(family));
    }

    private ldpFilters(menu: string, decision: "accept" | "advertise", policy: string | undefined, neighbor?: string): void {
        if (!policy) return;

        const families = RouterOsRouting.ldpFamilies(this.device);
        const entries = this.ldpEntries(policy, [], families);
        for (const family of families) {
            const every = presets.default_routes[family];
            const last = entries.filter(({ prefix }) => Address.family(Address.host(prefix)) === family).at(-1);
            if (last?.prefix !== every) entries.push({ prefix: every, then: "reject" });
        }
        for (const { prefix, then } of entries)
            this.render.add(menu, "add", { [decision]: RouterOsSyntax.yesNo(then === "accept"), neighbor, prefix });
    }

    private ldpEntries(
        policy: string,
        calling: readonly string[],
        families: readonly Family[]
    ): { prefix: string; then: "accept" | "reject" }[] {
        if (calling.includes(policy)) return [];

        return (this.device.routing?.policies?.[policy] ?? []).flatMap((rule) => {
            if (rule.call !== undefined) return this.ldpEntries(rule.call, [...calling, policy], families);
            if (!RouterOsRouting.onRoutes(rule) || !rule.then) return [];

            const { then } = rule;
            return families
                .filter((family) => this.appliesTo(rule, family))
                .flatMap((family) => {
                    let prefixes: readonly string[] = [presets.default_routes[family]];
                    if (rule.if?.prefix) prefixes = [rule.if.prefix];
                    else if (rule.if?.prefix_set) prefixes = RouterOsSyntax.prefixesOf(this.device, rule.if.prefix_set) ?? [];
                    return prefixes.filter((prefix) => Address.family(Address.host(prefix)) === family).map((prefix) => ({ prefix, then }));
                });
        });
    }

    private bfd(): void {
        const routing = this.device.routing;
        const bgpBfd = Object.values(routing?.bgp?.neighbors ?? {}).filter((neighbor) => this.settingsOf(neighbor).bfd);
        const multihop = bgpBfd.filter((neighbor) => this.settingsOf(neighbor).multihop);
        const ospfWants = Object.values(routing?.ospf?.areas ?? {}).some((area) =>
            Object.values(area.interfaces).some((iface) => iface?.bfd)
        );
        const timers = routing?.bfd;
        const interval = timers ? `${timers.interval}ms` : undefined;
        const timerProperties = { "min-rx": interval, "min-tx": interval, multiplier: timers?.multiplier };

        const directWants = bgpBfd.length > multihop.length || ospfWants;
        if (directWants || (timers && !multihop.length)) {
            this.render.add("/routing bfd configuration", "add", { interfaces: "all", ...timerProperties });
        }

        for (const neighbor of multihop) {
            const length = Address.family(neighbor.address) === "ipv4" ? 32 : 128;
            this.render.add("/routing bfd configuration", "add", { addresses: `${neighbor.address}/${length}`, ...timerProperties });
        }
    }
}
