// BGP on Arista EOS, in one `router bgp` block. A neighbor group that a neighbor in the main table uses is a peer group, and a VRF's neighbors are in its `vrf` block. EVPN needs the multi-agent routing model.

import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, InterfaceKind, Neighbor, NeighborSettings } from "../../model";
import { EosNames } from "./names";
import { EosTunnels } from "./tunnels";

/** A BGP session with the settings its neighbor group gives it beneath its own. */
type Session = {
    /** Where the neighbor is written: `routing.bgp.neighbors.hurricane-electric`. */
    where: string;
    /** The neighbor's address, in one spelling. */
    address: string;
    own: Neighbor;
    /** The neighbor group, when the config has it. */
    group?: { name: string; where: string; settings: NeighborSettings };
    settings: NeighborSettings;
    vrf: string | undefined;
};

export class EosBgp {
    /** The settings of a neighbor or of a group that are flags. */
    private static readonly FLAGS = [
        "multihop",
        "ttl_security",
        "route_reflector_client",
        "send_default_route",
        "passive",
        "bfd",
        "graceful_restart",
    ] as const;

    /** The route map of a session that states no policy: it denies every route, so the session learns or announces nothing. EOS permits every route when a session has no route map. */
    private static readonly REJECT_ALL = "circuit-reject-all";

    /** GTSM (RFC 5082) with no hop between: EOS drops a packet whose TTL is below 255 minus this, so only TTL 255 arrives. */
    private static readonly GTSM_HOPS = 0;

    /** A route limit of 0 turns the limit off. Without it, EOS closes a session at 256000 routes, which a full table passes. */
    private static readonly NO_LIMIT = 0;

    /** The router-wide restart time at its default, which EOS prints once a neighbor restarts gracefully. */
    private static readonly GRACEFUL_RESTART_TIME = 300;

    /** The most routes a limit takes, and the most seconds between keepalives and of hold time. */
    private static readonly LIMIT_MAX = 4294967294;
    private static readonly KEEPALIVE_MAX = 3600;
    private static readonly HOLD_MAX = 7200;

    /** The ports and interfaces EOS can take as the source of a session, and that the adapter renders. */
    private static readonly SOURCES: readonly ("ethernet" | InterfaceKind)[] = ["ethernet", "lag", "loopback", "vlan_interface"];

    private static readonly SETTINGS = [
        "remote_as",
        "description",
        "local_address",
        "import_policy",
        "export_policy",
        "role",
        "multihop",
        "ttl_security",
        "route_reflector_client",
        "send_default_route",
        "password",
        "max_prefixes",
        "hold_time",
        "keepalive",
        "address_families",
        "passive",
        "bfd",
        "graceful_restart",
        "routing_table",
        "vrf",
    ] as const;

    /** Key patterns this file renders, as `EosUnsupported.RENDERED` takes them. `communities` of a neighbor is for whoever renders the policies' `communities` rules. */
    static readonly RENDERED: readonly string[] = [
        "routing.router_id",
        "routing.bgp.asn",
        "routing.bgp.confederation.identifier",
        "routing.bgp.confederation.member_as",
        "routing.bgp.cluster_id",
        "routing.bgp.originated_prefixes",
        "routing.bgp.aggregates[].prefix",
        "routing.bgp.aggregates[].summary_only",
        "routing.bgp.neighbors.*.address",
        "routing.bgp.neighbors.*.neighbor_group",
        ...["neighbor_groups", "neighbors"].flatMap((kind) => EosBgp.SETTINGS.map((key) => `routing.bgp.${kind}.*.${key}`)),
    ];

