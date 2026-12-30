import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import type { Device, VlanInterface } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsVlanTags {
    static readonly BRIDGE = "bridge";

    private static readonly SERVICE_TAG = "0x88a8";

    private static readonly UNTESTED_BRIDGE = "This was not tested on a bridge with tpid 0x88a8. Remove this key, or remove the tpid.";

    private static readonly RESERVED: Partial<Record<string, string>> = {
        [RouterOsVlanTags.BRIDGE]: "the bridge of the switched ports",
        lo: "the loopback of RouterOS",
    };

    static tpid(device: Device): typeof RouterOsVlanTags.SERVICE_TAG | undefined {
        const serviceTag = Derive.switchedHolders(device).some(({ settings }) => settings.tpid === RouterOsVlanTags.SERVICE_TAG);
        return serviceTag ? RouterOsVlanTags.SERVICE_TAG : undefined;
    }

    static render(render: RouterOsRender, device: Device): void {
        const serviceTag = RouterOsSyntax.yesWhen(RouterOsVlanTags.tpid(device) !== undefined);
        const declared = RouterOsSyntax.entries(device.interfaces?.vlan_interface);
        const plain = declared.filter(([, iface]) => iface.inner_vlan_id === undefined);
        const inner = declared.filter(([, iface]) => iface.inner_vlan_id !== undefined);
        const bridge = RouterOsVlanTags.BRIDGE;

        for (const [name, iface] of plain) RouterOsVlanTags.vlanInterface(render, device, name, iface, bridge, serviceTag);

        for (const vlan of RouterOsVlanTags.madeOuter(device))
            render.add("/interface vlan", "add", {
                interface: bridge,
                name: vlan,
                "use-service-tag": serviceTag,
                "vlan-id": render.vlanId(vlan),
            });

        for (const [name, iface] of inner)
            RouterOsVlanTags.vlanInterface(render, device, name, iface, RouterOsVlanTags.outerOf(device, iface.vlan), undefined);
    }

    private static vlanInterface(
        render: RouterOsRender,
        device: Device,
        name: string,
        iface: VlanInterface,
        on: string,
        serviceTag: string | undefined
    ): void {
        const softwareOnly = device.system?.hardware_offload && iface.hardware_offload === false;
        const vlanName = iface.mac ? RouterOsVlanTags.underMacvlan(name) : name;

        render.add("/interface vlan", "add", {
            comment: iface.description,
            interface: on,
            "l3-hw-offloading": softwareOnly ? "no" : undefined,
            mtu: iface.mtu,
            name: vlanName,
            "use-service-tag": serviceTag,
            "vlan-id": iface.inner_vlan_id ?? render.vlanId(iface.vlan),
        });

        if (iface.mac) {
            render.add("/interface macvlan", "add", {
                comment: iface.description,
                interface: vlanName,
                "mac-address": iface.mac.toUpperCase(),
                mtu: iface.mtu,
                name,
            });
        }
    }

    private static underMacvlan(name: string): string {
        return `${name}-vlan`;
    }

    private static outerOf(device: Device, vlan: string): string {
        const found = RouterOsSyntax.entries(device.interfaces?.vlan_interface).find(
            ([, iface]) => iface.vlan === vlan && iface.inner_vlan_id === undefined
        );
        if (!found) return vlan;

        const [name, iface] = found;
        return iface.mac ? RouterOsVlanTags.underMacvlan(name) : name;
    }

    static madeOuter(device: Device): string[] {
        const declared = RouterOsSyntax.entries(device.interfaces?.vlan_interface).map(([, iface]) => iface);
        const outer = new Set(declared.filter((iface) => iface.inner_vlan_id !== undefined).map((iface) => iface.vlan));
        for (const iface of declared) if (iface.inner_vlan_id === undefined) outer.delete(iface.vlan);
        return [...outer];
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const field of ["dhcp_snooping", "ra_guard"] as const)
            for (const { where, settings } of device.switching?.[field] ? Derive.switchedHolders(device) : [])
                if (settings.qinq_vlan)
                    found.push(
                        `${where}.qinq_vlan with switching.${field}: RouterOS runs ${field} on all VLANs. Remove qinq_vlan or ${field}.`
                    );
        const holders = Derive.switchedHolders(device).filter(
            ({ settings }) =>
                !("in_lag" in settings && settings.in_lag) && (settings.access_vlan || settings.trunk_vlans || settings.qinq_vlan)
        );
        const tagged = holders.find(({ settings }) => settings.tpid === RouterOsVlanTags.SERVICE_TAG);

        if (tagged) {
            const one = `RouterOS has one TPID for all switched ports and LAGs, the ether-type of its bridge, and ${tagged.where} has 0x88a8. Write tpid: "0x88a8" here also.`;
            for (const { where, settings } of holders)
                if (settings.tpid !== RouterOsVlanTags.SERVICE_TAG) found.push(`${where} without tpid 0x88a8: ${one}`);

            for (const field of ["dhcp_snooping", "ra_guard"] as const)
                if (device.switching?.[field]) found.push(`switching.${field}: ${RouterOsVlanTags.UNTESTED_BRIDGE}`);
            for (const name of Object.keys(device.interfaces?.pseudowire ?? {}))
                found.push(`interfaces.pseudowire.${name}: ${RouterOsVlanTags.UNTESTED_BRIDGE}`);
            for (const [name, vlan] of RouterOsSyntax.entries(device.switching?.vlans))
                if (vlan.vpls) found.push(`switching.vlans.${name}.vpls: ${RouterOsVlanTags.UNTESTED_BRIDGE}`);
            for (const { where, settings } of holders) {
                if (settings.stp === false) found.push(`${where}.stp false: ${RouterOsVlanTags.UNTESTED_BRIDGE}`);
                for (const field of ["ethertypes", "ingress_acl", "bound_to", "vlan_translation"] as const)
                    if ((settings as Partial<Record<typeof field, unknown>>)[field] !== undefined)
                        found.push(`${where}.${field}: ${RouterOsVlanTags.UNTESTED_BRIDGE}`);
            }
        }

        for (const [name, iface] of RouterOsSyntax.entries(device.interfaces?.vlan_interface))
            if (iface.inner_vlan_id !== undefined && iface.mac)
                found.push(`interfaces.vlan_interface.${name}.mac with inner_vlan_id: This was not tested on a device. Remove mac.`);

        const taken = new Map(Derive.interfaces(device).map(({ name, kind }) => [name, `interfaces.${kind}.${name}`]));
        for (const port of Catalog.devicePorts(device))
            taken.set(Catalog.spell(device.platform, device.model, port), `interfaces.ethernet.${port}`);
        for (const vlan of RouterOsVlanTags.madeOuter(device)) {
            const holder = taken.get(vlan) ?? RouterOsVlanTags.RESERVED[vlan];
            if (holder)
                found.push(
                    `switching.vlans.${vlan}: The VLAN interface of its outer tag gets the name of the VLAN, and ${holder} has that name. Rename one, or write a plain VLAN interface on ${vlan}.`
                );
        }

        return found;
    }
}
