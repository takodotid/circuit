import { Address } from "../../core/address";
import type { DhcpServer, Dhcpv6Server, Device } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsDhcp {
    private static readonly PD_POOL_SUFFIX = "-pd";

    private static readonly DNS_OPTION_SUFFIX = "-dns";

    private static readonly DNS_SERVERS_OPTION = 23;

    private static readonly SERVICE = "dhcp";

    static render(render: RouterOsRender, device: Device): void {
        RouterOsDhcp.servers(render, device);
        RouterOsDhcp.radius(render, device);
        RouterOsDhcp.relays(render, device);
        RouterOsDhcp.ipv6Servers(render, device);
    }

    static poolPrefix(pool: readonly [string, string]): string | undefined {
        const [first, last] = pool.map((address) => Address.toNumber(address));
        if (first === null || last === null || first === undefined || last === undefined) return undefined;
        const prefixes = Address.prefixesBetween(first, last, "ipv6");
        return prefixes.length === 1 ? prefixes[0] : undefined;
    }

    private static servers(render: RouterOsRender, device: Device): void {
        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {})) {
            const [first, last] = server.pool;
            render.add("/ip pool", "add", { name, ranges: `${first}-${last}` });
            render.add("/ip dhcp-server", "add", {
                "address-pool": name,
                interface: render.name(server.interface),
                "lease-time": server.lease_time ? RouterOsSyntax.duration(server.lease_time) : undefined,
                name,
                relay: server.relay,
                "use-radius": server.radius && "yes",
            });
            render.add("/ip dhcp-server network", "add", {
                address: server.network,
                "dns-server": server.dns?.join(","),
                gateway: server.gateway,
            });

            for (const reservation of server.reservations ?? []) {
                render.add("/ip dhcp-server lease", "add", {
                    address: reservation.address,
                    comment: reservation.description,
                    "mac-address": reservation.mac,
                    server: name,
                });
            }
        }
    }

    private static radius(render: RouterOsRender, device: Device): void {
        const [first] = RouterOsDhcp.withRadius(device);
        if (!first) return;

        const [, shared] = first;
        render.radius(shared.radius ?? [], RouterOsDhcp.SERVICE);
        if (shared.acct_interim_interval !== undefined)
            render.add("/ip dhcp-server config", "set", { "interim-update": RouterOsSyntax.duration(shared.acct_interim_interval) });
    }

    static poolGaps(device: Device): string[] {
        const found: string[] = [];
        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {})) {
            const [first, last] = (server.pool ?? []).map((address) => Address.toNumber(address));
            if (first === null || last === null || first === undefined || last === undefined || first > last) continue;
            if (RouterOsDhcp.poolPrefix(server.pool!)) continue;

            const [largest] = Address.prefixesBetween(first, last, "ipv6").sort((a, b) => Address.split(a).len - Address.split(b).len);
            const { first: low, last: high } = Address.range(largest!);
            found.push(
                `services.dhcpv6_server.${name}.pool: RouterOS gives addresses from one full prefix. Write the first and last address of one, such as ${Address.fromNumber(low, "ipv6")} and ${Address.fromNumber(high, "ipv6")} (${largest}).`
            );
        }
        return found;
    }

    static unsupported(device: Device): string[] {
        const addresses = RouterOsSyntax.entries(device.services?.dhcpv6_server)
            .filter(([, server]) => server.radius && server.pool)
            .map(
                ([name]) =>
                    `services.dhcpv6_server.${name}.radius with pool: With radius, RouterOS queries RADIUS only for delegated prefixes, and gives no addresses. Remove pool or radius.`
            );

        const [first, ...others] = RouterOsDhcp.withRadius(device);
        if (!first) return addresses;

        const [firstWhere, firstServer] = first;
        const shared = (server: DhcpServer | Dhcpv6Server) =>
            JSON.stringify([RouterOsSyntax.radiusServers(server.radius), server.acct_interim_interval]);
        const differ = others
            .filter(([, server]) => shared(server) !== shared(firstServer))
            .map(
                ([where]) =>
                    `${where}: RouterOS has one RADIUS setting for all its DHCP and DHCPv6 servers. Write the radius and acct_interim_interval of ${firstWhere}.`
            );
        return [...differ, ...addresses];
    }

    private static withRadius(device: Device): [string, DhcpServer | Dhcpv6Server][] {
        const v4 = RouterOsSyntax.entries(device.services?.dhcp_server);
        const v6 = RouterOsSyntax.entries(device.services?.dhcpv6_server);
        const servers: [string, DhcpServer | Dhcpv6Server][] = [
            ...v4.map(([name, server]): [string, DhcpServer] => [`services.dhcp_server.${name}`, server]),
            ...v6.map(([name, server]): [string, Dhcpv6Server] => [`services.dhcpv6_server.${name}`, server]),
        ];
        return servers.filter(([, server]) => server.radius);
    }

    private static relays(render: RouterOsRender, device: Device): void {
        for (const [name, relay] of Object.entries(device.services?.dhcp_relay ?? {})) {
            const interfaceName = render.name(relay.interface);
            const ipv4 = relay.servers.filter((server) => Address.family(server) === "ipv4");
            const ipv6 = relay.servers.filter((server) => Address.family(server) === "ipv6");
            if (ipv4.length)
                render.add("/ip dhcp-relay", "add", {
                    "add-relay-info": relay.relay_agent_information && "yes",
                    "dhcp-server": ipv4.join(","),
                    disabled: "no",
                    interface: interfaceName,
                    name,
                });
            if (ipv6.length) render.add("/ipv6 dhcp-relay", "add", { "dhcp-server": ipv6.join(","), interface: interfaceName, name });
        }
    }

    private static ipv6Servers(render: RouterOsRender, device: Device): void {
        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {})) {
            const delegation = server.prefix_delegation;
            const pdPool = `${name}${RouterOsDhcp.PD_POOL_SUFFIX}`;
            const dnsOption = `${name}${RouterOsDhcp.DNS_OPTION_SUFFIX}`;

            const prefix = server.pool && RouterOsDhcp.poolPrefix(server.pool);
            if (prefix) render.add("/ipv6 pool", "add", { name, prefix, "prefix-length": Address.bits("ipv6") });
            if (delegation)
                render.add("/ipv6 pool", "add", { name: pdPool, prefix: delegation.pool, "prefix-length": delegation.prefix_length });
            if (server.dns?.length)
                render.add("/ipv6 dhcp-server option", "add", {
                    code: RouterOsDhcp.DNS_SERVERS_OPTION,
                    name: dnsOption,
                    value: server.dns.map((address) => `'${address}'`).join(""),
                });

            render.add("/ipv6 dhcp-server", "add", {
                "address-pool": prefix && name,
                "dhcp-option": server.dns?.length && dnsOption,
                interface: render.name(server.interface),
                "lease-time": server.lease_time !== undefined && RouterOsSyntax.duration(server.lease_time),
                name,
                "prefix-pool": delegation && pdPool,
                "use-radius": server.radius && "yes",
            });
        }
    }
}