    /** The block, with the route map of the sessions that have no policy before it. Nothing without `routing.bgp.asn`, which `refused` names. */
    static lines(device: Device): string[] {
        const bgp = device.routing?.bgp;
        if (!bgp || bgp.asn === undefined) return [];

        const sessions = EosBgp.sessions(device);
        const mainTable = sessions.filter((session) => session.vrf === undefined);
        const groups = new Map<string, NeighborSettings>();
        for (const { group } of mainTable) if (group) groups.set(group.name, group.settings);

        const graceful = mainTable.some((session) => session.settings.graceful_restart);
        const activated = EosBgp.activated(mainTable);
        const evpn = mainTable
            .filter((session) => Derive.carriesEvpn(session.settings))
            .map((session) => `neighbor ${session.address} activate`);
        // EOS activates every IPv4 neighbor for IPv4 routes, so a session that carries no IPv4 routes is told not to.
        const deactivated = mainTable
            .filter((session) => Address.family(session.address) === "ipv4" && !EosBgp.carries(session, "ipv4"))
            .map((session) => `no neighbor ${session.address} activate`);
        const v4 = EosBgp.networks(bgp.originated_prefixes, "ipv4");
        const v6 = EosBgp.networks(bgp.originated_prefixes, "ipv6");
        // EOS prints a network inside its family's block once there is an IPv4 or IPv6 block, and at the top otherwise (TRAPS.md). A session that carries no IPv4 routes opens the IPv4 block.
        const families = activated.length > 0 || deactivated.length > 0;

        const body = [
            ...EosBgp.process(device),
            ...(graceful ? [`graceful-restart restart-time ${EosBgp.GRACEFUL_RESTART_TIME}`] : []),
            ...[...groups].flatMap(([name, settings]) => EosBgp.groupLines(device, name, settings)),
            ...mainTable.flatMap((session) => EosBgp.sessionLines(device, session)),
            ...(families ? [] : [...v4, ...v6]),
            ...(bgp.aggregates ?? []).map(
                ({ prefix, summary_only }) => `aggregate-address ${Address.prefixOf(prefix)}${summary_only ? " summary-only" : ""}`
            ),
            ...EosTunnels.bgpLines(device),
            ...(evpn.length ? EosBgp.block("address-family evpn", evpn) : []),
            ...(deactivated.length || (families && v4.length)
                ? EosBgp.block("address-family ipv4", [...deactivated, ...(families ? v4 : [])])
                : []),
            ...(activated.length || (families && v6.length) ? EosBgp.block("address-family ipv6", [...activated, ...v6]) : []),
            ...EosBgp.vrfs(device, sessions),
        ];

        const rejects = body.some((line) => line.includes(` route-map ${EosBgp.REJECT_ALL} `));
        return [...(rejects ? [`route-map ${EosBgp.REJECT_ALL} deny 10`] : []), ...EosBgp.block(`router bgp ${bgp.asn}`, body)];
    }

    /** Values of keys in `RENDERED` that EOS can't take, or that are not built. */
    static refused(device: Device): string[] {
        const found: string[] = [];
        const bgp = device.routing?.bgp;
        if (!bgp) return found;

        if (bgp.asn === undefined) found.push("routing.bgp.asn, absent: write it here or in circuit.ts");

        for (const [name, group] of Object.entries(bgp.neighbor_groups ?? {}))
            if (group) found.push(...EosBgp.settingGaps(device, `routing.bgp.neighbor_groups.${name}`, group));

        const sessions = EosBgp.sessions(device);
        for (const session of sessions) {
            found.push(...EosBgp.settingGaps(device, session.where, session.own), ...EosBgp.sessionGaps(session));
        }

        // `network` and `aggregate-address` are in the default table's BGP only.
        const vrf = sessions.find((session) => session.vrf !== undefined)?.vrf;
        if (vrf !== undefined) {
            const reason = `with a neighbor in VRF ${vrf}: EOS takes them in the default table's BGP only, and Circuit doesn't build them for a VRF yet`;
            if (bgp.originated_prefixes?.length) found.push(`routing.bgp.originated_prefixes, ${reason}`);
            if (bgp.aggregates?.length) found.push(`routing.bgp.aggregates, ${reason}`);
        }

        return [...new Set(found)];
    }

    /** Each neighbor, with the settings of its group beneath its own. */
    private static sessions(device: Device): Session[] {
        const bgp = device.routing?.bgp;

        return Object.entries(bgp?.neighbors ?? {}).flatMap(([name, own]): Session[] => {
            if (!own) return [];

            const groupName = own.neighbor_group;
            const groupSettings = groupName === undefined ? undefined : bgp?.neighbor_groups?.[groupName];
            const settings: NeighborSettings = { ...groupSettings, ...own };
            const group =
                groupName !== undefined && groupSettings
                    ? { name: groupName, where: `routing.bgp.neighbor_groups.${groupName}`, settings: groupSettings }
                    : undefined;

            return [
                {
                    where: `routing.bgp.neighbors.${name}`,
                    address: Address.canonical(own.address),
                    own,
                    group,
                    settings,
                    vrf: settings.vrf,
                },
            ];
        });
    }

