import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import type { Device, DhcpServer } from "../../model";
import type { Entry, Group } from "../line-diff";

export class RaisecomRosServices {
    private static readonly POOL_NAME = 16;

    private static readonly LEASE_MINUTES = { min: 30, max: 10_080, default: 30 };
    private static readonly SECONDS_PER_MINUTE = 60;

    private static readonly MAX_DNS = 2;

    private static readonly TRAP_PORT = 162;

    static readonly POOL = /^ip dhcp server pool (\S+)$/;

    static readonly RELAY = ["ip dhcp relay", "ip dhcp relay information option"];

    static pools(device: Device): string[] {
        const lines: string[] = [];

        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {})) {
            const [first, last] = server.pool;
            const [dns, secondary] = server.dns ?? [];
            lines.push(
                `ip dhcp server pool ${name}`,
                `  address ${first} ${last} mask ${Address.netmask(Address.split(server.network).len)}`,
                `  gateway ${server.gateway}`,
                ...(dns ? [`  dns-server ${dns}`] : []),
                ...(secondary ? [`  dns-server ${secondary} secondary`] : []),
                ...RaisecomRosServices.lease(server),
                "!"
            );
        }

        return lines;
    }

    static reservations(device: Device): string[] {
        return Object.entries(device.services?.dhcp_server ?? {}).flatMap(([name, server]) =>
            (server.reservations ?? []).map(
                (reservation) => `ip dhcp static-bind ${reservation.address} ${RaisecomRosServices.mac(reservation.mac)} ${name}`
            )
        );
    }

    static interfaceLines(device: Device, name: string): string[] {
        const serves = Object.values(device.services?.dhcp_server ?? {}).some((server) => server.interface === name);
        const relays = Object.values(device.services?.dhcp_relay ?? {}).filter((relay) => relay.interface === name);

        return [
            ...(serves ? ["ip dhcp server"] : []),
            ...(relays.length ? ["ip dhcp relay"] : []),
            ...relays.flatMap((relay) => relay.servers.map((server) => `ip dhcp relay target-ip ${server}`)),
        ];
    }

    static relayGlobal(device: Device): string[] {
        const relays = Object.values(device.services?.dhcp_relay ?? {});
        if (!relays.length) return [];
        return relays.some((relay) => relay.relay_agent_information) ? RaisecomRosServices.RELAY : [RaisecomRosServices.RELAY[0]!];
    }

    static trapHosts(device: Device): string[] {
        return (device.monitoring?.snmp?.traps ?? []).map((target) => {
            const who = target.user
                ? `version 3 authpriv ${target.user}`
                : `version 2c ${target.community ? Secrets.marker(target.community) : ""}`;
            const port = target.port !== undefined && target.port !== RaisecomRosServices.TRAP_PORT ? ` udpport ${target.port}` : "";
            const address = Address.family(target.address) === "ipv6" ? Address.canonical(target.address).toUpperCase() : target.address;
            return `snmp-server host ${address} ${who}${port}`;
        });
    }

    static binds(entries: readonly Entry[], pool: string): string[] {
        return entries
            .filter((entry) => !entry.path.length && entry.line.startsWith("ip dhcp static-bind ") && entry.line.endsWith(` ${pool}`))
            .map((entry) => entry.line);
    }

    static reservationSteps(groups: Group[], existing: readonly Entry[], wanted: readonly Entry[]): string[] {
        const reservations: string[] = [];
        const top = groups.find((group) => !group.path.length);

        if (top) {
            reservations.push(...top.add.filter((line) => line.startsWith("ip dhcp static-bind ")));
            top.add = top.add.filter((line) => !line.startsWith("ip dhcp static-bind "));
        }

        for (const pool of groups.flatMap((group) => RaisecomRosServices.POOL.exec(group.path[0] ?? "")?.[1] ?? [])) {
            const released = RaisecomRosServices.binds(existing, pool);
            if (top) top.remove = top.remove.filter((line) => !released.includes(line));
            for (const line of RaisecomRosServices.binds(wanted, pool)) if (!reservations.includes(line)) reservations.push(line);
        }

        return reservations;
    }

    static experimental(device: Device): string[] {
        const found: string[] = [];
        for (const name of Object.keys(device.services?.dhcp_server ?? {})) found.push(`services.dhcp_server.${name}`);
        for (const name of Object.keys(device.services?.dhcp_relay ?? {})) found.push(`services.dhcp_relay.${name}`);
        return found;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const vlanInterface = (name: string) => device.interfaces?.vlan_interface?.[name];

        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {})) {
            const where = `services.dhcp_server.${name}`;
            found.push(...RaisecomRosServices.server(where, name, server));
            if (!vlanInterface(server.interface))
                found.push(
                    `${where}.interface ${server.interface}: Circuit tested a DHCP server only on a VLAN interface. Write a VLAN interface.`
                );
            else if (vlanInterface(server.interface)?.vrf)
                found.push(
                    `${where}.interface ${server.interface} in a VRF: Circuit did not test a DHCP server in a VRF. Write an interface that is not in a VRF.`
                );
        }

        for (const [name, relay] of Object.entries(device.services?.dhcp_relay ?? {})) {
            const where = `services.dhcp_relay.${name}`;
            if (!vlanInterface(relay.interface))
                found.push(
                    `${where}.interface ${relay.interface}: Circuit tested a DHCP relay only on a VLAN interface. Write a VLAN interface.`
                );
            else if (vlanInterface(relay.interface)?.vrf)
                found.push(
                    `${where}.interface ${relay.interface} in a VRF: Circuit did not test a DHCP relay in a VRF. Write an interface that is not in a VRF.`
                );
            for (const server of relay.servers)
                if (Address.family(server) === "ipv6")
                    found.push(`${where}.servers ${server}: Circuit writes only IPv4 servers on Raisecom ROS. Remove this server.`);
        }

        for (const name of Object.keys(device.services?.dhcpv6_server ?? {}))
            found.push(
                `services.dhcpv6_server.${name}: Circuit writes only IPv4 addresses on the interfaces of Raisecom ROS. Remove this server.`
            );

        for (const [index, target] of (device.monitoring?.snmp?.traps ?? []).entries())
            if (!target.user && !target.community)
                found.push(`monitoring.snmp.traps[${index}]: A trap receiver needs community or user. Write one of them.`);

        return found;
    }

    private static server(where: string, name: string, server: DhcpServer): string[] {
        const found: string[] = [];
        if (name.length > RaisecomRosServices.POOL_NAME || /\s/.test(name))
            found.push(
                `${where}: A pool name has a maximum of ${RaisecomRosServices.POOL_NAME} characters and no spaces. Write a different name.`
            );
        if ((server.dns?.length ?? 0) > RaisecomRosServices.MAX_DNS)
            found.push(`${where}.dns: A pool gives a maximum of ${RaisecomRosServices.MAX_DNS} DNS servers. Remove the others.`);
        if (server.relay) found.push(`${where}.relay: Circuit did not test a DHCP server for the clients of a relay. Remove relay.`);
        if (server.radius || server.acct_interim_interval !== undefined)
            found.push(
                `${where}.radius: The DHCP server of the switch sends no request to a RADIUS server. Remove radius and acct_interim_interval.`
            );

        const seconds = server.lease_time;
        const { min, max } = RaisecomRosServices.LEASE_MINUTES;
        if (seconds !== undefined) {
            const minutes = seconds / RaisecomRosServices.SECONDS_PER_MINUTE;
            if (!Number.isInteger(minutes) || minutes < min || minutes > max)
                found.push(
                    `${where}.lease_time ${seconds}: The lease must be full minutes, from ${min * RaisecomRosServices.SECONDS_PER_MINUTE} to ${max * RaisecomRosServices.SECONDS_PER_MINUTE} seconds. Write a value in this range.`
                );
        }

        return found;
    }

    private static lease(server: DhcpServer): string[] {
        if (server.lease_time === undefined) return [];
        const minutes = server.lease_time / RaisecomRosServices.SECONDS_PER_MINUTE;
        return minutes === RaisecomRosServices.LEASE_MINUTES.default ? [] : [`  lease expired ${minutes}`];
    }

    private static mac(mac: string): string {
        const hex = mac.toLowerCase().replace(/[^0-9a-f]/g, "");
        return [hex.slice(0, 4), hex.slice(4, 8), hex.slice(8, 12)].join(".");
    }
}
