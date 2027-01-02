import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, DhcpServer, Dhcpv6Server } from "../../model";
import { EosNames } from "./names";

export class EosDhcpServer {
    private static readonly MAX_DNS = 2;

    private static readonly MAX_LEASE_DAYS = 2000;
    private static readonly MINUTES_PER_HOUR = 60;
    private static readonly HOURS_PER_DAY = 24;
    private static readonly SECONDS_PER_MINUTE = 60;
    private static readonly MAX_LEASE_MINUTES =
        (EosDhcpServer.MAX_LEASE_DAYS + 1) * EosDhcpServer.HOURS_PER_DAY * EosDhcpServer.MINUTES_PER_HOUR - 1;

    private static readonly MAC_GROUP = 4;

    static readonly RENDERED: readonly string[] = [
        ...["interface", "network", "gateway", "dns", "pool", "lease_time", "radius", "acct_interim_interval", "relay"].map(
            (key) => `services.dhcp_server.*.${key}`
        ),
        ...["address", "mac", "description"].map((key) => `services.dhcp_server.*.reservations[].${key}`),
        ...["interface", "pool", "dns", "lease_time", "prefix_delegation", "radius", "acct_interim_interval"].map(
            (key) => `services.dhcpv6_server.*.${key}`
        ),
    ];

    static lines(device: Device): string[] {
        const services = device.services;
        const subnets = [
            ...Object.entries(services?.dhcp_server ?? {}).map(([name, server]) => EosDhcpServer.subnet(name, server)),
            ...Object.entries(services?.dhcpv6_server ?? {}).flatMap(([name, server]) => {
                const network = Derive.dhcpv6Network(device, server);
                return network ? [EosDhcpServer.subnetV6(name, server, network)] : [];
            }),
        ];

        return subnets.length ? ["dhcp server", ...EosDhcpServer.indented(subnets.flat())] : [];
    }

    static interfaceLines(device: Device, name: string): string[] {
        const serves = (servers: Record<string, { interface: string }> | undefined) =>
            Object.values(servers ?? {}).some((server) => server.interface === name);

        return [
            ...(serves(device.services?.dhcp_server) ? ["dhcp server ipv4"] : []),
            ...(serves(device.services?.dhcpv6_server) ? ["dhcp server ipv6"] : []),
        ];
    }

