import { Derive } from "../core/derive";
import type { Device, Lag, Port } from "../model";

type Report = (message: string) => void;

export class VlanTagChecks {
    private static readonly MAX_VLAN_ID = 4094;

    static check(device: Device, report: Report): void {
        for (const { where, settings } of Derive.switchedHolders(device)) {
            VlanTagChecks.qinq(where, settings, device, report);
            VlanTagChecks.translation(where, settings, device, report);
            VlanTagChecks.tpid(where, settings, report);
        }
        VlanTagChecks.innerVlans(device, report);
    }

    private static tpid(where: string, settings: Port | Lag, report: Report): void {
        if (settings.tpid === undefined) return;

        const lag = (settings as Port).in_lag;
        if (lag) report(`${where}.tpid is on a member of ${lag}. Write it on the LAG.`);
        else if (!settings.access_vlan && !settings.trunk_vlans && !settings.qinq_vlan)
            report(`${where}.tpid is on a port that has no VLAN. Write access_vlan, trunk_vlans, or qinq_vlan, or remove tpid.`);
    }

    private static innerVlans(device: Device, report: Report): void {
        const ended = new Map<string, string>();

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            const id = iface?.inner_vlan_id;
            if (!iface || id === undefined) continue;

            const where = `interfaces.vlan_interface.${name}`;
            if (!Number.isInteger(id) || id < 1 || id > VlanTagChecks.MAX_VLAN_ID)
                report(`${where}.inner_vlan_id ${id} is not an integer from 1 to ${VlanTagChecks.MAX_VLAN_ID}.`);

            const pair = `${iface.vlan} ${id}`;
            const other = ended.get(pair);
            if (other)
                report(
                    `${where} has inner VLAN ${id} of ${iface.vlan}, and interfaces.vlan_interface.${other} has the same. Remove one of them.`
                );
            ended.set(pair, name);
        }
    }

    private static qinq(where: string, settings: Port | Lag, device: Device, report: Report): void {
        const vlan = settings.qinq_vlan;
        if (!vlan) return;

        for (const field of ["access_vlan", "trunk_vlans"] as const)
            if (settings[field]) report(`${where} has qinq_vlan and ${field}. Remove one of them.`);
        for (const field of ["dhcp_trusted", "ra_trusted", "ethertypes", "ingress_acl"] as const)
            if ((settings as Port)[field] !== undefined)
                report(`${where}.${field} is on a QinQ port, but its frames have the tags of the customer. Remove ${field}.`);

        const vlans = Object.values(device.switching?.vlans ?? {});
        if (device.switching?.vlans?.[vlan]?.private_vlan || vlans.some((other) => other?.private_vlan?.primary === vlan))
            report(`${where}.qinq_vlan ${vlan} is in a private VLAN. Give the QinQ port a different VLAN.`);
    }

    private static translation(where: string, settings: Port | Lag, device: Device, report: Report): void {
        const translations = settings.vlan_translation;
        if (!translations) return;
        if (!translations.length)
            report(`${where}.vlan_translation is empty. Write each VLAN and its ID on this port, or remove vlan_translation.`);

        const vlans = device.switching?.vlans ?? {};
        const trunk = settings.trunk_vlans ?? [];
        const carried = new Map(
            [settings.native_vlan, ...trunk].flatMap((name) => (name && vlans[name] ? [[vlans[name].id, name] as const] : []))
        );
        const froms = new Set<number>();
        const tos = new Set<string>();

        translations.forEach(({ from, to }, index) => {
            const at = `${where}.vlan_translation[${index}]`;
            if (!Number.isInteger(from) || from < 1 || from > VlanTagChecks.MAX_VLAN_ID)
                report(`${at}.from ${from} is not an integer from 1 to ${VlanTagChecks.MAX_VLAN_ID}.`);
            if (froms.has(from)) report(`${at}.from ${from} is on the port two times. Remove one of them.`);
            froms.add(from);

            if (!trunk.includes(to)) report(`${at}.to ${to} is not in trunk_vlans. Add it there.`);
            if (tos.has(to)) report(`${at}.to ${to} has two IDs on the port. Remove one of them.`);
            tos.add(to);

            const owner = carried.get(from);
            if (owner) report(`${at}.from ${from} is the ID of ${owner}, which is also on the port. Write a different ID.`);
        });
    }
}
