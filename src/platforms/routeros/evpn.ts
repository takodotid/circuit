import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsVlanTags } from "./vlan-tags";

export class RouterOsEvpn {
    static readonly PORT = 4789;

    static vxlans(render: RouterOsRender, device: Device): void {
        for (const [name, vxlan] of Derive.evpnVxlans(device)) {
            render.add("/interface vxlan", "add", {
                bridge: RouterOsVlanTags.BRIDGE,
                "bridge-pvid": render.vlanId(vxlan.access_vlan),
                comment: vxlan.description,
                learning: "no",
                "local-address": Address.host(vxlan.local_address),
                "mac-address": vxlan.mac?.toUpperCase(),
                name,
                port: vxlan.port !== undefined && vxlan.port !== RouterOsEvpn.PORT ? vxlan.port : undefined,
                vni: vxlan.vni,
            });
        }
    }

    static instances(render: RouterOsRender, device: Device): void {
        for (const [name, vxlan] of Derive.evpnVxlans(device)) {
            const targets = vxlan.evpn.route_targets;
            render.add("/routing bgp evpn", "add", {
                "export.route-targets": targets.export?.length ? targets.export.join(",") : undefined,
                "import.route-targets": targets.import?.length ? targets.import.join(",") : undefined,
                instance: "default",
                name,
                rd: vxlan.evpn.route_distinguisher,
                vni: vxlan.vni,
            });
        }
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const segments = Derive.evpnVxlans(device);
        const targets = new Map<string, string>();

        for (const [name, vxlan] of segments) {
            const at = `interfaces.vxlan.${name}`;
            const local = Address.host(vxlan.local_address);
            if (Address.isValid(local) && Address.family(local) === "ipv6")
                found.push(`${at}.local_address ${local}: An IPv6 VTEP in EVPN was not tested on RouterOS. Write an IPv4 address.`);
            if (device.switching?.vlans?.[vxlan.access_vlan]?.private_vlan)
                found.push(
                    `${at}.access_vlan ${vxlan.access_vlan}: Circuit does not build EVPN for a private VLAN. Use a VLAN without private_vlan.`
                );
            if (RouterOsVlanTags.tpid(device))
                found.push(`${at}: EVPN was not tested on a bridge with tpid 0x88a8. Remove evpn, or remove the tpid.`);

            const own = new Set([...(vxlan.evpn.route_targets.import ?? []), ...(vxlan.evpn.route_targets.export ?? [])]);
            for (const target of own) {
                const other = targets.get(target);
                if (other)
                    found.push(
                        `${at}.evpn.route_targets ${target}: The target is also in interfaces.vxlan.${other}. RouterOS 7.24 identifies the EVPN routes of each segment only by their route targets. Give each segment different targets.`
                    );
                else targets.set(target, name);
            }
        }

        const bgp = device.routing?.bgp;
        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const settings = { ...group, ...neighbor };
            if (!Derive.carriesEvpn(settings)) continue;
            const at = `routing.bgp.neighbors.${name}`;
            if (settings.max_prefixes !== undefined)
                found.push(
                    `${at}.max_prefixes with EVPN routes: The limit of RouterOS counts only ipv4 and ipv6 routes. Remove max_prefixes.`
                );
            const others = (settings.address_families ?? []).filter((family) => family !== "l2vpn-evpn");
            if (others.length)
                found.push(
                    `${at}.address_families l2vpn-evpn with ${others.join(" and ")}: Circuit does not build this for RouterOS. Write a different neighbor for l2vpn-evpn.`
                );
        }
        return found;
    }
}