    static refused(device: Device): string[] {
        const found: string[] = [];
        const servers = Object.entries(device.services?.dhcp_server ?? {});
        const serversV6 = Object.entries(device.services?.dhcpv6_server ?? {});

        servers.forEach(([name, server], index) => {
            const where = `services.dhcp_server.${name}`;
            found.push(...EosDhcpServer.refusedKeys(where, server), ...EosDhcpServer.refusedInterface(device, where, server.interface));

            if (/\s/.test(name))
                found.push(`${where}: The name has a space, and EOS gives a subnet a name of one word. Write a different name.`);
            if (Address.isCidr(server.network) && Address.prefixOf(server.network) !== Address.canonical(server.network))
                found.push(
                    `${where}.network ${server.network}: The address has bits after its length. Write ${Address.prefixOf(server.network)}.`
                );

            const holds = EosDhcpServer.addresses(device, server.interface).some(
                (address) => Address.family(address) === "ipv4" && Address.contains(server.network, Address.host(address))
            );
            if (!holds)
                found.push(
                    `${where}.interface ${server.interface}: The interface has no address in ${server.network}. EOS selects the subnet by the address of the interface.`
                );

            if ((server.dns?.length ?? 0) > EosDhcpServer.MAX_DNS)
                found.push(
                    `${where}.dns: EOS accepts ${EosDhcpServer.MAX_DNS} servers for a subnet. Write a maximum of ${EosDhcpServer.MAX_DNS}.`
                );
            if (server.dns?.some((resolver) => Address.family(resolver) === "ipv6"))
                found.push(`${where}.dns: An IPv4 client cannot use an IPv6 server. Write IPv4 addresses.`);

            (server.reservations ?? []).forEach((reservation, at) => {
                if (reservation.description !== undefined)
                    found.push(
                        `${where}.reservations[${at}].description: EOS keeps a host name for a reservation, not a description. Remove it.`
                    );
            });

            found.push(...EosDhcpServer.refusedLease(where, server.lease_time));

            for (const [other, rival] of servers.slice(0, index))
                if (Address.contains(rival.network, server.network) || Address.contains(server.network, rival.network))
                    found.push(
                        `${where}.network ${server.network}: The network overlaps services.dhcp_server.${other}.network ${rival.network}. EOS disables the two subnets. Write networks that do not overlap.`
                    );
        });

        serversV6.forEach(([name, server], index) => {
            const where = `services.dhcpv6_server.${name}`;
            found.push(...EosDhcpServer.refusedKeys(where, server), ...EosDhcpServer.refusedInterface(device, where, server.interface));

            if (/\s/.test(name))
                found.push(`${where}: The name has a space, and EOS gives a subnet a name of one word. Write a different name.`);

            const network = Derive.dhcpv6Network(device, server);
            if (!network)
                found.push(
                    `${where}.interface ${server.interface}: The interface has no IPv6 network${server.pool ? " that contains the pool" : ""}. EOS selects the subnet by the address of the interface.`
                );

            if ((server.dns?.length ?? 0) > EosDhcpServer.MAX_DNS)
                found.push(
                    `${where}.dns: EOS accepts ${EosDhcpServer.MAX_DNS} servers for a subnet. Write a maximum of ${EosDhcpServer.MAX_DNS}.`
                );

            found.push(...EosDhcpServer.refusedLease(where, server.lease_time));

            if (network)
                for (const [other, rival] of serversV6.slice(0, index)) {
                    const rivalNetwork = Derive.dhcpv6Network(device, rival);
                    if (rivalNetwork && (Address.contains(rivalNetwork, network) || Address.contains(network, rivalNetwork)))
                        found.push(
                            `${where}.interface ${server.interface}: Its network ${network} overlaps the network of services.dhcpv6_server.${other}. EOS disables the two subnets. Use networks that do not overlap.`
                        );
                }
        });

        return found;
    }

