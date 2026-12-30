import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";
import { VrpRoutedPorts } from "./routed-ports";

export class VrpServices {
    private static readonly NO_CERTIFICATES =
        "V200R005 has no PKI. It loads a certificate only from a file on the flash of the switch, and Circuit does not copy the file there. Remove it.";

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const services = device.services ?? {};

        if (device.system?.certificates) found.push(`system.certificates: ${VrpServices.NO_CERTIFICATES}`);
        if (services.pppoe_server)
            found.push(
                "services.pppoe_server: VRP has this function only on NE routers (BRAS), and Circuit has no platform for them. Remove pppoe_server."
            );
        if (services.ipsec_remote_access)
            found.push(
                "services.ipsec_remote_access: A CloudEngine switch does not encrypt the traffic that it forwards. Remove ipsec_remote_access."
            );

        for (const [name, relay] of Object.entries(services.dhcp_relay ?? {})) {
            if (!device.interfaces?.vlan_interface?.[relay.interface] && !VrpRoutedPorts.port(device, relay.interface))
                found.push(
                    `services.dhcp_relay.${name}.interface: On VRP, Circuit writes a relay only on VLAN interfaces and routed ports. Write one of these.`
                );
            if (relay.servers.some((server) => Address.family(server) === "ipv6"))
                found.push(
                    `services.dhcp_relay.${name}.servers: Circuit builds a relay on VRP only for IPv4 servers. Write IPv4 addresses.`
                );
            if (relay.relay_agent_information)
                found.push(
                    `services.dhcp_relay.${name}.relay_agent_information: V200R005 adds no Option 82 where it relays. Remove relay_agent_information.`
                );
        }

        if (services.dns_server) found.push("services.dns_server: A CloudEngine switch does not reply to DNS queries. Remove dns_server.");
        if (services.dns64)
            found.push(
                "services.dns64: DNS64 must have services.dns_server, and a CloudEngine switch does not reply to DNS queries. Remove dns64."
            );

        return [...found, ...VrpServices.management(device), ...VrpServices.inVrfs(device)];
    }

    private static management(device: Device): string[] {
        const management = device.management ?? {};
        const found: string[] = [];

        for (const field of ["ftp", "native_protocol", "privilege_password"] as const) {
            if (management[field]) found.push(`management.${field}`);
        }
        for (const field of ["http", "https"] as const)
            if (management[field]) found.push(`management.${field}: A CloudEngine has no web interface. Remove ${field}.`);
        if (management.api)
            found.push(
                "management.api: RESTCONF through HTTP has no ACL on V200R005, and management.allow cannot control access to it. Remove api."
            );
        if (management.api_tls) found.push(`management.api_tls: ${VrpServices.NO_CERTIFICATES}`);

        if (management.ssh?.auth_timeout || management.ssh?.auth_retries) found.push("management.ssh.auth_timeout and auth_retries");
        return found;
    }

    private static inVrfs(device: Device): string[] {
        const found: string[] = [];

        for (const { where } of Derive.serviceVrfs(device))
            if (where.startsWith("management."))
                found.push(`${where}: The switch binds a login service to one interface, and not to a VRF. Remove vrf.`);

        return found;
    }
}
