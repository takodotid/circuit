import { Address } from "../core/address";
import { Derive } from "../core/derive";
import type { Device, DhcpServer, Dhcpv6Server, Finding, IP, PrefixDelegation } from "../model";

type Report = (message: string) => void;
type Checker = (where: string, value: string) => void;

export class ServicesChecks {
    static readonly PPPOE_MTU = 1492;
    static readonly MIN_MTU = 576;
    private static readonly SLAAC_PREFIX_LENGTH = 64;
    private static readonly MIN_INTERIM_SECONDS = 60;

    static servers(where: string, servers: readonly { address: IP; source_address?: IP }[], report: Report, ip: Checker): void {
        const seen = new Set<string>();
        servers.forEach((server, index) => {
            const at = `${where}[${index}]`;
            ip(`${at}.address`, server.address);
            if (server.source_address !== undefined) ip(`${at}.source_address`, server.source_address);
            if (!Address.isValid(server.address)) return;

            const address = Address.canonical(server.address);
            if (seen.has(address)) report(`${at}: ${server.address} is in the list two times. Remove one of them.`);
            seen.add(address);

            const source = server.source_address;
            if (source && Address.isValid(source) && Address.family(source) !== Address.family(server.address))
                report(
                    `${at}.source_address ${source} and address ${server.address} are of different families. Write two IPv4 addresses or two IPv6 addresses.`
                );
        });
    }

