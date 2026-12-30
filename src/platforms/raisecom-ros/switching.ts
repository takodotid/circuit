import { Derive } from "../../core/derive";
import type { Device, Port } from "../../model";

export class RaisecomRosSwitching {
    private static readonly SERVICE_TAG = "88a8";

    static readonly ARP_INSPECTION = "ip arp-inspection dhcp-snooping";

    static primaries(device: Device): Map<string, string[]> {
        const primaries = new Map<string, string[]>();

        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {})) {
            const primary = vlan?.private_vlan?.primary;
            if (primary) primaries.set(primary, [...(primaries.get(primary) ?? []), name]);
        }

        return primaries;
    }

    static privateVlans(device: Device, vlanId: (name: string) => number, list: (ids: number[]) => string): string[] {
        const vlans = device.switching?.vlans ?? {};
        const primaries = RaisecomRosSwitching.primaries(device);
        const lines = [...primaries.keys()].map((primary) => `private-vlan primary vlan ${vlanId(primary)}`);

        const secondaries = Object.entries(vlans).flatMap(([name, vlan]) => (vlan?.private_vlan ? [{ name, ...vlan.private_vlan }] : []));
        for (const { name } of secondaries.filter((each) => each.type === "isolated"))
            lines.push(`private-vlan isolated vlan ${vlanId(name)}`);
        const communities = secondaries.filter((each) => each.type === "community").map((each) => vlanId(each.name));
        if (communities.length) lines.push(`private-vlan community vlan ${list(communities)}`);

        for (const [primary, secondaries] of primaries)
            lines.push(`private-vlan association ${vlanId(primary)} ${list(secondaries.map(vlanId))}`);

        return lines;
    }

    static portLines(device: Device, settings: Port, vlanId: (name: string) => number, list: (ids: number[]) => string): string[] {
        const lines: string[] = [];
        const primaries = RaisecomRosSwitching.primaries(device);
        const access = settings.access_vlan;
        const secondary = access ? device.switching?.vlans?.[access]?.private_vlan : undefined;

        if (access && secondary) {
            lines.push(
                "switchport mode private-vlan host",
                `switchport private-vlan host-association ${vlanId(secondary.primary)} ${vlanId(access)}`
            );
        } else if (access && primaries.has(access)) {
            lines.push(
                "switchport mode private-vlan promiscuous",
                `switchport private-vlan mapping ${vlanId(access)} ${list(primaries.get(access)!.map(vlanId))}`
            );
        }

        for (const vlan of settings.trunk_vlans ?? [])
            if (primaries.has(vlan))
                lines.push(`switchport private-vlan mapping ${vlanId(vlan)} ${list(primaries.get(vlan)!.map(vlanId))}`);

        for (const { from, to } of settings.vlan_translation ?? [])
            lines.push(`switchport vlan-mapping both outer ${from} translate ${vlanId(to)}`);

        if (settings.tpid === "0x88a8") lines.push(`tpid ${RaisecomRosSwitching.SERVICE_TAG}`);
        if (device.switching?.arp_inspection && settings.dhcp_trusted) lines.push("ip arp-inspection trust");

        return lines;
    }

    static experimental(device: Device): string[] {
        const found: string[] = [];

        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {}))
            if (vlan?.private_vlan) found.push(`switching.vlans.${name}.private_vlan`);
        if (device.switching?.arp_inspection) found.push("switching.arp_inspection");

        return found;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const primaries = RaisecomRosSwitching.primaries(device);
        const privateVlan = (vlan: string | undefined) =>
            vlan !== undefined && (primaries.has(vlan) || Boolean(device.switching?.vlans?.[vlan]?.private_vlan));

        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {})) {
            if (!lag) continue;
            const where = `interfaces.lag.${name}`;

            if (privateVlan(lag.access_vlan) || lag.trunk_vlans?.some((vlan) => primaries.has(vlan)))
                found.push(`${where} with a private VLAN: Circuit tested private VLANs only on a port. Write the private VLAN on a port.`);
            if (lag.vlan_translation)
                found.push(`${where}.vlan_translation: Circuit tested VLAN translation only on a port. Remove vlan_translation.`);
            if (lag.tpid === "0x88a8") found.push(`${where}.tpid: The switch sets a TPID only on a port. Remove tpid.`);
            if (lag.dhcp_trusted && device.switching?.arp_inspection)
                found.push(
                    `${where}.dhcp_trusted with switching.arp_inspection: Circuit tested the trust of ARP inspection only on a port. Remove one of them.`
                );
        }

        for (const { where, settings } of Derive.switchedHolders(device)) {
            const carried = (settings.trunk_vlans ?? []).filter((vlan) => primaries.has(vlan));
            if (carried.length > 1)
                found.push(
                    `${where}.trunk_vlans, ${carried.length} primary VLANs: Circuit tested a trunk with only one primary VLAN. Write only one.`
                );
            if (settings.qinq_vlan && privateVlan(settings.qinq_vlan))
                found.push(
                    `${where}.qinq_vlan with a private VLAN: Circuit does not build this on Raisecom ROS at this time. Write a VLAN that is not private.`
                );
            if (settings.native_vlan && privateVlan(settings.native_vlan))
                found.push(
                    `${where}.native_vlan with a private VLAN: Circuit did not test a private VLAN as a native VLAN. Write a VLAN that is not private.`
                );
        }

        const { innerVlans } = Derive.stackedTags(device);
        for (const where of innerVlans)
            found.push(`${where}: A VLAN interface on this platform has only one VLAN ID. Remove inner_vlan_id.`);

        return found;
    }
}
