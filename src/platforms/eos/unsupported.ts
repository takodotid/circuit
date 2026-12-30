import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { DEVICE } from "../../config/keys";
import type { Shape } from "../../config/keys";
import type { Device } from "../../model";
import { EosAccess } from "./access";
import { EosAcls } from "./acls";
import { EosBgp } from "./bgp";
import { EosDhcpServer } from "./dhcp-server";
import { EosIgp } from "./igp";
import { EosMonitoring } from "./monitoring";
import { EosNames } from "./names";
import { EosPolicies } from "./policies";
import { EosQos } from "./qos";
import { EosRender } from "./render";
import { EosSwitching } from "./switching";
import { EosTunnels } from "./tunnels";

type ShapeMap = Readonly<Record<string, Shape>>;

export class EosUnsupported {
    private static readonly PERCENT_DECIMALS = 2;

    private static readonly NOT_BUILT = "Circuit does not build this on EOS at this time.";

    private static readonly RENDERED = new Set([
        "system.timezone",
        "system.banner",
        "switching.vlans.*.id",
        "switching.vlans.*.untrusted",
        "switching.stp.mode",
        "switching.stp.priority",
        "switching.lldp",
        ...EosUnsupported.carried("ethernet"),
        ...EosUnsupported.routed("ethernet"),
        ...["description", "speed", "in_lag", "lldp", "link", "exchange"].map((key) => `interfaces.ethernet.*.${key}`),
        ...EosUnsupported.carried("lag"),
        ...EosUnsupported.routed("lag"),
        ...["description", "mode", "id"].map((key) => `interfaces.lag.*.${key}`),
        ...["description", "addresses", "vrf"].map((key) => `interfaces.loopback.*.${key}`),
        ...EosUnsupported.routed("vlan_interface"),
        ...["vlan", "description", "mtu", "addresses"].map((key) => `interfaces.vlan_interface.*.${key}`),
        "routing.vrfs.*.description",
        ...["prefix", "next_hop", "interface", "blackhole", "distance", "vrf", "description"].map(
            (key) => `routing.static_routes[].${key}`
        ),
        ...["interface", "servers", "relay_agent_information"].map((key) => `services.dhcp_relay.*.${key}`),
        ...EosIgp.RENDERED,
        ...EosBgp.RENDERED,
        ...EosPolicies.RENDERED,
        ...EosAccess.RENDERED,
        ...EosMonitoring.RENDERED,
        ...EosDhcpServer.RENDERED,
        ...EosQos.RENDERED,
        ...EosSwitching.RENDERED,
        ...EosAcls.RENDERED,
        ...EosAcls.REFUSED_KEYS,
        ...EosTunnels.RENDERED,
    ]);

    private static carried(kind: "ethernet" | "lag"): string[] {
        const stp = ["", ".edge", ".cost", ".priority", ".bpdu_guard", ".guard"].map((key) => `stp${key}`);
        const storm = ["broadcast", "multicast", "unknown_unicast"].map((key) => `storm_control.${key}`);
        return ["mtu", "addresses", "access_vlan", "trunk_vlans", "native_vlan", "mac_limit", ...stp, ...storm].map(
            (key) => `interfaces.${kind}.*.${key}`
        );
    }

    private static routed(kind: "ethernet" | "lag" | "vlan_interface"): string[] {
        const ra = ["interval", "lifetime", "dns_servers", "dns_search_list", "managed", "other_config"].map((key) => `ipv6_ra.${key}`);
        const prefixes = ["prefix", "valid_lifetime", "preferred_lifetime", "disable_autoconfiguration"].map(
            (key) => `ipv6_ra.prefixes[].${key}`
        );
        const vrrp = ["id", "address", "priority", "preempt", "interval"].map((key) => `vrrp[].${key}`);
        return ["vrf", "urpf.ipv4", "urpf.ipv6", "ipv6_ra", ...ra, ...prefixes, ...vrrp].map((key) => `interfaces.${kind}.*.${key}`);
    }

    private static readonly GROUPS = [
        "system",
        "management",
        "monitoring",
        "interfaces",
        "switching",
        "services",
        "routing",
        "firewall",
        "qos",
    ];

    private static readonly MEMBER_KEYS = [
        "mtu",
        "stp",
        "storm_control",
        "mac_limit",
        "vrf",
        "urpf",
        "ipv6_ra",
        "vrrp",
        "bound_to",
        "vlan_translation",
    ] as const;

    private static readonly DESCRIBED = ["ethernet", "lag", "loopback", "vlan_interface", "gre"] as const;

    private static readonly SPEEDS: Readonly<Record<string, readonly string[]>> = { "100g": ["100g", "40g"], "10g": ["10g", "1g"] };

