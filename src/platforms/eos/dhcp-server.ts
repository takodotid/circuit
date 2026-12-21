import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, DhcpServer, Dhcpv6Server } from "../../model";
import { EosNames } from "./names";

/**
 * The DHCP servers on EOS 4.29: `dhcp server` with a `subnet` for each Circuit server, and `dhcp server ipv4` or `ipv6` on the interface it answers on. EOS picks the subnet of a request by the interface's own address.
 */
export class EosDhcpServer {
    /** EOS takes two DNS servers for each subnet. */
    private static readonly MAX_DNS = 2;

    /** A lease is written in days, hours, and minutes: up to 2000 days, 23 hours, and 59 minutes. */
    private static readonly MAX_LEASE_DAYS = 2000;
    private static readonly MINUTES_PER_HOUR = 60;
    private static readonly HOURS_PER_DAY = 24;
    private static readonly SECONDS_PER_MINUTE = 60;
    private static readonly MAX_LEASE_MINUTES =
        (EosDhcpServer.MAX_LEASE_DAYS + 1) * EosDhcpServer.HOURS_PER_DAY * EosDhcpServer.MINUTES_PER_HOUR - 1;

    /** The hex digits of a MAC address EOS groups together. */
    private static readonly MAC_GROUP = 4;

    /**
     * The keys written here. `radius`, `acct_interim_interval`, `relay`, `prefix_delegation`, and a reservation's `description` are listed so `refused` can say why EOS can't take them, in place of the allowlist's "not built yet".
     */
    static readonly RENDERED: readonly string[] = [
        ...["interface", "network", "gateway", "dns", "pool", "lease_time", "radius", "acct_interim_interval", "relay"].map(
            (key) => `services.dhcp_server.*.${key}`
        ),
        ...["address", "mac", "description"].map((key) => `services.dhcp_server.*.reservations[].${key}`),
        ...["interface", "pool", "dns", "lease_time", "prefix_delegation", "radius", "acct_interim_interval"].map(
            (key) => `services.dhcpv6_server.*.${key}`
        ),
    ];

    /** One `dhcp server` block with the IPv4 subnets, then the IPv6 ones. None when no server is written. */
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

    /** What a port, a LAG, or an interface takes to answer clients: one line for each family it serves. */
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

            if (/\s/.test(name)) found.push(`${where}, a name with a space: EOS names a subnet with one word`);
            if (Address.isCidr(server.network) && Address.prefixOf(server.network) !== Address.canonical(server.network))
                found.push(`${where}.network ${server.network}, has bits past its length: write ${Address.prefixOf(server.network)}`);

            const holds = EosDhcpServer.addresses(device, server.interface).some(
                (address) => Address.family(address) === "ipv4" && Address.contains(server.network, Address.host(address))
            );
            if (!holds)
                found.push(
                    `${where}.interface ${server.interface}, has no address in ${server.network}: EOS picks the subnet by the interface's address`
                );

            if ((server.dns?.length ?? 0) > EosDhcpServer.MAX_DNS)
                found.push(`${where}.dns, EOS takes ${EosDhcpServer.MAX_DNS} servers for a subnet: write ${EosDhcpServer.MAX_DNS} at most`);
            if (server.dns?.some((resolver) => Address.family(resolver) === "ipv6"))
                found.push(`${where}.dns, an IPv6 server, which an IPv4 client can't use: write IPv4 addresses`);

            (server.reservations ?? []).forEach((reservation, at) => {
                if (reservation.description !== undefined)
                    found.push(`${where}.reservations[${at}].description, EOS keeps a host name for a reservation, not a note: remove it`);
            });

            found.push(...EosDhcpServer.refusedLease(where, server.lease_time));

