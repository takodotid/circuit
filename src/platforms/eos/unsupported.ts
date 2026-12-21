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

/** What Circuit doesn't build on EOS: every key outside the few it renders, and values those keys take that EOS can't. */
export class EosUnsupported {
    /** The decimals of a percent EOS keeps. */
    private static readonly PERCENT_DECIMALS = 2;

    private static readonly NOT_BUILT = "which Circuit doesn't build on EOS yet";

    /** The keys the adapter renders, `*` for any name and `[]` for a list's items. A key is refused unless it is here, or a key here is inside it. Circuit reads `link`, `exchange`, and `untrusted` itself. */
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

    /** What a port or a LAG carries, which both render alike: an MTU and addresses when it routes, its VLANs, spanning tree, storm control, and MAC limit when it switches. */
    private static carried(kind: "ethernet" | "lag"): string[] {
        const stp = ["", ".edge", ".cost", ".priority", ".bpdu_guard", ".guard"].map((key) => `stp${key}`);
        const storm = ["broadcast", "multicast", "unknown_unicast"].map((key) => `storm_control.${key}`);
        return ["mtu", "addresses", "access_vlan", "trunk_vlans", "native_vlan", "mac_limit", ...stp, ...storm].map(
            (key) => `interfaces.${kind}.*.${key}`
        );
    }

    /** What routes on a port, a LAG, or a VLAN interface beside its addresses: its VRF, uRPF, router advertisements, and VRRP. */
    private static routed(kind: "ethernet" | "lag" | "vlan_interface"): string[] {
        const ra = ["interval", "lifetime", "dns_servers", "dns_search_list", "managed", "other_config"].map((key) => `ipv6_ra.${key}`);
        const prefixes = ["prefix", "valid_lifetime", "preferred_lifetime", "disable_autoconfiguration"].map(
            (key) => `ipv6_ra.prefixes[].${key}`
        );
        const vrrp = ["id", "address", "priority", "preempt", "interval"].map((key) => `vrrp[].${key}`);
        return ["vrf", "urpf.ipv4", "urpf.ipv6", "ipv6_ra", ...ra, ...prefixes, ...vrrp].map((key) => `interfaces.${kind}.*.${key}`);
    }

    /** The groups of a device that configure it. Its other keys say what it is and how Circuit reaches it. */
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

    /** What a LAG's member can't hold for itself: its block holds its description, speed, LLDP, and LAG, and the LAG carries the rest. */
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

    /** The interfaces whose description the render writes. */
    private static readonly DESCRIBED = ["ethernet", "lag", "loopback", "vlan_interface", "gre"] as const;

    /** The speeds each class of port takes without a breakout: a QSFP100 cage runs 100G or 40G on its four lanes, an SFP+ cage 10G or 1G. */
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

    /** Text the render writes as typed, by where it is written: descriptions, the SNMP contact and location, and the names of DHCP subnets and probes. */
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

    /** A `?` anywhere in a line opens the CLI's help, and the line goes on without it (TRAPS.md), so the text the switch keeps is not the text written. A line break ends the line. */
    private static typed(device: Device): string[] {
        const found = EosUnsupported.texts(device).flatMap(([where, text]) =>
            text !== undefined && /[?\r\n]/.test(text)
                ? [
                      `${where}, a "?" or a line break, which the EOS CLI takes as help or as the end of the line: write it on one line without "?"`,
                  ]
                : []
        );

        // A banner's lines are typed too, and no switch has been shown one with a `?`.
        if (device.system?.banner?.includes("?"))
            found.push('system.banner, a "?", which the EOS CLI may take as help: write it without one');
        return found;
    }

    /** Refuses each key `value` holds that the adapter doesn't render, by the path a refusal names: `firewall.nat.source[0].to_port`. */
    private static walk(value: unknown, shape: Shape, pattern: string, named: string, found: string[]): void {
        if (!value || typeof value !== "object" || shape === 0) return;

        if (Array.isArray(value)) {
            // A list met where the shape is a map is a list of such maps.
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
            else if (!EosUnsupported.RENDERED.has(at)) found.push(`${where}, ${EosUnsupported.NOT_BUILT}`);
        }
    }

