import type { Device } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";
import { RouterOsVlanTags } from "./vlan-tags";

export class RouterOsPseudowire {
    static readonly HORIZON = 2;

    private static readonly MTU = 1500;

    private static readonly VLAN_MTU = 1496;

    static render(render: RouterOsRender, device: Device): void {
        const lsrId = device.routing?.mpls?.ldp?.lsr_id;
        for (const [name, vlan] of RouterOsSyntax.entries(device.switching?.vlans)) {
            const vpls = vlan.vpls;
            if (!vpls) continue;

            render.add("/routing bgp vpls", "add", {
                bridge: RouterOsVlanTags.BRIDGE,
                "bridge-horizon": RouterOsPseudowire.HORIZON,
                "bridge-pvid": vlan.id,
                "cisco-id": vpls.vpls_id && `${lsrId}&${vpls.vpls_id}`,
                "export-route-targets": vpls.route_targets.export?.join(","),
                "import-route-targets": vpls.route_targets.import?.join(","),
                name,
                rd: vpls.route_distinguisher,
                "site-id": vpls.site_id,
            });
        }
    }

    static vplsVlans(device: Device): string[] {
        return RouterOsSyntax.entries(device.switching?.vlans).flatMap(([name, vlan]) => (vlan.vpls ? [name] : []));
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const pseudowires = RouterOsSyntax.entries(device.interfaces?.pseudowire);
        const vplsVlans = RouterOsPseudowire.vplsVlans(device);
        for (const [name, pseudowire] of pseudowires) {
            const at = `interfaces.pseudowire.${name}`;
            const access = pseudowire.access_vlan;
            if (access && device.switching?.vlans?.[access]?.private_vlan)
                found.push(
                    `${at}.access_vlan ${access}: Circuit does not build a pseudowire in a private VLAN. Use a VLAN without private_vlan.`
                );
            if (pseudowire.mtu !== undefined && pseudowire.mtu < RouterOsPseudowire.MTU)
                found.push(
                    `${at}.mtu ${pseudowire.mtu}: The MTU of a pseudowire must not be less than the MTU of a VLAN interface on its bridge plus a tag. The plan does not decrease those first. Write ${RouterOsPseudowire.MTU} or more.`
                );
            for (const vlan of [access, pseudowire.qinq_vlan, ...(pseudowire.trunk_vlans ?? [])])
                if (vlan && vplsVlans.includes(vlan))
                    found.push(
                        `${at} in VLAN ${vlan}: BGP finds the PEs of the VPLS in this VLAN. Its pseudowires and this one are in one split-horizon group, thus no frame goes between them. Put this pseudowire in a different VLAN, or remove vpls from the VLAN.`
                    );
            for (const field of ["dhcp_snooping", "ra_guard"] as const)
                if (pseudowire.qinq_vlan && device.switching?.[field])
                    found.push(
                        `${at}.qinq_vlan with switching.${field}: RouterOS runs ${field} on all VLANs. Remove qinq_vlan or ${field}.`
                    );
        }
        for (const name of vplsVlans)
            if (device.switching?.vlans?.[name]?.private_vlan)
                found.push(`switching.vlans.${name}.vpls: Circuit does not build a VPLS in a private VLAN. Remove vpls or private_vlan.`);

        const running = pseudowires.length > 0 || vplsVlans.length > 0;
        for (const [name, iface] of running ? RouterOsSyntax.entries(device.interfaces?.vlan_interface) : [])
            if (iface.mtu === undefined || iface.mtu > RouterOsPseudowire.VLAN_MTU)
                found.push(
                    `interfaces.vlan_interface.${name}.mtu ${iface.mtu ?? "1500 (the default)"} with a pseudowire: When the pseudowire runs, RouterOS decreases the MTU to ${RouterOsPseudowire.VLAN_MTU}, and accepts no larger MTU. Write mtu: ${RouterOsPseudowire.VLAN_MTU} or less.`
                );
        for (const vlan of running ? RouterOsVlanTags.madeOuter(device) : [])
            found.push(
                `switching.vlans.${vlan}: Circuit adds the VLAN interface of its outer tag with MTU 1500. With a pseudowire, RouterOS decreases that MTU to ${RouterOsPseudowire.VLAN_MTU}. Write a plain VLAN interface on ${vlan} with mtu: ${RouterOsPseudowire.VLAN_MTU}.`
            );
        return found;
    }
}
