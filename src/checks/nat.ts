import { Address } from "../core/address";
import { Derive } from "../core/derive";
import type { Device, NatRule, PoolNatRule } from "../model";

type Report = (message: string) => void;

type Mapping = { rule: PoolNatRule; label: string; key: string };

export class NatChecks {
    private static readonly ALLOCATIONS: readonly string[] = ["deterministic", "dynamic"] satisfies PoolNatRule["port_allocation"][];

    static check(device: Device, report: Report): void {
        const nat = device.firewall?.nat;
        const named = (rule: PoolNatRule) => `to_pool ${rule.to_pool}${rule.description ? ` (${rule.description})` : ""}`;
        const isPool = (rule: NatRule): rule is PoolNatRule => "to_pool" in rule;

        for (const rule of (nat?.destination ?? []).filter(isPool))
            report(`firewall.nat.destination, ${named(rule)}: a pool changes the source address. Move the rule to firewall.nat.source.`);

        const valid: Mapping[] = [];

        for (const rule of (nat?.source ?? []).filter(isPool)) {
            const where = `firewall.nat.source, ${named(rule)}`;
            if (!NatChecks.ALLOCATIONS.includes(rule.port_allocation)) {
                report(`${where} has no correct port_allocation. Write port_allocation: "deterministic" or port_allocation: "dynamic".`);
                continue;
            }
            const mapping =
                rule.port_allocation === "dynamic" ? NatChecks.dynamic(rule, where, report) : NatChecks.deterministic(rule, where, report);
            if (mapping) valid.push(mapping);
        }

        const mappings = [...new Map(valid.map((one) => [one.key, one])).values()];
        mappings.forEach((a, index) => {
            for (const b of mappings.slice(index + 1)) {
                if (!Address.contains(a.rule.to_pool, b.rule.to_pool) && !Address.contains(b.rule.to_pool, a.rule.to_pool)) continue;

                const fix =
                    a.rule.port_allocation === "dynamic" && b.rule.port_allocation === "dynamic" && a.rule.to_pool === b.rule.to_pool
                        ? "Write the same port_set_size, port_sets_per_subscriber, and port_set_timeout in the two rules. As an alternative, give each rule a different pool."
                        : "Give each a different pool.";
                report(
                    `firewall.nat.source: ${a.label} and ${b.label} have some of the same addresses, thus two subscribers can get the same ports. ${fix}`
                );
            }
        });
    }

    private static clean(where: string, field: string, prefix: string, report: Report): boolean {
        if (!Address.isCidr(prefix) || Address.family(prefix) !== "ipv4") {
            report(`${where}: ${field} ${prefix} is not an IPv4 prefix.`);
            return false;
        }
        if (Address.prefixOf(prefix) === prefix) return true;

        report(`${where}: ${field} ${prefix} has bits after its length. Write ${Address.prefixOf(prefix)}.`);
        return false;
    }

    private static whole(where: string, field: string, value: number, max: number, report: Report): boolean {
        if (Number.isInteger(value) && value >= 1 && value <= max) return true;

        report(`${where}: ${field} ${value} is not an integer from 1 to ${max}.`);
        return false;
    }

    private static deterministic(rule: PoolNatRule, where: string, report: Report): Mapping | undefined {
        const available = Derive.POOL_PORTS.max - Derive.POOL_PORTS.min + 1;
        const src = [rule.if?.src].flat()[0];

        if (rule.port_sets_per_subscriber !== undefined)
            report(`${where}: each subscriber of a deterministic pool has only one block. Remove port_sets_per_subscriber.`);
        if (rule.port_set_timeout !== undefined)
            report(`${where}: each subscriber of a deterministic pool has a permanent block. Remove port_set_timeout.`);
        if (!src) {
            report(`${where} has no if.src. Write the IPv4 prefix of the subscribers in if.src.`);
            return undefined;
        }
        const clean = [NatChecks.clean(where, "to_pool", rule.to_pool, report), NatChecks.clean(where, "if.src", src, report)];
        if (!clean.every(Boolean)) return undefined;

        const size = rule.port_set_size;
        if (!NatChecks.whole(where, "port_set_size", size, available, report)) return undefined;

        const perAddress = Derive.subscribersPerAddress(src, rule.to_pool);
        if (!perAddress) {
            const length = Address.split(src).len;
            report(
                `${where}: the pool has more addresses than if.src ${src} has subscribers. Write a to_pool with a length of /${length} or more.`
            );
            return undefined;
        }

        if (perAddress * size > available) {
            const fits = 2 ** Math.floor(Math.log2(Math.floor(available / size)));
            const pool = `a to_pool with a length of /${Address.split(src).len + Math.log2(fits)} or less`;
            report(
                `${where}: ${perAddress} subscribers on each pool address use ${perAddress} × ${size} = ${perAddress * size} ports. The maximum is ${available}, from ${Derive.POOL_PORTS.min} to ${Derive.POOL_PORTS.max}. Write port_set_size: ${Math.floor(available / perAddress)} or less, or write ${pool}.`
            );
            return undefined;
        }

        return { rule, label: `to_pool ${rule.to_pool} for ${src}`, key: `${rule.to_pool} ${src} ${size}` };
    }

    private static dynamic(rule: PoolNatRule, where: string, report: Report): Mapping | undefined {
        const available = Derive.POOL_PORTS.max - Derive.POOL_PORTS.min + 1;
        const size = rule.port_set_size;
        const sets = rule.port_sets_per_subscriber;
        const timeout = rule.port_set_timeout;

        if (!NatChecks.clean(where, "to_pool", rule.to_pool, report)) return undefined;
        if (timeout !== undefined && !(Number.isInteger(timeout) && timeout > 0)) {
            report(`${where}: port_set_timeout ${timeout} is not an integer of 1 or more, in seconds.`);
            return undefined;
        }
        if (sets === undefined) {
            report(`${where} has no port_sets_per_subscriber. Write the maximum number of blocks for one subscriber.`);
            return undefined;
        }
        const whole = [
            NatChecks.whole(where, "port_set_size", size, available, report),
            NatChecks.whole(where, "port_sets_per_subscriber", sets, available, report),
        ];
        if (!whole.every(Boolean)) return undefined;

        if (size * sets > available) {
            report(
                `${where}: ${sets} blocks of ${size} ports for one subscriber are ${size * sets} ports. The maximum on one pool address is ${available}, from ${Derive.POOL_PORTS.min} to ${Derive.POOL_PORTS.max}. Write port_sets_per_subscriber: ${Math.floor(available / size)} or less.`
            );
            return undefined;
        }

        return {
            rule,
            label: `to_pool ${rule.to_pool}, dynamic, ${sets} × ${size} ports${timeout === undefined ? "" : `, port_set_timeout ${timeout}`}`,
            key: `${rule.to_pool} dynamic ${size} ${sets} ${timeout}`,
        };
    }
}