    private static indented(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    private static addresses(device: Device, name: string): string[] {
        const settings = Derive.holders(device).find((holder) => holder.name === name)?.settings;
        return (settings?.addresses ?? []).map((entry) => (typeof entry === "string" ? entry : entry.address));
    }

    private static mac(mac: string): string {
        const hex = mac.toLowerCase().replace(/:/g, "");
        const groups = hex.match(new RegExp(`.{${EosDhcpServer.MAC_GROUP}}`, "g")) ?? [];
        return groups.join(".");
    }

    private static lease(seconds: number): string {
        const minutes = seconds / EosDhcpServer.SECONDS_PER_MINUTE;
        const hours = Math.floor(minutes / EosDhcpServer.MINUTES_PER_HOUR);
        const days = Math.floor(hours / EosDhcpServer.HOURS_PER_DAY);

        return `lease time ${days} days ${hours % EosDhcpServer.HOURS_PER_DAY} hours ${minutes % EosDhcpServer.MINUTES_PER_HOUR} minutes`;
    }

    private static subnet(name: string, server: DhcpServer): string[] {
        const reservations = (server.reservations ?? []).flatMap((reservation) => [
            `mac-address ${EosDhcpServer.mac(reservation.mac)}`,
            ...EosDhcpServer.indented([`ipv4-address ${Address.canonical(reservation.address)}`]),
        ]);
        const [low, high] = server.pool;

        return [
            `subnet ${Address.canonical(server.network)}`,
            ...EosDhcpServer.indented([
                ...(reservations.length ? ["reservations", ...EosDhcpServer.indented(reservations)] : []),
                `range ${Address.canonical(low)} ${Address.canonical(high)}`,
                `name ${name}`,
                ...(server.dns?.length ? [`dns server ${server.dns.map((resolver) => Address.canonical(resolver)).join(" ")}`] : []),
                ...(server.lease_time === undefined ? [] : [EosDhcpServer.lease(server.lease_time)]),
                `default-gateway ${Address.canonical(server.gateway)}`,
            ]),
        ];
    }

    private static subnetV6(name: string, server: Dhcpv6Server, network: string): string[] {
        return [
            `subnet ${Address.canonical(network)}`,
            ...EosDhcpServer.indented([
                ...(server.pool ? [`range ${Address.canonical(server.pool[0])} ${Address.canonical(server.pool[1])}`] : []),
                `name ${name}`,
                ...(server.dns?.length ? [`dns server ${server.dns.map((resolver) => Address.canonical(resolver)).join(" ")}`] : []),
                ...(server.lease_time === undefined ? [] : [EosDhcpServer.lease(server.lease_time)]),
            ]),
        ];
    }

    private static refusedKeys(where: string, server: DhcpServer | Dhcpv6Server): string[] {
        const found: string[] = [];
        if (server.radius !== undefined) found.push(`${where}.radius: The DHCP server of EOS does not use a RADIUS server. Remove it.`);
        if (server.acct_interim_interval !== undefined)
            found.push(`${where}.acct_interim_interval: The DHCP server of EOS sends no accounting. Remove it.`);

        if ("relay" in server && server.relay !== undefined)
            found.push(
                `${where}.relay ${server.relay}: EOS selects a subnet by the address of its interface. Its manual gives no procedure for the clients of a relay. Remove it.`
            );
        if ("prefix_delegation" in server && server.prefix_delegation !== undefined)
            found.push(
                `${where}.prefix_delegation: EOS gives one block to one router, and accepts no length for each prefix. Remove it, or use a different DHCPv6 server that accepts a length.`
            );

        return found;
    }

    private static refusedInterface(device: Device, where: string, name: string): string[] {
        const found: string[] = [];
        const at = `${where}.interface ${name}`;

        if (device.interfaces?.loopback?.[name])
            found.push(`${at}: A loopback has no clients. Write a port that routes, a LAG, or a VLAN interface.`);
        if (device.interfaces?.gre?.[name])
            found.push(
                `${at}: Circuit does not build a DHCP server on a GRE tunnel on EOS at this time. Write a port that routes, a LAG, or a VLAN interface.`
            );

        const port = device.interfaces?.ethernet?.[name] ?? device.interfaces?.lag?.[name];
        if (port && EosNames.isSwitched(port))
            found.push(`${at}: The port or LAG switches. Write the VLAN interface of its VLAN, or a port that routes.`);
        if (device.interfaces?.ethernet?.[name] && EosNames.isManagement(device, name))
            found.push(`${at}: EOS has no DHCP server on the management port. Write a port that routes, a LAG, or a VLAN interface.`);

        if (Derive.holders(device).find((holder) => holder.name === name)?.settings.vrf)
            found.push(`${at}: The interface is in a VRF. Circuit does not build a DHCP server there on EOS at this time.`);

        if (Object.values(device.services?.dhcp_relay ?? {}).some((relay) => relay.interface === name))
            found.push(`${at}: The interface also has a DHCP relay. EOS cannot run a server and a relay on one interface.`);

        return found;
    }

    private static refusedLease(where: string, seconds: number | undefined): string[] {
        if (seconds === undefined) return [];

        const minutes = seconds / EosDhcpServer.SECONDS_PER_MINUTE;
        if (Number.isInteger(minutes) && minutes >= 1 && minutes <= EosDhcpServer.MAX_LEASE_MINUTES) return [];

        return [
            `${where}.lease_time ${seconds}: EOS accepts a lease in steps of 60 seconds, to a maximum of ${EosDhcpServer.MAX_LEASE_DAYS} days, 23 hours, and 59 minutes. Write seconds in that range.`,
        ];
    }
}
