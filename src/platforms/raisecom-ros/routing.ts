import { Address } from "../../core/address";
import { Catalog } from "../../core/catalog";
import type { Device, Port, Routed } from "../../model";
import { RaisecomRosIsis } from "./isis";
import { RaisecomRosOspf } from "./ospf";

export class RaisecomRosRouting {
    static readonly LOOPBACK = { min: 1, max: 1024 };

    static routes(port: Port): boolean {
        return Boolean(port.addresses?.length);
    }

    static loopbackIds(device: Device): Map<string, number> {
        const ids = new Map<string, number>();
        for (const [name, loopback] of Object.entries(device.interfaces?.loopback ?? {}))
            if (loopback) ids.set(name, RaisecomRosRouting.LOOPBACK.min + ids.size);
        return ids;
    }

    static addressLines(settings: Pick<Routed, "addresses" | "vrf">): string[] {
        const lines = settings.vrf ? [`ip vrf forwarding ${settings.vrf}`] : [];

        for (const entry of settings.addresses ?? []) {
            const address = typeof entry === "string" ? entry : entry.address;
            if (Address.family(address) === "ipv4")
                lines.push(`ip address ${Address.host(address)} ${Address.netmask(Address.split(address).len)}`);
        }

        return lines;
    }

    static layer3(device: Device, name: string, settings: Pick<Routed, "addresses" | "vrf"> & { urpf?: Routed["urpf"] }): string[] {
        const lines = [
            ...RaisecomRosRouting.addressLines(settings),
            ...RaisecomRosOspf.interfaceLines(device, name),
            ...RaisecomRosIsis.interfaceLines(device, name),
        ];
        if (settings.urpf?.ipv4) lines.push(`ip urpf ${settings.urpf.ipv4}`);
        return lines;
    }

    static vrfs(device: Device): string[] {
        return Object.entries(device.routing?.vrfs ?? {}).flatMap(([name, vrf]) => (vrf ? [`ip vrf ${name}`, "!"] : []));
    }

    static loopbacks(device: Device): string[] {
        const ids = RaisecomRosRouting.loopbackIds(device);

        return Object.entries(device.interfaces?.loopback ?? {}).flatMap(([name, loopback]) =>
            loopback ? [`interface loopback ${ids.get(name)}`, ...RaisecomRosRouting.layer3(device, name, loopback), "!"] : []
        );
    }

    static routeInterface(device: Device, name: string): string | undefined {
        if (device.interfaces?.ethernet?.[name]) return Catalog.spell(device.platform, device.model, name);

        const vlan = device.interfaces?.vlan_interface?.[name]?.vlan;
        const id = vlan === undefined ? undefined : device.switching?.vlans?.[vlan]?.id;
        return id === undefined ? undefined : `vlan ${id}`;
    }

    static bfdSessions(device: Device): Map<string, { id: number; vlan: string }> {
        const sessions = new Map<string, { id: number; vlan: string }>();

        for (const route of device.routing?.static_routes ?? []) {
            const nextHop = route.next_hop;
            if (!route.bfd || !nextHop || sessions.has(nextHop)) continue;

            const holder = Object.values(device.interfaces?.vlan_interface ?? {}).find((iface) =>
                (iface?.addresses ?? []).some((entry) => {
                    const address = typeof entry === "string" ? entry : entry.address;
                    return Address.family(address) === "ipv4" && Address.contains(Address.prefixOf(address), nextHop);
                })
            );

            if (holder) sessions.set(nextHop, { id: sessions.size + 1, vlan: holder.vlan });
        }

        return sessions;
    }

    static staticRoutes(device: Device): string[] {
        const sessions = RaisecomRosRouting.bfdSessions(device);
        const lines: string[] = [];

        for (const route of device.routing?.static_routes ?? []) {
            const { addr, len } = Address.split(route.prefix);
            if (Address.family(addr) !== "ipv4") continue;

            const destination = `ip route ${route.vrf ? `vrf ${route.vrf} ` : ""}${addr} ${Address.netmask(len)}`;
            if (route.blackhole) lines.push(`${destination} null 0`);
            if (!route.next_hop) continue;

            const iface = route.interface ? RaisecomRosRouting.routeInterface(device, route.interface) : undefined;
            const session = route.bfd ? sessions.get(route.next_hop) : undefined;
            let line = `${destination} ${route.next_hop}`;
            if (iface) line += ` ${iface}`;
            if (session) line += ` track bfd ${session.id}`;
            lines.push(line);
        }

        return lines;
    }
}
