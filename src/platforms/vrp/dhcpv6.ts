import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, Dhcpv6Server } from "../../model";
import type { Group } from "../line-diff";
import { VrpPolicies } from "./policies";
import { VrpRoutedPorts } from "./routed-ports";

export class VrpDhcpv6 {
    private static readonly NAME = /^[A-Za-z0-9_]+$/;

    private static readonly MAX_NAME_LENGTH = 31;

    private static readonly LIFETIME_S = { min: 60, max: 8_640_000 };

    private static readonly MAX_EXCLUDED = 1024n;

    private static readonly LONGEST_PREFIX = 127;

    private static readonly LISTED = /^(excluded-address|dns-server) /;

    static blocks(device: Device): string[] {
        const lines: string[] = [];

        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {})) {
            const body: string[] = [];

            if (server.pool) {
                const { prefix, excluded } = VrpDhcpv6.addresses(server.pool);
                const lease = server.lease_time;
                const lifetimes = lease === undefined ? "" : ` life-time ${lease} ${lease}`;
                body.push(`address prefix ${prefix}${lifetimes}`);
                for (const [first, last] of excluded) body.push(`excluded-address ${first === last ? first : `${first} to ${last}`}`);
            }

            for (const resolver of server.dns ?? []) body.push(`dns-server ${VrpPolicies.spell(resolver)}`);
            lines.push(`dhcpv6 pool ${name}`, ...body.map((line) => ` ${line}`), "#");
        }

        return lines;
    }

    static interfaceLines(device: Device, iface: string): string[] {
        return Object.entries(device.services?.dhcpv6_server ?? {})
            .filter(([, server]) => server.interface === iface)
            .map(([name]) => `dhcpv6 server ${name}`);
    }

    static serves(device: Device): boolean {
        return Object.keys(device.services?.dhcpv6_server ?? {}).length > 0;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const servers = Object.entries(device.services?.dhcpv6_server ?? {});
        const { min, max } = VrpDhcpv6.LIFETIME_S;

        for (const [name, server] of servers) {
            const where = `services.dhcpv6_server.${name}`;

            if (!VrpDhcpv6.NAME.test(name) || name.length > VrpDhcpv6.MAX_NAME_LENGTH)
                found.push(
                    `${where}: The name of a pool has only letters, digits, and '_', and a maximum of ${VrpDhcpv6.MAX_NAME_LENGTH} characters. The switch rejects a '-'. Write a different name.`
                );
            if (!device.interfaces?.vlan_interface?.[server.interface] && !VrpRoutedPorts.port(device, server.interface))
                found.push(
                    `${where}.interface: The switch runs a DHCPv6 server only on VLAN interfaces and routed ports. Write one of these.`
                );
            if (server.pool && Derive.dhcpv6Network(device, server)) {
                const { prefix, excluded } = VrpDhcpv6.addresses(server.pool);
                const left = excluded.reduce((sum, [first, last]) => sum + Address.toNumber(last)! - Address.toNumber(first)! + 1n, 0n);
                if (left > VrpDhcpv6.MAX_EXCLUDED)
                    found.push(
                        `${where}.pool: The pool does not contain ${left} addresses of ${prefix}. The switch gives the addresses of one prefix, and can skip a maximum of ${VrpDhcpv6.MAX_EXCLUDED}. Write a pool that fills a prefix fully or almost fully.`
                    );
            }
            if (server.prefix_delegation)
                found.push(`${where}.prefix_delegation: V200R005 delegates no prefixes. Remove prefix_delegation.`);

            const lease = server.lease_time;
            if (lease !== undefined && !server.pool)
                found.push(
                    `${where}.lease_time without pool: The switch has a lifetime only for the addresses of a pool. Write pool, or remove lease_time.`
                );
            if (lease !== undefined && !(Number.isInteger(lease) && lease >= min && lease <= max))
                found.push(
                    `${where}.lease_time: The switch accepts an integer number of seconds from ${min} to ${max}. Write a number in that range.`
                );
        }

        return found;
    }

    static undo(line: string, path: readonly string[]): string | undefined {
        if (!path[0]?.startsWith("dhcpv6 pool ")) return undefined;

        const range = /^address prefix (\S+)/.exec(line);
        if (range) return `undo address prefix ${range[1]}`;
        return VrpDhcpv6.LISTED.test(line) ? `undo ${line}` : undefined;
    }

    static head(line: string): string | undefined {
        if (VrpDhcpv6.LISTED.test(line)) return line;
        return /^address prefix \S+/.exec(line)?.[0];
    }

    static order(groups: Group[]): void {
        for (const group of groups) {
            if (group.path.length !== 1 || !group.path[0]!.startsWith("dhcpv6 pool ")) continue;
            const prefixes = group.remove.filter((line) => line.startsWith("address prefix "));
            group.remove = [...group.remove.filter((line) => !prefixes.includes(line)), ...prefixes];
        }
    }

    private static addresses(pool: NonNullable<Dhcpv6Server["pool"]>): { prefix: string; excluded: [string, string][] } {
        const [low, high] = pool.map((address) => Address.toNumber(address)!) as [bigint, bigint];
        const bits = Address.bits("ipv6");
        let length = VrpDhcpv6.LONGEST_PREFIX;
        while (length > 0 && low >> BigInt(bits - length) !== high >> BigInt(bits - length)) length--;

        const size = 1n << BigInt(bits - length);
        const first = (low / size) * size;
        const ranges: [bigint, bigint][] = [
            [first, low - 1n],
            [high + 1n, first + size - 1n],
        ];
        const spell = (value: bigint) => VrpPolicies.spell(Address.fromNumber(value, "ipv6"));

        return {
            prefix: `${spell(first)}/${length}`,
            excluded: ranges.filter(([from, to]) => from <= to).map(([from, to]) => [spell(from), spell(to)]),
        };
    }
}