    static warnings(device: Device): Finding[] {
        const holders = Derive.holders(device);
        const found: Finding[] = [];
        const warn = (message: string) => found.push({ level: "warning", device: device.name, message });

        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {})) {
            const holder = holders.find((each) => each.name === server.interface);
            if (!holder) continue;

            const where = `services.dhcpv6_server.${name}`;
            const ra = Derive.routerAdvertisement(holder.settings);
            const flag = server.pool ? "managed" : server.dns?.length && !server.prefix_delegation ? "other_config" : undefined;

            if (!ra)
                warn(
                    `${where}: ${holder.where} sends no router advertisements, thus hosts have no gateway and do not use the server. Write ipv6_ra: ${flag ? `{ ${flag}: true }` : "true"} on the interface.`
                );
            else if (flag === "managed" && !ra.managed)
                warn(
                    `${where} gives addresses, but ${holder.where}.ipv6_ra has no managed: true, thus hosts do not request them. Write managed: true there.`
                );
            else if (flag === "other_config" && !ra.managed && !ra.other_config)
                warn(
                    `${where} gives DNS servers, but ${holder.where}.ipv6_ra has no other_config: true, thus hosts do not request them. Write other_config: true there.`
                );
        }

        for (const [name, server] of Object.entries(device.services?.pppoe_server ?? {}))
            if (server.mtu === undefined)
                warn(
                    `services.pppoe_server.${name} has no mtu, thus the platform uses its default. This can be less than ${ServicesChecks.PPPOE_MTU}, the maximum of RFC 2516. Write mtu: ${ServicesChecks.PPPOE_MTU}.`
                );

        return found;
    }

    static check(device: Device, report: Report, cidr: Checker, ip: Checker): void {
        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {})) {
            const where = `services.dhcp_server.${name}`;
            ServicesChecks.leaseRadius(where, server, report, ip);
            if (server.relay !== undefined) ServicesChecks.relayAgent(`${where}.relay`, server.relay, report, ip);

            cidr(where, server.network);
            if (!Address.isCidr(server.network)) continue;
            if (Address.family(server.network) === "ipv6") {
                report(`${where}.network ${server.network} is IPv6. Move the server to services.dhcpv6_server.`);
                continue;
            }

            const reserved = (server.reservations ?? []).map((reservation) => reservation.address);
            const addresses = [server.gateway, ...server.pool, ...reserved];

            for (const address of addresses) {
                if (!Address.contains(server.network, address))
                    report(`${where}: ${address} is not in ${server.network}. Write an address of this network.`);
            }
        }

        for (const [name, relay] of Object.entries(device.services?.dhcp_relay ?? {}))
            if (
                relay.relay_agent_information &&
                !relay.servers.some((server) => Address.isValid(server) && Address.family(server) === "ipv4")
            )
                report(
                    `services.dhcp_relay.${name}.relay_agent_information sends Option 82 only to IPv4 servers, but servers has no IPv4 server. Add one, or remove relay_agent_information.`
                );

        ServicesChecks.dhcpv6(device, report);
        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {}))
            ServicesChecks.leaseRadius(`services.dhcpv6_server.${name}`, server, report, ip);
        ServicesChecks.pppoe(device, report, ip);

        const allow = device.management?.allow;
        if (Array.isArray(allow)) for (const prefix of allow) if (!Address.isValid(prefix)) cidr("management.allow", prefix);

        const snmp = device.monitoring?.snmp;
        if (snmp && !snmp.community && !snmp.users) report("monitoring.snmp has no community and no user. Write community or users.");

        (snmp?.traps ?? []).forEach((target, index) => {
            const where = `monitoring.snmp.traps[${index}]`;
            ip(`${where}.address`, target.address);
            if (Boolean(target.community) === Boolean(target.user))
                report(`${where} must have only one of community and user. For version 2c, write community. For version 3, write user.`);
        });

        const flow = device.monitoring?.flow_export;
        for (const key of ["active_timeout", "idle_timeout"] as const) {
            const seconds = flow?.[key];
            if (seconds === undefined) continue;

            const where = `monitoring.flow_export.${key}`;
            if (!Number.isInteger(seconds) || seconds < 1) report(`${where} ${seconds} is not an integer of 1 or more, in seconds.`);
            if (flow?.protocol === "sflow")
                report(
                    `${where} has no effect, because sFlow sends packet samples and not flows. Remove it, or write protocol: "netflow-v9" or "ipfix".`
                );
        }

        ServicesChecks.probes(device, report, ip);
    }

    private static relayAgent(where: string, relay: IP, report: Report, ip: Checker): void {
        ip(where, relay);
        if (Address.isValid(relay) && Address.family(relay) === "ipv6")
            report(
                `${where} ${relay} is IPv6, but a DHCP request contains the IPv4 address of the relay (giaddr). Write the IPv4 address of the relay.`
            );
    }

    private static probes(device: Device, report: Report, ip: Checker): void {
        for (const [name, probe] of Object.entries(device.monitoring?.probes ?? {})) {
            const where = `monitoring.probes.${name}`;
            ip(`${where}.target`, probe.target);
            if (probe.source_address !== undefined) ip(`${where}.source_address`, probe.source_address);
            if (!Number.isInteger(probe.interval) || probe.interval < 1)
                report(`${where}.interval ${probe.interval} is not an integer of 1 or more, in seconds.`);

            const source = probe.source_address;
            if (
                source &&
                Address.isValid(source) &&
                Address.isValid(probe.target) &&
                Address.family(source) !== Address.family(probe.target)
            )
                report(
                    `${where}.source_address ${source} and target ${probe.target} are of different families. Write two IPv4 addresses or two IPv6 addresses.`
                );
        }
    }

    private static dhcpv6(device: Device, report: Report): void {
        const isIpv6 = (address: string) => Address.isValid(address) && Address.family(address) === "ipv6";
        const serverOf = new Map<string, string>();

        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {})) {
            const where = `services.dhcpv6_server.${name}`;
            const other = serverOf.get(server.interface);
            if (other)
                report(
                    `${where} and services.dhcpv6_server.${other} are on the same interface, ${server.interface}. Keep one server for each interface.`
                );
            serverOf.set(server.interface, name);

            if (!server.pool && !server.prefix_delegation && !server.dns?.length)
                report(`${where} has no data for hosts. Write pool, prefix_delegation, or dns.`);

            for (const address of [...(server.pool ?? []), ...(server.dns ?? [])]) {
                if (!isIpv6(address)) report(`${where}: '${address}' is not an IPv6 address, such as 2001:db8:100:20::1000.`);
            }

            if (server.pool?.every(isIpv6)) {
                const [first, last] = server.pool;
                const networks = Derive.ipv6Networks(Derive.settings(device, server.interface) ?? {});
                if (Address.toNumber(first)! > Address.toNumber(last)!)
                    report(
                        `${where}.pool has the first address ${first}, which is after the last address ${last}. Write the lower address first.`
                    );
                else if (!networks.length)
                    report(
                        `${where}.pool: ${server.interface} has no IPv6 address. Give it an address in the network that contains the pool.`
                    );
                else if (!Derive.dhcpv6Network(device, server))
                    report(
                        `${where}.pool ${first} to ${last} is not in an IPv6 network of ${server.interface}. Write addresses from one of ${networks.join(", ")}.`
                    );
            }

            if (server.prefix_delegation) ServicesChecks.delegation(`${where}.prefix_delegation`, server.prefix_delegation, report);

            if (server.lease_time !== undefined && (!Number.isInteger(server.lease_time) || server.lease_time <= 0))
                report(`${where}.lease_time ${server.lease_time} is not an integer of 1 or more, in seconds.`);
        }
    }

    private static delegation(at: string, delegation: PrefixDelegation, report: Report): void {
        if (!Address.isCidr(delegation.pool) || Address.family(delegation.pool) !== "ipv6") {
            report(`${at}.pool '${delegation.pool}' is not an IPv6 prefix, such as 2001:db8:100:8000::/49.`);
            return;
        }

        const { len } = Address.split(delegation.pool);
        const most = Address.bits("ipv6");
        if (Address.prefixOf(delegation.pool) !== Address.canonical(delegation.pool))
            report(`${at}.pool ${delegation.pool} has bits after its length. Write ${Address.prefixOf(delegation.pool)}.`);
        if (!Number.isInteger(delegation.prefix_length) || delegation.prefix_length <= len || delegation.prefix_length > most)
            report(
                `${at}.prefix_length ${delegation.prefix_length} is not an integer from ${len + 1} to ${most}. Each delegated prefix must be a part of pool, which is a /${len}.`
            );
    }

    private static pppoe(device: Device, report: Report, ip: Checker): void {
        const isIpv4 = (address: string) => Address.isValid(address) && Address.family(address) === "ipv4";
        const answering = new Map<string, string>();

        for (const [name, server] of Object.entries(device.services?.pppoe_server ?? {})) {
            const where = `services.pppoe_server.${name}`;
            if (!server.interfaces.length)
                report(`${where}.interfaces is empty. Write the ports or the interfaces that connect to the subscribers.`);

            const service = server.service_name ?? "";
            for (const iface of server.interfaces) {
                const other = answering.get(`${iface} ${service}`);
                if (other)
                    report(
                        `${where} and services.pppoe_server.${other} are on the same interface, ${iface}. Give each server a different service_name.`
                    );
                answering.set(`${iface} ${service}`, name);
            }

            for (const [at, address] of [
                ["local_address", server.local_address],
                ...server.pool.map((address) => ["pool", address] as const),
                ...(server.dns ?? []).map((address) => ["dns", address] as const),
            ] as const)
                if (!isIpv4(address)) report(`${where}.${at}: '${address}' is not an IPv4 address, such as 192.0.2.1.`);

            const [first, last] = server.pool.map((address) => (isIpv4(address) ? Address.toNumber(address)! : null));
            const local = isIpv4(server.local_address) ? Address.toNumber(server.local_address)! : null;
            if (first !== null && first !== undefined && last !== null && last !== undefined) {
                if (first > last)
                    report(
                        `${where}.pool has the first address ${server.pool[0]}, which is after the last address ${server.pool[1]}. Write the lower address first.`
                    );
                else if (local !== null && local >= first && local <= last)
                    report(`${where}.local_address ${server.local_address} is in pool. Write a pool that does not contain it.`);
            }

            const { mtu } = server;
            if (mtu !== undefined && (!Number.isInteger(mtu) || mtu < ServicesChecks.MIN_MTU || mtu > ServicesChecks.PPPOE_MTU))
                report(
                    `${where}.mtu ${mtu} is not an integer from ${ServicesChecks.MIN_MTU} to ${ServicesChecks.PPPOE_MTU}, which is the maximum of RFC 2516.`
                );
            ServicesChecks.interim(`${where}.acct_interim_interval`, server.acct_interim_interval, report);

            if (!server.radius.length) report(`${where}.radius is empty. Write the RADIUS servers that authenticate the subscribers.`);
            ServicesChecks.servers(`${where}.radius`, server.radius, report, ip);
            if (server.prefix_delegation) ServicesChecks.delegation(`${where}.prefix_delegation`, server.prefix_delegation, report);
            if (server.slaac)
                ServicesChecks.sessionPrefixes(`${where}.slaac.pool`, server.slaac.pool, server.prefix_delegation?.pool, report);
        }
    }

    private static sessionPrefixes(at: string, pool: string, delegated: string | undefined, report: Report): void {
        if (!Address.isCidr(pool) || Address.family(pool) !== "ipv6") {
            report(`${at} '${pool}' is not an IPv6 prefix, such as 2001:db8:100:1000::/52.`);
            return;
        }

        const { len } = Address.split(pool);
        if (Address.prefixOf(pool) !== Address.canonical(pool))
            report(`${at} ${pool} has bits after its length. Write ${Address.prefixOf(pool)}.`);
        if (len >= ServicesChecks.SLAAC_PREFIX_LENGTH)
            report(`${at} ${pool} does not contain more than one /64. Write a larger prefix, which contains a /64 for each session.`);
        if (delegated && Address.isCidr(delegated) && (Address.contains(pool, delegated) || Address.contains(delegated, pool)))
            report(`${at} ${pool} has some of the addresses of prefix_delegation.pool ${delegated}. Give each a different prefix.`);
    }

    private static leaseRadius(where: string, server: DhcpServer | Dhcpv6Server, report: Report, ip: Checker): void {
        if (server.radius) {
            if (!server.radius.length) report(`${where}.radius is empty. Write the RADIUS servers for the leases, or remove radius.`);
            ServicesChecks.servers(`${where}.radius`, server.radius, report, ip);
        } else if (server.acct_interim_interval !== undefined)
            report(`${where}.acct_interim_interval is set without radius. Write the RADIUS servers that get the reports, or remove it.`);
        ServicesChecks.interim(`${where}.acct_interim_interval`, server.acct_interim_interval, report);
    }

    private static interim(where: string, interval: number | undefined, report: Report): void {
        if (interval !== undefined && (!Number.isInteger(interval) || interval < ServicesChecks.MIN_INTERIM_SECONDS))
            report(
                `${where} ${interval} is not an integer of ${ServicesChecks.MIN_INTERIM_SECONDS} or more, in seconds. This is the minimum of RFC 2869.`
            );
    }
}
