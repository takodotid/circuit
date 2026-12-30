import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";

export class JunosDhcp {
    static experimental(device: Device): string[] {
        const found: string[] = [];
        for (const group of ["dhcp_server", "dhcpv6_server"] as const)
            for (const [name, server] of Object.entries(device.services?.[group] ?? {}))
                if (Derive.settings(device, server.interface)?.vrf) found.push(`services.${group}.${name}.interface`);
        for (const [name, relay] of Object.entries(device.services?.dhcp_relay ?? {}))
            if (relay.relay_agent_information) found.push(`services.dhcp_relay.${name}.relay_agent_information`);
        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {}))
            if (server.relay !== undefined) found.push(`services.dhcp_server.${name}.relay`);
        return found;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const services = device.services ?? {};
        const relayed = new Set(Object.values(services.dhcp_relay ?? {}).map((relay) => relay.interface));

        for (const [name, server] of Object.entries(services.dhcp_server ?? {})) {
            if (relayed.has(server.interface))
                found.push(
                    `services.dhcp_server.${name}.interface: The interface also has a DHCP relay, and Junos cannot run the two there. Remove one of them.`
                );

            if (Derive.settings(device, server.interface)?.vrf)
                found.push(
                    `services.dhcp_server.${name}.interface: The interface is in a VRF, and Circuit does not build a DHCP server there on Junos.`
                );
            if (server.relay !== undefined && !Address.contains(server.network, server.relay))
                found.push(
                    `services.dhcp_server.${name}.relay ${server.relay}: The relay is not in the network ${server.network}. Junos selects the pool with a network that contains the address of the relay. Write the network of the relay.`
                );
        }

        for (const [name, server] of Object.entries(services.dhcpv6_server ?? {})) {
            const where = `services.dhcpv6_server.${name}`;
            if (Derive.settings(device, server.interface)?.vrf)
                found.push(`${where}.interface: The interface is in a VRF, and Circuit does not build a DHCP server there on Junos.`);
            if (!server.pool && !server.prefix_delegation && server.dns?.length)
                found.push(
                    `${where}: Junos gets the DNS servers from the settings of a pool, and this server has none. Write pool or prefix_delegation, or announce the DNS servers in ipv6_ra.dns_servers.`
                );
        }

        for (const [name, relay] of Object.entries(services.dhcp_relay ?? {})) {
            if (relay.servers.some((server) => Address.family(server) === "ipv6"))
                found.push(
                    `services.dhcp_relay.${name}.servers: Circuit does not build an IPv6 server for a relay on Junos. Write IPv4 addresses.`
                );
        }
        for (const where of Derive.radiusLeases(device))
            found.push(`${where}: Circuit does not build leases from a RADIUS server on Junos. Remove it.`);
        return found;
    }
}
