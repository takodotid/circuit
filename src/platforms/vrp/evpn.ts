import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";
import { LineDiff } from "../line-diff";
import type { Dialect } from "../line-diff";
import { VrpBgp } from "./bgp";

export class VrpEvpn {
    private static readonly MAX_VNI = 16_000_000;

    private static readonly NVE = "interface Nve1";

    static lines(device: Device): string[] {
        const segments = Derive.evpnVxlans(device);
        if (!segments.length) return [];

        const lines = ["evpn-overlay enable", "#"];
        for (const [, segment] of segments) {
            const vlan = device.switching?.vlans?.[segment.access_vlan];
            const { route_distinguisher: distinguisher, route_targets: targets } = segment.evpn;
            lines.push(
                `bridge-domain ${segment.vni}`,
                ...(segment.description ? [` description ${segment.description}`] : []),
                ...(vlan ? [` l2 binding vlan ${vlan.id}`] : []),
                ` vxlan vni ${segment.vni}`,
                " evpn",
                `  route-distinguisher ${distinguisher}`,
                ...(targets.export ?? []).map((target) => `  vpn-target ${target} export-extcommunity`),
                ...(targets.import ?? []).map((target) => `  vpn-target ${target} import-extcommunity`),
                "#"
            );
        }
        return lines;
    }

    static nve(device: Device): string[] {
        const segments = Derive.evpnVxlans(device);
        if (!segments.length) return [];

        const source = Address.host(segments[0]![1].local_address);
        return [
            VrpEvpn.NVE,
            ` source ${source}`,
            ...segments.map(([, segment]) => ` vni ${segment.vni} head-end peer-list protocol bgp`),
            "#",
        ];
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        for (const [name, segment] of Derive.evpnVxlans(device)) {
            const where = `interfaces.vxlan.${name}`;
            if (segment.vni > VrpEvpn.MAX_VNI)
                found.push(`${where}.vni ${segment.vni}: The maximum on the switch is ${VrpEvpn.MAX_VNI}. Write a smaller number.`);
            if (segment.port !== undefined) found.push(`${where}.port: Circuit cannot do this on VRP at this time. Remove port.`);
            if (segment.mac !== undefined) found.push(`${where}.mac: The switch sets the MAC address of the NVE interface. Remove mac.`);
            const local = Address.host(segment.local_address);
            if (Address.family(local) === "ipv6")
                found.push(`${where}.local_address, an IPv6 address: Circuit cannot do this on VRP at this time. Write an IPv4 address.`);
            else if (!VrpBgp.interfaceOf(device, local, false))
                found.push(
                    `${where}.local_address ${local}: No VLAN interface or loopback of the device has this address. Write an address of one of them.`
                );
            const vlanInterface = Object.entries(device.interfaces?.vlan_interface ?? {}).find(
                ([, iface]) => iface?.vlan === segment.access_vlan
            );
            if (vlanInterface)
                found.push(
                    `interfaces.vlan_interface.${vlanInterface[0]}, on the VLAN of ${where}: Circuit cannot route a VLAN of a bridge domain on VRP at this time. Remove the VLAN interface.`
                );
        }
        return found;
    }

    static problems(desired: string, current: string, dialect: Dialect): string[] {
        const distinguishers = (text: string) =>
            new Map(
                LineDiff.entries(text, dialect).flatMap(({ path, line }) =>
                    path[1] === "evpn" && line.startsWith("route-distinguisher ") ? [[path[0]!, line] as [string, string]] : []
                )
            );
        const had = distinguishers(current);
        return [...distinguishers(desired)]
            .filter(([domain, line]) => had.has(domain) && had.get(domain) !== line)
            .map(
                ([domain]) =>
                    `The route distinguisher of ${domain} changes, and the switch accepts a new one only after you remove the previous one. Remove the segment and apply. Then add the segment and apply again.`
            );
    }
}