    static of(device: Device): string[] {
        const found: string[] = [];
        for (const group of EosUnsupported.GROUPS) {
            const value = (device as Record<string, unknown>)[group];
            if (value !== undefined) EosUnsupported.walk(value, (DEVICE as ShapeMap)[group]!, group, group, found);
        }

        return [
            ...found,
            ...EosUnsupported.values(device),
            ...EosUnsupported.typed(device),
            ...EosIgp.refused(device),
            ...EosBgp.refused(device),
            ...EosPolicies.refused(device),
            ...EosAccess.refused(device),
            ...EosMonitoring.refused(device),
            ...EosDhcpServer.refused(device),
            ...EosQos.refused(device),
            ...EosSwitching.refused(device),
            ...EosAcls.refused(device),
            ...EosTunnels.refused(device),
        ];
    }

    private static texts(device: Device): [string, string | undefined][] {
        const { interfaces, routing, monitoring, services } = device;
        const described = (where: string, items: Readonly<Record<string, { description?: string } | undefined>> | undefined) =>
            Object.entries(items ?? {}).map(([name, item]): [string, string | undefined] => [
                `${where}.${name}.description`,
                item?.description,
            ]);
        const named = (where: string, items: object | undefined) =>
            Object.keys(items ?? {}).map((name): [string, string] => [`${where}.${name}`, name]);

        return [
            ...EosUnsupported.DESCRIBED.flatMap((kind) => described(`interfaces.${kind}`, interfaces?.[kind])),
            ...described("routing.vrfs", routing?.vrfs),
            ...described("routing.bgp.neighbor_groups", routing?.bgp?.neighbor_groups),
            ...described("routing.bgp.neighbors", routing?.bgp?.neighbors),
            ...(routing?.static_routes ?? []).map((route, index): [string, string | undefined] => [
                `routing.static_routes[${index}].description`,
                route.description,
            ]),
            ["monitoring.snmp.contact", monitoring?.snmp?.contact],
            ["monitoring.snmp.location", monitoring?.snmp?.location],
            ...named("monitoring.probes", monitoring?.probes),
            ...named("services.dhcp_server", services?.dhcp_server),
            ...named("services.dhcpv6_server", services?.dhcpv6_server),
        ];
    }

    private static typed(device: Device): string[] {
        const found = EosUnsupported.texts(device).flatMap(([where, text]) =>
            text !== undefined && /[?\r\n]/.test(text)
                ? [`${where}: The EOS CLI reads a "?" as help, and a line break as the end of the line. Write it on one line without "?".`]
                : []
        );

        if (device.system?.banner?.includes("?")) found.push('system.banner: The EOS CLI can read a "?" as help. Write it without "?".');
        return found;
    }

    private static walk(value: unknown, shape: Shape, pattern: string, named: string, found: string[]): void {
        if (!value || typeof value !== "object" || shape === 0) return;

        if (Array.isArray(value)) {
            const item: Shape = Array.isArray(shape) ? (shape as readonly [Shape])[0] : shape;
            value.forEach((entry, index) => EosUnsupported.walk(entry, item, `${pattern}[]`, `${named}[${index}]`, found));
            return;
        }

        const map = shape as ShapeMap;
        const anyName = Object.hasOwn(map, "*");

        for (const [key, inner] of Object.entries(value)) {
            if (inner === undefined) continue;

            const at = `${pattern}.${anyName ? "*" : key}`;
            const where = `${named}.${key}`;
            const deeper = [...EosUnsupported.RENDERED].some((path) => path.startsWith(`${at}.`) || path.startsWith(`${at}[]`));

            if (deeper) EosUnsupported.walk(inner, map[anyName ? "*" : key]!, at, where, found);
            else if (!EosUnsupported.RENDERED.has(at)) found.push(`${where}: ${EosUnsupported.NOT_BUILT}`);
        }
    }

