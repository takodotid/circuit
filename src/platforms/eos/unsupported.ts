import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { DEVICE } from "../../config/keys";
import type { Shape } from "../../config/keys";
import type { Device } from "../../model";
import { EosBgp } from "./bgp";
import { EosIgp } from "./igp";
import { EosNames } from "./names";
import { EosPolicies } from "./policies";
import { EosRender } from "./render";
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
        "system.dns.servers",
        "system.ntp.servers",
        "system.users.*.role",
        "system.users.*.password",
        "management.allow",
        "management.ssh.allow",
        "management.ssh.port",
        "management.ssh.auth_timeout",
        "monitoring.snmp.community",
        "monitoring.snmp.contact",
        "monitoring.snmp.location",
        "monitoring.syslog[].address",
        "monitoring.syslog[].port",
        "monitoring.syslog[].level",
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
            ...EosIgp.refused(device),
            ...EosBgp.refused(device),
            ...EosPolicies.refused(device),
            ...EosTunnels.refused(device),
        ];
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
        const { system, monitoring, switching } = device;

        // EOS's `network-operator` runs every EXEC command, `reload` and `clear` too, and sees the configuration's secrets: it is not `read-only`.
        for (const [name, user] of Object.entries(system?.users ?? {})) {
            if (user && user.role !== "admin")
                found.push(
                    `system.users.${name}.role ${user.role}, ${EosUnsupported.NOT_BUILT}: EOS's own roles are admin or run every EXEC command`
                );
        }

        if (system?.banner?.split("\n").includes(EosRender.BANNER_END))
            found.push(`system.banner, a line of its own that is ${EosRender.BANNER_END} ends a banner on EOS: write it otherwise`);

        const levels = new Set((monitoring?.syslog ?? []).map((collector) => collector.level));
        if (levels.size > 1) found.push("monitoring.syslog, EOS sends every collector the same levels: give each the same `level`");

        const snmp = monitoring?.snmp;
        if (snmp && EosRender.sources(device, undefined))
            found.push(
                "monitoring.snmp, with management.allow: EOS limits a community to one family's sources, so Circuit doesn't build it yet"
            );

        if (switching?.stp?.mode === "stp") found.push("switching.stp.mode stp, EOS runs RSTP or MSTP: write rstp, which talks to STP");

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
            const switching = device.interfaces?.ethernet?.[relay.interface] ?? device.interfaces?.lag?.[relay.interface];
            if (switching && EosNames.isSwitched(switching))
                found.push(
                    `services.dhcp_relay.${name}.interface, ${relay.interface} switches: a relay hears requests on a routed port or interface`
                );
            if (Derive.holders(device).find((holder) => holder.name === relay.interface)?.settings.vrf)
                found.push(
                    `services.dhcp_relay.${name}.interface, ${relay.interface} is in a VRF: a relay there is ${EosUnsupported.NOT_BUILT}`
                );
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
