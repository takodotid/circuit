import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, InterfaceKind, Neighbor, NeighborSettings } from "../../model";
import { EosNames } from "./names";
import { EosTunnels } from "./tunnels";

type Session = {
    where: string;
    address: string;
    own: Neighbor;
    group?: { name: string; where: string; settings: NeighborSettings };
    settings: NeighborSettings;
    vrf: string | undefined;
};

export class EosBgp {
    private static readonly FLAGS = [
        "multihop",
        "ttl_security",
        "route_reflector_client",
        "send_default_route",
        "passive",
        "bfd",
        "graceful_restart",
    ] as const;

    private static readonly REJECT_ALL = "circuit-reject-all";

    private static readonly GTSM_HOPS = 0;

    private static readonly NO_LIMIT = 0;

    private static readonly GRACEFUL_RESTART_TIME = 300;

    private static readonly LIMIT_MAX = 4294967294;
    private static readonly KEEPALIVE_MAX = 3600;
    private static readonly HOLD_MAX = 7200;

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

    static lines(device: Device): string[] {
        const bgp = device.routing?.bgp;
        if (bgp?.asn === undefined) return [];

        const sessions = EosBgp.sessions(device);
        const mainTable = sessions.filter((session) => session.vrf === undefined);
        const groups = new Map<string, NeighborSettings>();
        for (const { group } of mainTable) if (group) groups.set(group.name, group.settings);

        const graceful = mainTable.some((session) => session.settings.graceful_restart);
        const activated = EosBgp.activated(mainTable);
        const evpn = mainTable
            .filter((session) => Derive.carriesEvpn(session.settings))
            .map((session) => `neighbor ${session.address} activate`);
        const deactivated = mainTable
            .filter((session) => Address.family(session.address) === "ipv4" && !EosBgp.carries(session, "ipv4"))
            .map((session) => `no neighbor ${session.address} activate`);
        const v4 = EosBgp.networks(bgp.originated_prefixes, "ipv4");
        const v6 = EosBgp.networks(bgp.originated_prefixes, "ipv6");
        const families = [activated, deactivated, evpn].some((lines) => lines.length > 0);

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

    static refused(device: Device): string[] {
        const found: string[] = [];
        const bgp = device.routing?.bgp;
        if (!bgp) return found;

        if (bgp.asn === undefined) found.push("routing.bgp.asn: The AS number is missing. Write it here or in circuit.ts.");

        for (const [name, group] of Object.entries(bgp.neighbor_groups ?? {}))
            if (group) found.push(...EosBgp.settingGaps(device, `routing.bgp.neighbor_groups.${name}`, group));

        const sessions = EosBgp.sessions(device);
        for (const session of sessions) {
            found.push(...EosBgp.settingGaps(device, session.where, session.own), ...EosBgp.sessionGaps(session));
        }

        const vrf = sessions.find((session) => session.vrf !== undefined)?.vrf;
        if (vrf !== undefined) {
            const reason = `A neighbor is in VRF ${vrf}. EOS accepts this key only for BGP in the default table, and Circuit does not build it for a VRF at this time.`;
            if (bgp.originated_prefixes?.length) found.push(`routing.bgp.originated_prefixes: ${reason}`);
            if (bgp.aggregates?.length) found.push(`routing.bgp.aggregates: ${reason}`);
        }

        return [...new Set(found)];
    }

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

    private static process(device: Device): string[] {
        const bgp = device.routing!.bgp!;
        const lines: string[] = [];

        const routerId = device.routing?.router_id;
        if (routerId !== undefined && Address.family(routerId) === "ipv4") lines.push(`router-id ${Address.canonical(routerId)}`);

        if (bgp.confederation) {
            lines.push(`bgp confederation identifier ${bgp.confederation.identifier}`);
            if (bgp.confederation.member_as.length)
                lines.push(`bgp confederation peers ${EosNames.runs(bgp.confederation.member_as).join(" ")}`);
        }

        if (bgp.cluster_id !== undefined) lines.push(`bgp cluster-id ${bgp.cluster_id}`);
        return lines;
    }

    private static groupLines(device: Device, name: string, group: NeighborSettings): string[] {
        return [`neighbor ${name} peer group`, ...EosBgp.settingLines(device, name, group, group, true)];
    }

    private static sessionLines(device: Device, session: Session): string[] {
        const { address, own, group, settings } = session;
        if (!group) return EosBgp.settingLines(device, address, settings, settings, true);

        const inherited = EosBgp.settingLines(device, address, group.settings, group.settings, false);
        const written = EosBgp.settingLines(device, address, own, settings, false).filter((line) => !inherited.includes(line));
        return [`neighbor ${address} peer group ${group.name}`, ...written];
    }

    private static settingLines(device: Device, id: string, own: NeighborSettings, effective: NeighborSettings, whole: boolean): string[] {
        const neighbor = `neighbor ${id}`;
        const lines: string[] = [];

        if (own.remote_as !== undefined) lines.push(`${neighbor} remote-as ${own.remote_as}`);
        if (own.description !== undefined) lines.push(`${neighbor} description ${own.description}`);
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

        const unicast = effective.address_families?.some((family) => family === "ipv4" || family === "ipv6") ?? true;
        const reject = whole && unicast ? EosBgp.REJECT_ALL : undefined;
        const importPolicy = own.import_policy ?? reject;
        if (importPolicy !== undefined) lines.push(`${neighbor} route-map ${importPolicy} in`);
        const exportPolicy = own.export_policy ?? reject;
        if (exportPolicy !== undefined) lines.push(`${neighbor} route-map ${exportPolicy} out`);

        if (whole) lines.push(`${neighbor} send-community`);
        return lines;
    }

    private static networks(prefixes: readonly string[] | undefined, family: "ipv4" | "ipv6"): string[] {
        return (prefixes ?? [])
            .filter((prefix) => Address.family(prefix) === family)
            .map((prefix) => `network ${Address.prefixOf(prefix)}`);
    }

    private static carries(session: Session, family: "ipv4" | "ipv6"): boolean {
        return (session.settings.address_families ?? [Address.family(session.address)]).includes(family);
    }

    private static activated(sessions: readonly Session[]): string[] {
        return sessions
            .filter((session) => Address.family(session.address) === "ipv6" && EosBgp.carries(session, "ipv6"))
            .map((session) => `neighbor ${session.address} activate`);
    }

    private static vrfs(device: Device, sessions: readonly Session[]): string[] {
        const routerId = device.routing?.router_id;
        const names = [...new Set(sessions.flatMap(({ vrf }) => (vrf === undefined ? [] : [vrf])))];

        return names.flatMap((name) => {
            const own = sessions.filter(({ vrf }) => vrf === name);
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

    private static block(header: string, body: readonly string[]): string[] {
        return [header, ...body.map((line) => `${EosNames.INDENT}${line}`)];
    }

    private static sourceInterface(device: Device, local: string): string | undefined {
        const wanted = Address.canonical(Address.host(local));
        const holder = Derive.holders(device).find(
            ({ kind, settings }) =>
                EosBgp.SOURCES.includes(kind) &&
                (settings.addresses ?? []).some((entry) => typeof entry === "string" && Address.canonical(Address.host(entry)) === wanted)
        );

        return holder && EosNames.of(device, holder.name);
    }

    private static settingGaps(device: Device, where: string, settings: NeighborSettings): string[] {
        const found: string[] = [];

        if (settings.role !== undefined)
            found.push(
                `${where}.role ${settings.role}: EOS has no BGP roles (RFC 9234). Remove role, and prevent route leaks with import_policy and export_policy.`
            );

        if (settings.routing_table !== undefined && settings.routing_table !== "main")
            found.push(
                `${where}.routing_table ${settings.routing_table}: EOS routes in VRFs, not in tables. Write vrf with a VRF of routing.vrfs.`
            );

        for (const family of settings.address_families ?? [])
            if (family !== "ipv4" && family !== "ipv6" && family !== "l2vpn-evpn")
                found.push(`${where}.address_families ${family}: Circuit does not build VPN routes on EOS at this time. Remove ${family}.`);

        const limit = Derive.prefixLimit(settings);
        if (limit?.restart_after !== undefined)
            found.push(
                `${where}.max_prefixes: At its route limit, EOS keeps a session closed until \`clear ip bgp\`. Arista does not tell if a restart timer opens it again. Write a number, or \`warn_only: true\`.`
            );
        if (limit && (limit.limit < 1 || limit.limit > EosBgp.LIMIT_MAX))
            found.push(
                `${where}.max_prefixes ${limit.limit}: EOS accepts 1 to ${EosBgp.LIMIT_MAX} routes, and 0 removes the limit. Write a number in that range, or remove max_prefixes.`
            );

        if (settings.keepalive !== undefined && settings.keepalive > EosBgp.KEEPALIVE_MAX)
            found.push(`${where}.keepalive ${settings.keepalive}: EOS accepts 0 to ${EosBgp.KEEPALIVE_MAX} seconds.`);
        if (settings.hold_time !== undefined && settings.hold_time > EosBgp.HOLD_MAX)
            found.push(`${where}.hold_time ${settings.hold_time}: EOS accepts 0, or 3 to ${EosBgp.HOLD_MAX} seconds.`);

        if (settings.local_address !== undefined && EosBgp.sourceInterface(device, settings.local_address) === undefined)
            found.push(
                `${where}.local_address ${settings.local_address}: No port or interface of this device has this address. EOS uses an interface as the source of a session. Write the address of an interface.`
            );

        return found;
    }

    private static sessionGaps(session: Session): string[] {
        const { where, group, own, settings } = session;
        const found: string[] = [];

        const at = (key: keyof NeighborSettings) => (own[key] !== undefined || !group ? `${where}.${key}` : `${group.where}.${key}`);

        if (session.address.includes("%"))
            found.push(
                `${where}.address ${own.address}: The address has a scope. EOS writes the interface differently, and Circuit does not build that at this time.`
            );

        if (session.vrf !== undefined && Derive.carriesEvpn(settings))
            found.push(
                `${at("address_families")} l2vpn-evpn: The session is in VRF ${session.vrf}. EOS sends EVPN routes only in the default table. Remove l2vpn-evpn, or remove vrf.`
            );

        const family = Address.family(session.address);
        for (const other of settings.address_families ?? [])
            if ((other === "ipv4" || other === "ipv6") && other !== family)
                found.push(
                    `${at("address_families")} ${other}: A session to an ${family} address needs an ${other} next hop for ${other} routes. Circuit has no key for this. Write a session for each family.`
                );

        const { keepalive, hold_time: hold } = settings;
        if ((keepalive === undefined) !== (hold === undefined))
            found.push(
                `${at(keepalive === undefined ? "hold_time" : "keepalive")}: EOS sets the two timers in one line. Write keepalive and hold_time.`
            );

        if (settings.bfd && settings.multihop)
            found.push(
                `${at("bfd")}: Circuit does not build BFD on a multihop session on EOS at this time. Remove bfd, or remove multihop.`
            );

        for (const key of EosBgp.FLAGS) {
            if (own[key] === false && group?.settings[key] === true)
                found.push(
                    `${where}.${key} false: The group ${group.name} has true. EOS keeps the setting of a group, and Circuit does not build an override at this time. Remove ${key} from the group, and write it on the neighbors that need it.`
                );
        }

        return found;
    }
}