    private static values(device: Device): string[] {
        const found: string[] = [];
        const { system, switching } = device;

        if (system?.banner?.split("\n").includes(EosRender.BANNER_END))
            found.push(
                `system.banner: On EOS, a line that contains only ${EosRender.BANNER_END} is the end of a banner. Write a different line.`
            );

        if (switching?.stp?.mode === "stp")
            found.push("switching.stp.mode stp: EOS runs RSTP or MSTP. Write rstp, which can also connect to a switch that runs STP.");

        const switched = Derive.switchedHolders(device).find(({ settings }) => EosNames.isSwitched(settings));
        if (!switching?.stp && switched)
            found.push(
                `switching.stp: The key is missing, but ${switched.where} switches. Without the key, spanning tree is off, and Circuit does not build that on EOS at this time. Write stp: {} to keep the MSTP of EOS, or stp: { mode: "rstp" }.`
            );

        const lldp = switching?.lldp;
        const lags = device.interfaces?.lag ?? {};
        for (const name of lldp === true || lldp === undefined ? [] : lldp.interfaces)
            if (!device.interfaces?.ethernet?.[name] && !lags[name])
                found.push(`switching.lldp.interfaces: ${name} is not a port or LAG. EOS runs LLDP on ports only.`);

        for (const [name, lag] of Object.entries(lags)) {
            if (lag?.mode === "round_robin")
                found.push(`interfaces.lag.${name}.mode round_robin: EOS sends each flow through one member. Write a different mode.`);
            if (lag?.mtu !== undefined && EosNames.isSwitched(lag))
                found.push(`interfaces.lag.${name}.mtu: This is an IP MTU, and a LAG that switches has none. Remove it.`);
        }

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const kind = name.split("-")[0]!;

            if (EosNames.isManagement(name)) {
                for (const key of [
                    "mtu",
                    "speed",
                    "access_vlan",
                    "trunk_vlans",
                    "native_vlan",
                    "in_lag",
                    "stp",
                    "storm_control",
                    "mac_limit",
                ] as const)
                    if (port[key] !== undefined) found.push(`${where}.${key}: The management port only routes packets. Remove it.`);
            } else {
                if (port.speed && !EosUnsupported.SPEEDS[kind]?.includes(port.speed))
                    found.push(
                        `${where}.speed ${port.speed}: This port runs ${EosUnsupported.SPEEDS[kind]!.join(" or ")} without a breakout.`
                    );
                if (port.mtu !== undefined && EosNames.isSwitched(port))
                    found.push(`${where}.mtu: This is an IP MTU, and a port that switches has none. Remove it.`);
            }

            const lag = port.in_lag;
            const guarded = typeof port.stp === "object" && (port.stp.bpdu_guard || port.stp.guard);
            for (const key of EosUnsupported.MEMBER_KEYS)
                if (lag !== undefined && port[key] !== undefined && !(key === "stp" && guarded))
                    found.push(`${where}.${key}: ${name} is in LAG ${lag}, and on EOS the LAG has this setting. Write it on the LAG.`);
        }

        for (const { where, settings } of Derive.switchedHolders(device))
            for (const [kind, threshold] of Object.entries(settings.storm_control ?? {}))
                if (
                    threshold &&
                    "percent" in threshold &&
                    (String(threshold.percent).split(".")[1]?.length ?? 0) > EosUnsupported.PERCENT_DECIMALS
                )
                    found.push(
                        `${where}.storm_control.${kind} ${threshold.percent}: EOS keeps ${EosUnsupported.PERCENT_DECIMALS} decimals of a percent. Write ${threshold.percent.toFixed(EosUnsupported.PERCENT_DECIMALS)}.`
                    );

        for (const { where, settings } of Derive.holders(device)) {
            if (settings.addresses?.some((entry) => typeof entry !== "string"))
                found.push(`${where}.addresses: Circuit does not build an address with a peer on EOS at this time.`);
            const ra = settings.ipv6_ra;
            (typeof ra === "object" ? (ra.prefixes ?? []) : []).forEach((prefix, index) => {
                if ((prefix.valid_lifetime === undefined) !== (prefix.preferred_lifetime === undefined))
                    found.push(
                        `${where}.ipv6_ra.prefixes[${index}]: EOS accepts valid_lifetime and preferred_lifetime together only. Write the two, or remove the two.`
                    );
            });
        }

        const relays = Object.entries(device.services?.dhcp_relay ?? {});
        if (new Set(relays.map(([, relay]) => relay?.relay_agent_information === true)).size > 1)
            found.push(
                "services.dhcp_relay: EOS adds Option 82 on all relays or on none. Write the same relay_agent_information for each relay."
            );
        for (const [name, relay] of relays) {
            if (!relay) continue;
            const where = `services.dhcp_relay.${name}.interface`;
            const member = device.interfaces?.ethernet?.[relay.interface]?.in_lag;
            if (member !== undefined)
                found.push(`${where}: ${relay.interface} is in LAG ${member}, and the LAG routes for it. Write ${member}.`);
            if (device.interfaces?.gre?.[relay.interface])
                found.push(
                    `${where}: ${relay.interface} is a GRE tunnel, and Circuit does not build a relay there on EOS at this time. Write a port that routes, a LAG, or a VLAN interface.`
                );

            const switching = device.interfaces?.ethernet?.[relay.interface] ?? device.interfaces?.lag?.[relay.interface];
            if (switching && EosNames.isSwitched(switching))
                found.push(`${where}: ${relay.interface} switches. A relay gets requests only on a port or interface that routes.`);
            if (Derive.holders(device).find((holder) => holder.name === relay.interface)?.settings.vrf)
                found.push(`${where}: ${relay.interface} is in a VRF, and Circuit does not build a relay there on EOS at this time.`);
        }

        (device.routing?.static_routes ?? []).forEach((route, index) => {
            const where = `routing.static_routes[${index}]`;
            if (route.next_hop && !route.interface && Address.contains("fe80::/10", Address.host(route.next_hop)))
                found.push(`${where}.next_hop: This is a link-local address. Write the interface of the route.`);
            if (route.description !== undefined && /\s/.test(route.description))
                found.push(`${where}.description: EOS gives a route a name of one word. Write it without spaces.`);
        });

        return found;
    }
}