    /** `router-id`, the confederation, and the cluster ID. */
    private static process(device: Device): string[] {
        const bgp = device.routing!.bgp!;
        const lines: string[] = [];

        const routerId = device.routing?.router_id;
        if (routerId !== undefined && Address.family(routerId) === "ipv4") lines.push(`router-id ${Address.canonical(routerId)}`);

        if (bgp.confederation) {
            lines.push(`bgp confederation identifier ${bgp.confederation.identifier}`);
            if (bgp.confederation.member_as.length)
                lines.push(`bgp confederation peers ${EosBgp.runs(bgp.confederation.member_as).join(" ")}`);
        }

        if (bgp.cluster_id !== undefined) lines.push(`bgp cluster-id ${bgp.cluster_id}`);
        return lines;
    }

    /** AS numbers in order, each run of consecutive ones as a range, as EOS prints them: 65002, 65003, and 65005 are `65002-65003 65005`. */
    private static runs(numbers: readonly number[]): string[] {
        const sorted = [...new Set(numbers)].sort((a, b) => a - b);
        const runs: string[] = [];
        for (let first = 0; first < sorted.length;) {
            let last = first;
            while (last + 1 < sorted.length && sorted[last + 1] === sorted[last]! + 1) last++;
            runs.push(first === last ? `${sorted[first]}` : `${sorted[first]}-${sorted[last]}`);
            first = last + 1;
        }
        return runs;
    }

    /** A peer group: its own settings, each session of it takes unless it states its own. Without a policy, a group denies every route. */
    private static groupLines(device: Device, name: string, group: NeighborSettings): string[] {
        return [`neighbor ${name} peer group`, ...EosBgp.settingLines(device, name, group, group, true)];
    }

    /** A session's lines. A member of a group names it, and writes only what differs from the group; any other session is written whole. */
    private static sessionLines(device: Device, session: Session): string[] {
        const { address, own, group, settings } = session;
        if (!group) return EosBgp.settingLines(device, address, settings, settings, true);

        const inherited = EosBgp.settingLines(device, address, group.settings, group.settings, false);
        const written = EosBgp.settingLines(device, address, own, settings, false).filter((line) => !inherited.includes(line));
        return [`neighbor ${address} peer group ${group.name}`, ...written];
    }

    /**
     * The lines of the settings in `own`, for a neighbor address or a group name. `effective` is what the session ends up with, which the timers need: they are one line for two settings. `whole` also writes what the session holds when it states nothing: no limit on routes, a route map that rejects every route, and communities sent.
     */
    private static settingLines(device: Device, id: string, own: NeighborSettings, effective: NeighborSettings, whole: boolean): string[] {
        const neighbor = `neighbor ${id}`;
        const lines: string[] = [];

        if (own.remote_as !== undefined) lines.push(`${neighbor} remote-as ${own.remote_as}`);
        if (own.description !== undefined) lines.push(`${neighbor} description ${own.description}`);
        // The password goes in clear and prints as a type 7 cipher.
        if (own.password) lines.push(`${neighbor} password 0 ${Secrets.marker(own.password)}`);

        const source = own.local_address === undefined ? undefined : EosBgp.sourceInterface(device, own.local_address);
        if (source) lines.push(`${neighbor} update-source ${source}`);

        if (own.multihop) lines.push(`${neighbor} ebgp-multihop`);
        if (own.ttl_security) lines.push(`${neighbor} ttl maximum-hops ${EosBgp.GTSM_HOPS}`);

        const timed = own.keepalive !== undefined || own.hold_time !== undefined;
        if (timed && effective.keepalive !== undefined && effective.hold_time !== undefined)
            lines.push(`${neighbor} timers ${effective.keepalive} ${effective.hold_time}`);

        if (own.passive) lines.push(`${neighbor} passive`);
        if (own.bfd) lines.push(`${neighbor} bfd`);
        if (own.send_default_route) lines.push(`${neighbor} default-originate`);
        if (own.route_reflector_client) lines.push(`${neighbor} route-reflector-client`);
        if (own.graceful_restart) lines.push(`${neighbor} graceful-restart`);

        const limit = Derive.prefixLimit(own);
        if (limit) lines.push(`${neighbor} maximum-routes ${limit.limit}${limit.warn_only ? " warning-only" : ""}`);
        else if (whole) lines.push(`${neighbor} maximum-routes ${EosBgp.NO_LIMIT}`);

        // A session of EVPN alone takes routes by their route targets, and a route map that denies all would deny those too.
        const unicast = effective.address_families?.some((family) => family === "ipv4" || family === "ipv6") ?? true;
        const reject = whole && unicast ? EosBgp.REJECT_ALL : undefined;
        const importPolicy = own.import_policy ?? reject;
        if (importPolicy !== undefined) lines.push(`${neighbor} route-map ${importPolicy} in`);
        const exportPolicy = own.export_policy ?? reject;
        if (exportPolicy !== undefined) lines.push(`${neighbor} route-map ${exportPolicy} out`);

        // Policies set communities, and EOS sends none unless told to.
        if (whole) lines.push(`${neighbor} send-community`);
        return lines;
    }

