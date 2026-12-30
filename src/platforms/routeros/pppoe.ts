import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, PppoeServer } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsPppoe {
    private static readonly BUILT_IN_PROFILES = ["default", "default-encryption"];

    private static readonly SERVICE = "ppp";

    private static readonly PD_POOL_SUFFIX = "-pd";

    private static readonly SLAAC_POOL_SUFFIX = "-slaac";

    private static readonly SLAAC_PREFIX_LENGTH = 64;

    static readonly SLAAC_LIST = "slaac";

    static clients(render: RouterOsRender, device: Device): void {
        const clients = RouterOsSyntax.entries(device.interfaces?.pppoe_client);
        for (const [name, client] of clients)
            render.add("/interface pppoe-client", "add", {
                comment: client.description,
                disabled: "no",
                interface: render.name(client.interface),
                "max-mru": client.mtu,
                "max-mtu": client.mtu,
                name,
                password: Secrets.marker(client.password),
                "service-name": client.service_name,
                user: client.user,
            });

        const slaac = clients.filter(([, client]) => client.slaac).map(([name]) => name);
        if (!slaac.length) return;
        render.add("/interface list", "add", { name: RouterOsPppoe.SLAAC_LIST });
        for (const name of slaac) render.add("/interface list member", "add", { interface: name, list: RouterOsPppoe.SLAAC_LIST });
        render.add("/ipv6 settings", "set", {
            "accept-router-advertisements": "yes",
            "accept-router-advertisements-on": RouterOsPppoe.SLAAC_LIST,
        });
    }

    static render(render: RouterOsRender, device: Device): void {
        RouterOsPppoe.delegation(render, device);

        const servers = RouterOsSyntax.entries(device.services?.pppoe_server);
        const [first] = servers;
        if (!first) return;

        for (const [name, server] of servers) {
            const [low, high] = server.pool;
            const delegation = server.prefix_delegation;
            const pdPool = `${name}${RouterOsPppoe.PD_POOL_SUFFIX}`;
            const slaacPool = `${name}${RouterOsPppoe.SLAAC_POOL_SUFFIX}`;
            render.add("/ip pool", "add", { name, ranges: `${low}-${high}` });
            if (delegation)
                render.add("/ipv6 pool", "add", { name: pdPool, prefix: delegation.pool, "prefix-length": delegation.prefix_length });
            if (server.slaac)
                render.add("/ipv6 pool", "add", {
                    name: slaacPool,
                    prefix: server.slaac.pool,
                    "prefix-length": RouterOsPppoe.SLAAC_PREFIX_LENGTH,
                });
            render.add("/ppp profile", "add", {
                "dhcpv6-pd-pool": delegation && pdPool,
                "dns-server": server.dns?.join(","),
                "interface-list": server.interface_set,
                "local-address": server.local_address,
                name,
                "remote-address": name,
                "remote-ipv6-prefix-pool": server.slaac && slaacPool,
            });
            for (const iface of server.interfaces)
                render.add("/interface pppoe-server server", "add", {
                    "default-profile": name,
                    disabled: "no",
                    interface: render.name(iface),
                    "max-mru": server.mtu,
                    "max-mtu": server.mtu,
                    "service-name": server.service_name,
                });
        }

        const [, shared] = first;
        render.radius(shared.radius, RouterOsPppoe.SERVICE);
        render.add("/ppp aaa", "set", {
            "interim-update": shared.acct_interim_interval !== undefined && RouterOsSyntax.duration(shared.acct_interim_interval),
            "use-radius": "yes",
        });
        if (shared.dynamic_authorization) render.add("/radius incoming", "set", { accept: "yes", vrf: shared.radius[0]?.vrf });
    }

    static unsupported(device: Device): string[] {
        const found = RouterOsPppoe.poolNames(device);
        const servers = RouterOsSyntax.entries(device.services?.pppoe_server);
        const [first] = servers;
        if (!first) return found;

        const [firstName, firstServer] = first;
        for (const [name, server] of servers.slice(1))
            if (RouterOsPppoe.shared(server) !== RouterOsPppoe.shared(firstServer))
                found.push(
                    `services.pppoe_server.${name}: RouterOS has one RADIUS setting for all its PPPoE servers. Write the radius, acct_interim_interval, and dynamic_authorization of services.pppoe_server.${firstName}.`
                );

        const vrfs = new Set(firstServer.radius.map((server) => server.vrf ?? "main"));
        if (firstServer.dynamic_authorization && vrfs.size > 1)
            found.push(
                `services.pppoe_server.${firstName}.dynamic_authorization with RADIUS servers in different VRFs: RouterOS accepts their requests only in one VRF. Put the RADIUS servers in one VRF, or remove dynamic_authorization.`
            );

        for (const [name] of servers) {
            for (const group of ["dhcp_server", "dhcpv6_server"] as const)
                if (device.services?.[group]?.[name])
                    found.push(
                        `services.pppoe_server.${name}: The name is also in services.${group}.${name}, and the address pool of each gets that name. Give each a different name.`
                    );
            if (RouterOsPppoe.BUILT_IN_PROFILES.includes(name))
                found.push(`services.pppoe_server.${name}: RouterOS has a PPP profile with this name. Give the server a different name.`);
        }

        return found;
    }

    private static delegation(render: RouterOsRender, device: Device): void {
        for (const [name, client] of RouterOsSyntax.entries(device.interfaces?.pppoe_client)) {
            const delegation = client.prefix_delegation;
            if (!delegation) continue;

            render.add("/ipv6 dhcp-client", "add", {
                interface: name,
                "pool-name": name,
                "prefix-hint": delegation.prefix
                    ? Address.canonical(delegation.prefix)
                    : delegation.prefix_length !== undefined && `::/${delegation.prefix_length}`,
                request: "prefix",
                "use-peer-dns": "no",
            });
            for (const [lan, address] of RouterOsSyntax.entries(delegation.interfaces)) {
                const ra = Derive.routerAdvertisement(Derive.settings(device, lan) ?? {});
                render.add("/ipv6 address", "add", {
                    address,
                    advertise: RouterOsSyntax.yesNo(ra && !ra.prefixes),
                    "from-pool": name,
                    interface: render.name(lan),
                });
            }
        }
    }

    private static poolNames(device: Device): string[] {
        const taken = new Map<string, string>();
        for (const [name, server] of RouterOsSyntax.entries(device.services?.dhcpv6_server)) {
            if (server.pool) taken.set(name, `services.dhcpv6_server.${name}`);
            if (server.prefix_delegation) taken.set(`${name}${RouterOsPppoe.PD_POOL_SUFFIX}`, `services.dhcpv6_server.${name}`);
        }
        for (const [name, server] of RouterOsSyntax.entries(device.services?.pppoe_server)) {
            if (server.prefix_delegation) taken.set(`${name}${RouterOsPppoe.PD_POOL_SUFFIX}`, `services.pppoe_server.${name}`);
            if (server.slaac) taken.set(`${name}${RouterOsPppoe.SLAAC_POOL_SUFFIX}`, `services.pppoe_server.${name}`);
        }

        return RouterOsSyntax.entries(device.interfaces?.pppoe_client).flatMap(([name, client]) => {
            const other = client.prefix_delegation && taken.get(name);
            return other
                ? [
                      `interfaces.pppoe_client.${name}: ${other} has an IPv6 pool with this name. The pool for the delegated prefix of the client also gets this name. Give the client a different name.`,
                  ]
                : [];
        });
    }

    private static shared(server: PppoeServer): string {
        return JSON.stringify([
            RouterOsSyntax.radiusServers(server.radius),
            server.acct_interim_interval,
            server.dynamic_authorization ?? false,
        ]);
    }
}