    /** Values of rendered keys that EOS can't take, or that Circuit doesn't build there yet. */
    private static values(device: Device): string[] {
        const found: string[] = [];
        const { system, switching } = device;

        if (system?.banner?.split("\n").includes(EosRender.BANNER_END))
            found.push(`system.banner, a line of its own that is ${EosRender.BANNER_END} ends a banner on EOS: write it otherwise`);

        if (switching?.stp?.mode === "stp") found.push("switching.stp.mode stp, EOS runs RSTP or MSTP: write rstp, which talks to STP");

        // Without switching.stp, spanning tree is off, but EOS keeps its factory MSTP, and no switch has printed it turned off.
        const switched = Derive.switchedHolders(device).find(({ settings }) => EosNames.isSwitched(settings));
        if (!switching?.stp && switched)
            found.push(
                `switching.stp, absent while ${switched.where} switches: that means spanning tree is off, which Circuit doesn't build on EOS yet. Write stp: {} to keep EOS's own MSTP, or stp: { mode: "rstp" }`
            );

        // A LAG in the list stands for its member ports: LLDP runs on ports.
        const lldp = switching?.lldp;
        const lags = device.interfaces?.lag ?? {};
        for (const name of lldp === true || lldp === undefined ? [] : lldp.interfaces)
            if (!device.interfaces?.ethernet?.[name] && !lags[name])
                found.push(`switching.lldp.interfaces, ${name} is no port or LAG: EOS runs LLDP on ports`);

        for (const [name, lag] of Object.entries(lags)) {
            if (lag?.mode === "round_robin") found.push(`interfaces.lag.${name}.mode round_robin, EOS sends each flow over one member`);
            if (lag?.mtu !== undefined && EosNames.isSwitched(lag))
                found.push(`interfaces.lag.${name}.mtu, an IP MTU, which a switched LAG has none of`);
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
                    if (port[key] !== undefined) found.push(`${where}.${key}, the management port only routes`);
            } else {
                if (port.speed && !EosUnsupported.SPEEDS[kind]?.includes(port.speed))
                    found.push(
                        `${where}.speed ${port.speed}, this port runs ${EosUnsupported.SPEEDS[kind]!.join(" or ")} without a breakout`
                    );
                if (port.mtu !== undefined && EosNames.isSwitched(port))
                    found.push(`${where}.mtu, an IP MTU, which a switched port has none of`);
            }

            // The checks of every platform name a member's own addresses, VLANs, guards, and trust.
            const lag = port.in_lag;
            const guarded = typeof port.stp === "object" && (port.stp.bpdu_guard || port.stp.guard);
            for (const key of EosUnsupported.MEMBER_KEYS)
                if (lag !== undefined && port[key] !== undefined && !(key === "stp" && guarded))
                    found.push(`${where}.${key}, ${name} is in LAG ${lag}, which carries it on EOS: write it on the LAG`);
        }

        // EOS keeps a percent to two decimals: 0.125 prints as 0.13.
        for (const { where, settings } of Derive.switchedHolders(device))
            for (const [kind, threshold] of Object.entries(settings.storm_control ?? {}))
                if (
                    threshold &&
                    "percent" in threshold &&
                    (String(threshold.percent).split(".")[1]?.length ?? 0) > EosUnsupported.PERCENT_DECIMALS
                )
                    found.push(
                        `${where}.storm_control.${kind} ${threshold.percent}, EOS keeps ${EosUnsupported.PERCENT_DECIMALS} decimals of a percent: write ${threshold.percent.toFixed(EosUnsupported.PERCENT_DECIMALS)}`
                    );

        for (const { where, settings } of Derive.holders(device)) {
            if (settings.addresses?.some((entry) => typeof entry !== "string")) found.push(`${where}.addresses, an address with a peer`);
            const ra = settings.ipv6_ra;
            (typeof ra === "object" ? (ra.prefixes ?? []) : []).forEach((prefix, index) => {
                if ((prefix.valid_lifetime === undefined) !== (prefix.preferred_lifetime === undefined))
                    found.push(`${where}.ipv6_ra.prefixes[${index}], EOS takes both valid_lifetime and preferred_lifetime, or neither`);
            });
        }

        // Option 82 is one setting for every relay on EOS.
        const relays = Object.entries(device.services?.dhcp_relay ?? {});
        if (new Set(relays.map(([, relay]) => relay?.relay_agent_information === true)).size > 1)
            found.push("services.dhcp_relay, EOS adds Option 82 on every relay or on none: give each the same relay_agent_information");
        for (const [name, relay] of relays) {
            if (!relay) continue;
            const where = `services.dhcp_relay.${name}.interface`;
            const member = device.interfaces?.ethernet?.[relay.interface]?.in_lag;
            if (member !== undefined) found.push(`${where}, ${relay.interface} is in LAG ${member}, which routes for it: write ${member}`);
            if (device.interfaces?.gre?.[relay.interface])
                found.push(
                    `${where}, ${relay.interface} is a GRE tunnel, and Circuit doesn't build a relay there on EOS yet: write a routed port, a LAG, or a VLAN interface`
                );

            const switching = device.interfaces?.ethernet?.[relay.interface] ?? device.interfaces?.lag?.[relay.interface];
            if (switching && EosNames.isSwitched(switching))
                found.push(`${where}, ${relay.interface} switches: a relay hears requests on a routed port or interface`);
            if (Derive.holders(device).find((holder) => holder.name === relay.interface)?.settings.vrf)
                found.push(`${where}, ${relay.interface} is in a VRF, and Circuit doesn't build a relay there on EOS yet`);
        }

        (device.routing?.static_routes ?? []).forEach((route, index) => {
            const where = `routing.static_routes[${index}]`;
            if (route.next_hop && !route.interface && Address.contains("fe80::/10", Address.host(route.next_hop)))
                found.push(`${where}.next_hop, a link-local next hop needs its interface`);
            if (route.description !== undefined && /\s/.test(route.description))
                found.push(`${where}.description, EOS names a route with one word: write it without spaces`);
        });

        return found;
    }
}