    /** The `network` lines of the prefixes in one family: a prefix with host bits is stored without them. */
    private static networks(prefixes: readonly string[] | undefined, family: "ipv4" | "ipv6"): string[] {
        return (prefixes ?? [])
            .filter((prefix) => Address.family(prefix) === family)
            .map((prefix) => `network ${Address.prefixOf(prefix)}`);
    }

    /** Whether the session carries a family's routes: the family of its address when it says none. */
    private static carries(session: Session, family: "ipv4" | "ipv6"): boolean {
        return (session.settings.address_families ?? [Address.family(session.address)]).includes(family);
    }

    /** EOS activates IPv4 sessions by default, and IPv6 ones one by one. */
    private static activated(sessions: readonly Session[]): string[] {
        return sessions
            .filter((session) => Address.family(session.address) === "ipv6" && EosBgp.carries(session, "ipv6"))
            .map((session) => `neighbor ${session.address} activate`);
    }

    /** A `vrf` block for each VRF that has neighbors. A VRF's neighbors are written whole: a peer group of the default table isn't theirs. */
    private static vrfs(device: Device, sessions: readonly Session[]): string[] {
        const routerId = device.routing?.router_id;
        const names = [...new Set(sessions.flatMap(({ vrf }) => (vrf === undefined ? [] : [vrf])))];

        return names.flatMap((name) => {
            const own = sessions.filter(({ vrf }) => vrf === name);
            // A VRF takes the address of one of its own interfaces as router ID otherwise, and none when it has no IPv4 address.
            const id = routerId !== undefined && Address.family(routerId) === "ipv4" ? [`router-id ${Address.canonical(routerId)}`] : [];
            const lines = own.flatMap((session) => EosBgp.settingLines(device, session.address, session.settings, session.settings, true));
            const activated = EosBgp.activated(own);
            return EosBgp.block(`vrf ${name}`, [
                ...id,
                ...lines,
                ...(activated.length ? EosBgp.block("address-family ipv6", activated) : []),
            ]);
        });
    }

    /** The lines under a header, one level deeper. */
    private static block(header: string, body: readonly string[]): string[] {
        return [header, ...body.map((line) => `${EosNames.INDENT}${line}`)];
    }

    /** The interface that holds the address, as EOS names it: `update-source` takes an interface, not an address. */
    private static sourceInterface(device: Device, local: string): string | undefined {
        const wanted = Address.canonical(Address.host(local));
        const holder = Derive.holders(device).find(
            ({ kind, settings }) =>
                EosBgp.SOURCES.includes(kind) &&
                (settings.addresses ?? []).some((entry) => typeof entry === "string" && Address.canonical(Address.host(entry)) === wanted)
        );

        return holder && EosNames.of(device, holder.name);
    }

