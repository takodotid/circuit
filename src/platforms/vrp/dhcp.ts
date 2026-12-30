import { Address } from "../../core/address";
import type { Device, DhcpServer, Port, VlanInterface } from "../../model";
import { LineDiff } from "../line-diff";
import type { Dialect, Group } from "../line-diff";
import { VrpRoutedPorts } from "./routed-ports";

export class VrpDhcp {
    private static readonly DEFAULT_LEASE_S = 86_400;

    private static readonly SECONDS_PER = { day: 86_400, hour: 3600, minute: 60 } as const;

    private static readonly MAX_LEASE_S = 999 * 86_400 + 23 * 3600 + 59 * 60;

    private static readonly MAX_DNS = 8;

    private static readonly MAX_NAME_LENGTH = 64;

    static blocks(device: Device): string[] {
        const lines: string[] = [];

        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {})) {
            const { addr, len } = Address.split(Address.prefixOf(server.network));
            const vrf = VrpDhcp.vlanInterface(device, server)?.vrf;
            const body = [
                ...(vrf ? [`vpn-instance ${vrf}`] : []),
                `gateway-list ${server.gateway}`,
                `network ${addr} mask ${Address.netmask(len)}`,
                ...(server.reservations ?? []).map(
                    (reservation) => `static-bind ip-address ${reservation.address} mac-address ${VrpDhcp.mac(reservation.mac)}`
                ),
                ...VrpDhcp.excluded(server).map(([first, last]) => `excluded-ip-address ${first === last ? first : `${first} ${last}`}`),
                ...VrpDhcp.lease(server.lease_time),
                ...(server.dns?.length ? [`dns-list ${server.dns.join(" ")}`] : []),
            ];

            lines.push(`ip pool ${name}`, ...body.map((line) => ` ${line}`), "#");
        }

        return lines;
    }

    static rebuild(groups: Group[], desired: string, current: string, dialect: Dialect): void {
        const had = new Set(LineDiff.entries(current, dialect).flatMap((entry) => (entry.path.length ? [] : [entry.line])));
        const wanted = LineDiff.entries(desired, dialect);

        for (const group of groups) {
            const [header, ...deeper] = group.path;
            if (!header?.startsWith("ip pool ") || deeper.length || !had.has(header)) continue;
            if (![...group.add, ...group.remove].some((line) => /^(gateway-list|network) /.test(line))) continue;

            let top = groups.find((each) => each.path.length === 0);
            if (!top) {
                top = { path: [], remove: [], add: [] };
                groups.push(top);
            }

            top.remove.push(header);
            group.remove = [];
            group.add = wanted.filter((entry) => entry.path.length === 1 && entry.path[0] === header).map((entry) => entry.line);
        }
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {})) {
            const where = `services.dhcp_server.${name}`;
            const iface = VrpDhcp.vlanInterface(device, server);

            if (!/^[A-Za-z0-9_.-]+$/.test(name) || name.length > VrpDhcp.MAX_NAME_LENGTH)
                found.push(
                    `${where}: The name of a pool has only letters, digits, '-', '_', and '.', and a maximum of ${VrpDhcp.MAX_NAME_LENGTH} characters. Write a different name.`
                );
            if (!iface)
                found.push(
                    `${where}.interface: The switch runs a DHCP server only on VLAN interfaces and routed ports. Write one of these.`
                );
            else if (server.relay !== undefined && !Address.contains(server.network, server.relay))
                found.push(
                    `${where}.relay: This address is not in ${server.network}. The switch uses the address of the relay to select a pool. Write the network of the relay.`
                );
            else if (server.relay === undefined && !VrpDhcp.holdsNetwork(iface, server.network))
                found.push(
                    `${where}.interface: The interface has no address in ${server.network}. The switch uses that address to select a pool. Write an interface with an address in that network.`
                );
            if ((server.dns?.length ?? 0) > VrpDhcp.MAX_DNS)
                found.push(`${where}.dns: The switch accepts a maximum of ${VrpDhcp.MAX_DNS} servers. Remove the others.`);
            if (server.dns?.some((resolver) => Address.family(resolver) === "ipv6"))
                found.push(`${where}.dns: DHCP gives only IPv4 servers to a client. Remove the IPv6 servers.`);

            (server.reservations ?? []).forEach((reservation, index) => {
                if (reservation.description)
                    found.push(
                        `${where}.reservations[${index}].description: A static binding on the switch has no description. Remove description.`
                    );
            });

            const lease = server.lease_time;
            if (lease !== undefined && (lease % VrpDhcp.SECONDS_PER.minute !== 0 || lease <= 0 || lease > VrpDhcp.MAX_LEASE_S))
                found.push(
                    `${where}.lease_time: The switch accepts an integer number of minutes, to a maximum of 999 days, 23 hours, and 59 minutes. Write a multiple of 60 in that range.`
                );
        }

        return found;
    }

    private static lease(seconds: number | undefined): string[] {
        if (seconds === undefined || seconds === VrpDhcp.DEFAULT_LEASE_S) return [];

        const { day, hour, minute } = VrpDhcp.SECONDS_PER;
        const days = Math.floor(seconds / day);
        const hours = Math.floor((seconds % day) / hour);
        const minutes = Math.floor((seconds % hour) / minute);
        return [`lease day ${days} hour ${hours} minute ${minutes}`];
    }

    private static mac(mac: string): string {
        const hex = mac.toLowerCase().replace(/[^0-9a-f]/g, "");
        return [hex.slice(0, 4), hex.slice(4, 8), hex.slice(8, 12)].join("-");
    }

    private static excluded(server: DhcpServer): [string, string][] {
        const { first: network, last: broadcast } = Address.range(Address.prefixOf(server.network));
        const [low, high] = server.pool.map((address) => Address.toNumber(address)!) as [bigint, bigint];
        const kept = [server.gateway, ...(server.reservations ?? []).map((reservation) => reservation.address)]
            .map((address) => Address.toNumber(address)!)
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

        let ranges: [bigint, bigint][] = [
            [network + 1n, low - 1n],
            [high + 1n, broadcast - 1n],
        ];

        for (const address of kept) {
            ranges = ranges.flatMap(([first, last]): [bigint, bigint][] =>
                address < first || address > last
                    ? [[first, last]]
                    : [
                          [first, address - 1n],
                          [address + 1n, last],
                      ]
            );
        }

        return ranges
            .filter(([first, last]) => first <= last)
            .map(([first, last]) => [Address.fromNumber(first, "ipv4"), Address.fromNumber(last, "ipv4")]);
    }

    private static vlanInterface(device: Device, server: DhcpServer): VlanInterface | Port | undefined {
        return device.interfaces?.vlan_interface?.[server.interface] ?? VrpRoutedPorts.port(device, server.interface);
    }

    private static holdsNetwork(iface: VlanInterface | Port, network: string): boolean {
        return (iface.addresses ?? []).some((entry) => {
            const address = typeof entry === "string" ? entry : entry.address;
            return Address.family(address) === "ipv4" && Address.prefixOf(address) === Address.prefixOf(network);
        });
    }
}
