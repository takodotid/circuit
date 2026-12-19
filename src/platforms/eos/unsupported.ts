import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { DEVICE } from "../../config/keys";
import type { Shape } from "../../config/keys";
import type { Device } from "../../model";
import { EosRender } from "./render";

type ShapeMap = Readonly<Record<string, Shape>>;

/** What Circuit doesn't build on EOS: every key outside the few it renders, and values those keys take that EOS can't. */
export class EosUnsupported {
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
        ...["description", "mtu", "speed", "access_vlan", "trunk_vlans", "native_vlan", "addresses", "link", "exchange"].map(
            (key) => `interfaces.ethernet.*.${key}`
        ),
        "interfaces.loopback.*.description",
        "interfaces.loopback.*.addresses",
        ...["vlan", "description", "mtu", "addresses"].map((key) => `interfaces.vlan_interface.*.${key}`),
        ...["prefix", "next_hop", "blackhole", "distance"].map((key) => `routing.static_routes[].${key}`),
    ]);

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

        return [...found, ...EosUnsupported.values(device)];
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
        if (switching?.lldp !== undefined && switching.lldp !== true) found.push(`switching.lldp.interfaces, ${EosUnsupported.NOT_BUILT}`);

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const kind = name.split("-")[0]!;

            if (EosRender.isManagement(name)) {
                for (const key of ["mtu", "speed", "access_vlan", "trunk_vlans", "native_vlan"] as const)
                    if (port[key] !== undefined) found.push(`${where}.${key}, the management port only routes`);
            } else {
                if (port.speed && !EosUnsupported.SPEEDS[kind]?.includes(port.speed))
                    found.push(
                        `${where}.speed ${port.speed}, this port runs ${EosUnsupported.SPEEDS[kind]!.join(" or ")} without a breakout`
                    );
                if (port.mtu !== undefined && EosRender.isSwitched(port))
                    found.push(`${where}.mtu, an IP MTU, which a switched port has none of`);
            }
        }

        for (const { where, settings } of Derive.holders(device))
            if (settings.addresses?.some((entry) => typeof entry !== "string")) found.push(`${where}.addresses, an address with a peer`);

        (device.routing?.static_routes ?? []).forEach((route, index) => {
            if (route.next_hop && Address.contains("fe80::/10", Address.host(route.next_hop)))
                found.push(
                    `routing.static_routes[${index}].next_hop, a link-local next hop needs its interface, ${EosUnsupported.NOT_BUILT}`
                );
        });

        return found;
    }
}