    /** What EOS can't take in the settings written at `where`, a neighbor or a group. */
    private static settingGaps(device: Device, where: string, settings: NeighborSettings): string[] {
        const found: string[] = [];

        if (settings.role !== undefined)
            found.push(
                `${where}.role ${settings.role}, EOS has no BGP roles (RFC 9234): remove role, and keep a route leak out in the import_policy and export_policy`
            );

        if (settings.routing_table !== undefined && settings.routing_table !== "main")
            found.push(
                `${where}.routing_table ${settings.routing_table}, EOS routes in VRFs, not in tables: write vrf with a VRF of routing.vrfs`
            );

        for (const family of settings.address_families ?? [])
            if (family !== "ipv4" && family !== "ipv6" && family !== "l2vpn-evpn")
                found.push(`${where}.address_families ${family}, VPN routes are not built on EOS yet: remove ${family}`);

        const limit = Derive.prefixLimit(settings);
        if (limit?.restart_after !== undefined)
            found.push(
                `${where}.max_prefixes, EOS keeps a session closed on its route limit until \`clear ip bgp\`, and Arista doesn't say that a restart timer opens it again: write a number, or warn_only: true`
            );
        if (limit && (limit.limit < 1 || limit.limit > EosBgp.LIMIT_MAX))
            found.push(
                `${where}.max_prefixes ${limit.limit}, EOS takes 1 to ${EosBgp.LIMIT_MAX} routes, and 0 turns the limit off: write a number in that range, or remove max_prefixes`
            );

        if (settings.keepalive !== undefined && settings.keepalive > EosBgp.KEEPALIVE_MAX)
            found.push(`${where}.keepalive ${settings.keepalive}, EOS takes 0 to ${EosBgp.KEEPALIVE_MAX} seconds`);
        if (settings.hold_time !== undefined && settings.hold_time > EosBgp.HOLD_MAX)
            found.push(`${where}.hold_time ${settings.hold_time}, EOS takes 0 or 3 to ${EosBgp.HOLD_MAX} seconds`);

        if (settings.local_address !== undefined && EosBgp.sourceInterface(device, settings.local_address) === undefined)
            found.push(
                `${where}.local_address ${settings.local_address}, no port or interface of this device holds it: EOS takes an interface as the source of a session, so write an address of one`
            );

        return found;
    }

    /** What EOS can't take in a neighbor with its group's settings together. */
    private static sessionGaps(session: Session): string[] {
        const { where, group, own, settings } = session;
        const found: string[] = [];

        // Where a setting is written, a neighbor's or its group's, so a refusal names the line to change.
        const at = (key: keyof NeighborSettings) => (own[key] !== undefined || !group ? `${where}.${key}` : `${group.where}.${key}`);

        if (session.address.includes("%"))
            found.push(`${where}.address ${own.address}, with a scope: EOS names the interface in another way, not built yet`);

        if (session.vrf !== undefined && Derive.carriesEvpn(settings))
            found.push(
                `${at("address_families")} l2vpn-evpn, in VRF ${session.vrf}: EOS carries EVPN routes in the default table's BGP only`
            );

        const family = Address.family(session.address);
        for (const other of settings.address_families ?? [])
            if ((other === "ipv4" || other === "ipv6") && other !== family)
                found.push(
                    `${at("address_families")} ${other}, a session to an ${family} address carries ${other} routes only with a next hop of ${other}, which Circuit has no key for: write a session for each family`
                );

        const { keepalive, hold_time: hold } = settings;
        if ((keepalive === undefined) !== (hold === undefined))
            found.push(
                `${at(keepalive === undefined ? "hold_time" : "keepalive")}, EOS sets both timers in one line: write keepalive and hold_time`
            );

        if (settings.bfd && settings.multihop)
            found.push(`${at("bfd")}, BFD on a multihop session is not built on EOS yet: remove bfd, or remove multihop`);

        for (const key of EosBgp.FLAGS) {
            if (own[key] === false && group?.settings[key] === true)
                found.push(
                    `${where}.${key} false, its group ${group.name} writes true: EOS keeps what a group sets, and an override is not built yet. Remove ${key} from the group, and write it on the neighbors that need it`
                );
        }

        return found;
    }
}
