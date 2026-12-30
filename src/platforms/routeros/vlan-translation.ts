import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import type { Device, Port } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";
import { RouterOsVlanTags } from "./vlan-tags";

type Translation = { where: string; port: string; settings: Port; from: number; to: string; name: string };

/** A VLAN interface on the port translates the VLAN ID on the cable. */
export class RouterOsVlanTranslation {
    static of(device: Device): Translation[] {
        return Derive.ports(device).flatMap(([key, settings]) => {
            if (settings.in_lag || !settings.vlan_translation) return [];
            const port = Catalog.spell(device.platform, device.model, key);
            return settings.vlan_translation.map(({ from, to }) => ({
                where: `interfaces.ethernet.${key}`,
                port,
                settings,
                from,
                to,
                name: `${port}-vlan${from}`,
            }));
        });
    }

    static vlanInterfaces(render: RouterOsRender, device: Device): void {
        for (const { port, from, name } of RouterOsVlanTranslation.of(device))
            render.add("/interface vlan", "add", { interface: port, name, "vlan-id": from });
    }

    static bridgePorts(render: RouterOsRender, device: Device): void {
        for (const { settings, to, name } of RouterOsVlanTranslation.of(device))
            render.add("/interface bridge port", "add", {
                bridge: RouterOsVlanTags.BRIDGE,
                "frame-types": "admit-only-untagged-and-priority-tagged",
                interface: name,
                pvid: render.vlanId(to),
                trusted: RouterOsSyntax.yesWhen(settings.dhcp_trusted),
                "trusted-ra": RouterOsSyntax.yesWhen(settings.ra_trusted),
            });
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const [name, lag] of RouterOsSyntax.entries(device.interfaces?.lag))
            if (lag.vlan_translation)
                found.push(`interfaces.lag.${name}.vlan_translation: This key was not tested on a LAG. Remove vlan_translation.`);

        for (const [name, port] of Derive.ports(device)) {
            if (!port.vlan_translation) continue;
            const where = `interfaces.ethernet.${name}`;
            if (port.in_lag) found.push(`${where}.vlan_translation: This key was not tested on a LAG member. Remove vlan_translation.`);
            if (device.switching?.stp)
                found.push(
                    `${where}.vlan_translation with switching.stp: RouterOS translates with a VLAN interface on the port. That interface sends BPDUs with the ID on the cable as their tag, also with stp: false. Remove one of the two keys.`
                );
            for (const field of ["ethertypes", "ingress_acl"] as const)
                if (port[field] !== undefined)
                    found.push(`${where}.${field} with vlan_translation: This was not tested on a device. Remove one of the two keys.`);
        }

        const taken = new Set([
            ...Derive.interfaces(device).map(({ name }) => name),
            ...Catalog.devicePorts(device).map((port) => Catalog.spell(device.platform, device.model, port)),
        ]);
        for (const { where, from, name } of RouterOsVlanTranslation.of(device))
            if (taken.has(name))
                found.push(
                    `${where}.vlan_translation from ${from}: The VLAN interface that translates it gets the name ${name}, and a different interface has that name. Rename that interface.`
                );

        return found;
    }
}
