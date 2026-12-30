import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import type { Device, PppoeClient } from "../../model";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";
import { FortiOsVdoms } from "./vdoms";

export class FortiOsPppoe {
    static readonly SECTION = "system pppoe-interface";

    static clients(device: Device): [string, PppoeClient][] {
        return Object.entries(device.interfaces?.pppoe_client ?? {}).flatMap(([name, client]) => (client ? [[name, client]] : []));
    }

    static render(sessions: FortiOsNode, interfaces: FortiOsNode, device: Device): FortiOsNode[] {
        return FortiOsPppoe.clients(device).map(([name, client]) => {
            const carrier = FortiOsTree.quote(FortiOsNames.of(device, client.interface));
            const session = sessions.entry(name);
            if (client.slaac) session.set("ipv6", "enable");
            session
                .set("device", carrier)
                .set("username", FortiOsTree.quote(client.user))
                .set("password", FortiOsTree.quote(Secrets.marker(client.password)));
            if (client.service_name) session.set("service-name", FortiOsTree.quote(client.service_name));

            const entry = interfaces.entry(name).set("vdom", FortiOsTree.quote(FortiOsVdoms.of(device, name)));
            const vrf = FortiOsNames.vrfNumber(device, client.vrf);
            if (vrf) entry.set("vrf", vrf);
            entry.set("mode", "pppoe").set("type", "tunnel");
            if (client.description) entry.set("description", FortiOsTree.quote(client.description));
            if (client.slaac) entry.block("ipv6").set("autoconf", "enable");
            return entry.set("defaultgw", "disable").set("interface", carrier);
        });
    }

    static hideIpv6(want: FortiOsNode, have: FortiOsNode): void {
        const interfaces = have.blocks.get("system interface");
        if (!interfaces) return;

        for (const [key, sessions] of want.blocks) {
            if (FortiOsVdoms.scopeOf(key).section !== FortiOsPppoe.SECTION) continue;
            for (const [name, { block }] of sessions.entries)
                if (block.settings.get("ipv6") !== "enable") interfaces.entries.get(name)?.block.blocks.delete("ipv6");
        }
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const management = FortiOsVdoms.managementOf(device);

        for (const [name, client] of FortiOsPppoe.clients(device)) {
            const where = `interfaces.pppoe_client.${name}`;
            if (client.mtu !== undefined)
                found.push(
                    `${where}.mtu: A PPPoE interface of FortiOS has no MTU setting, and \`set mtu\` gives \`command parse error\`. Remove mtu.`
                );
            if (client.prefix_delegation)
                found.push(
                    `${where}.prefix_delegation: Circuit does not build this on FortiOS. FortiOS must have the position of the /64 in the delegated prefix, \`ip6-subnet\`, and the config does not have it. Remove prefix_delegation.`
                );
            for (const carrier of [name, client.interface])
                if (management && FortiOsVdoms.of(device, carrier) === management)
                    found.push(
                        `${where}, ${carrier} in system.vdoms.management: A PPPoE client must be in root. Remove it from the management VDOM.`
                    );
        }

        for (const route of device.routing?.static_routes ?? [])
            if (
                route.interface &&
                device.interfaces?.pppoe_client?.[route.interface] &&
                Address.family(Address.split(route.prefix).addr) === "ipv6"
            )
                found.push(
                    `routing.static_routes ${route.prefix}, through interfaces.pppoe_client.${route.interface}: FortiOS 6.2 accepts no IPv6 route through a PPPoE interface. Remove the route.`
                );

        return found;
    }
}