            for (const [other, rival] of servers.slice(0, index))
                if (Address.contains(rival.network, server.network) || Address.contains(server.network, rival.network))
                    found.push(
                        `${where}.network ${server.network}, overlaps services.dhcp_server.${other}.network ${rival.network}: EOS disables both subnets, so write networks that don't overlap`
                    );
        });

        serversV6.forEach(([name, server], index) => {
            const where = `services.dhcpv6_server.${name}`;
            found.push(...EosDhcpServer.refusedKeys(where, server), ...EosDhcpServer.refusedInterface(device, where, server.interface));

            if (/\s/.test(name)) found.push(`${where}, a name with a space: EOS names a subnet with one word`);

            const network = Derive.dhcpv6Network(device, server);
            if (!network)
                found.push(
                    `${where}.interface ${server.interface}, has no IPv6 network${server.pool ? " that holds the pool" : ""}: EOS picks the subnet by the interface's address`
                );

            if ((server.dns?.length ?? 0) > EosDhcpServer.MAX_DNS)
                found.push(`${where}.dns, EOS takes ${EosDhcpServer.MAX_DNS} servers for a subnet: write ${EosDhcpServer.MAX_DNS} at most`);

            found.push(...EosDhcpServer.refusedLease(where, server.lease_time));

            if (network)
                for (const [other, rival] of serversV6.slice(0, index)) {
                    const rivalNetwork = Derive.dhcpv6Network(device, rival);
                    if (rivalNetwork && (Address.contains(rivalNetwork, network) || Address.contains(network, rivalNetwork)))
                        found.push(
                            `${where}.interface ${server.interface}, its network ${network} overlaps that of services.dhcpv6_server.${other}: EOS disables both subnets, so serve networks that don't overlap`
                        );
                }
        });

        return found;
    }

    private static indented(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    /** What the interface is written to hold, each address without its length. */
    private static addresses(device: Device, name: string): string[] {
        const settings = Derive.holders(device).find((holder) => holder.name === name)?.settings;
        return (settings?.addresses ?? []).map((entry) => (typeof entry === "string" ? entry : entry.address));
    }

    /** `0200.5e00.5301`, as EOS prints a MAC address, from `02:00:5E:00:53:01`. */
    private static mac(mac: string): string {
        const hex = mac.toLowerCase().replace(/:/g, "");
        const groups = hex.match(new RegExp(`.{${EosDhcpServer.MAC_GROUP}}`, "g")) ?? [];
        return groups.join(".");
    }

    /** `lease time 1 days 0 hours 30 minutes`, from seconds that are whole minutes. */
    private static lease(seconds: number): string {
        const minutes = seconds / EosDhcpServer.SECONDS_PER_MINUTE;
        const hours = Math.floor(minutes / EosDhcpServer.MINUTES_PER_HOUR);
        const days = Math.floor(hours / EosDhcpServer.HOURS_PER_DAY);

        return `lease time ${days} days ${hours % EosDhcpServer.HOURS_PER_DAY} hours ${minutes % EosDhcpServer.MINUTES_PER_HOUR} minutes`;
    }

    /** One subnet of an IPv4 server. EOS prints a subnet's reservations first, then its ranges, name, DNS servers, lease, and gateway. */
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

    /** One subnet of an IPv6 server: the network of its interface. */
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

    /** Keys EOS has no setting for. */
    private static refusedKeys(where: string, server: DhcpServer | Dhcpv6Server): string[] {
        const found: string[] = [];
        if (server.radius !== undefined) found.push(`${where}.radius, EOS's DHCP server asks no RADIUS server: remove it`);
        if (server.acct_interim_interval !== undefined)
            found.push(`${where}.acct_interim_interval, EOS's DHCP server sends no accounting: remove it`);

        if ("relay" in server && server.relay !== undefined)
            found.push(
                `${where}.relay ${server.relay}, EOS ties a subnet to its interface's address, and its manual names no way to serve the clients behind a relay: remove it`
            );
        if ("prefix_delegation" in server && server.prefix_delegation !== undefined)
            found.push(
                `${where}.prefix_delegation, EOS's prefix-delegation hands one block to one router and takes no length for each prefix: remove it, or delegate with a DHCPv6 server that does`
            );

        return found;
    }

    /** Where EOS answers: a routed port, a LAG, or a VLAN interface in the default VRF, with no DHCP relay of its own. */
    private static refusedInterface(device: Device, where: string, name: string): string[] {
        const found: string[] = [];
        const at = `${where}.interface ${name}`;

        if (device.interfaces?.loopback?.[name])
            found.push(`${at}, a loopback hears no clients: write a routed port, a LAG, or a VLAN interface`);
        // A Tunnel interface's block takes no `dhcp server` line from the render.
        if (device.interfaces?.gre?.[name])
            found.push(
                `${at}, a GRE tunnel, and Circuit doesn't serve DHCP there on EOS yet: write a routed port, a LAG, or a VLAN interface`
            );

        const port = device.interfaces?.ethernet?.[name] ?? device.interfaces?.lag?.[name];
        if (port && EosNames.isSwitched(port)) found.push(`${at}, switches: write the VLAN interface of its VLAN, or a routed port`);
        if (device.interfaces?.ethernet?.[name] && EosNames.isManagement(name))
            found.push(`${at}, the management port: EOS serves DHCP on routed ports, LAGs, and VLAN interfaces`);

        if (Derive.holders(device).find((holder) => holder.name === name)?.settings.vrf)
            found.push(`${at}, routes in a VRF, and Circuit doesn't serve DHCP there on EOS yet`);

        if (Object.values(device.services?.dhcp_relay ?? {}).some((relay) => relay.interface === name))
            found.push(`${at}, also has a DHCP relay: EOS serves no client on an interface that relays`);

        return found;
    }

    /** A lease in whole minutes, from one to 2000 days and 23 hours 59 minutes. */
    private static refusedLease(where: string, seconds: number | undefined): string[] {
        if (seconds === undefined) return [];

        const minutes = seconds / EosDhcpServer.SECONDS_PER_MINUTE;
        if (Number.isInteger(minutes) && minutes >= 1 && minutes <= EosDhcpServer.MAX_LEASE_MINUTES) return [];

        return [
            `${where}.lease_time ${seconds}, EOS takes a lease in whole minutes, up to ${EosDhcpServer.MAX_LEASE_DAYS} days and 23 hours 59 minutes: write seconds in that range`,
        ];
    }
}
