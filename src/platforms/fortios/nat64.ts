import type { Device, Finding, NatRule } from "../../model";
import { FortiOsFirewall } from "./firewall";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

type Nat64Rule = NatRule & { then: "nat64" };

export class FortiOsNat64 {
    private static readonly PREFIX_LENGTH = 96;

    static rules(device: Device): { rule: Nat64Rule; index: number }[] {
        return (device.firewall?.nat?.source ?? []).flatMap((rule, index) =>
            rule.then === "nat64" ? [{ rule: rule as Nat64Rule, index }] : []
        );
    }

    private static prefixOf(rule: Nat64Rule): string | undefined {
        const dst = FortiOsNames.single(rule.if?.dst);
        return dst && FortiOsNames.network(dst);
    }

    private static prefixes(device: Device): string[] {
        const dns64 = device.services?.dns64?.prefix;
        const all = [...FortiOsNat64.rules(device).map(({ rule }) => FortiOsNat64.prefixOf(rule)), dns64 && FortiOsNames.network(dns64)];
        return [...new Set(all.filter((prefix): prefix is string => prefix !== undefined))];
    }

    static render(root: FortiOsNode, device: Device): void {
        const [prefix] = FortiOsNat64.prefixes(device);
        if (!prefix) return;

        const settings = root.block("system nat64").set("status", "enable").set("nat64-prefix", prefix);
        if (device.services?.dns64) settings.set("always-synthesize-aaaa-record", "disable");

        const rules = FortiOsNat64.rules(device);
        if (!rules.length) return;

        const objects = FortiOsFirewall.objects(root, device);
        const policies = root.block("firewall policy64");

        rules.forEach(({ rule }, number) => {
            const match = rule.if;
            const entry = policies.entry(number + 1);
            const pool = "to_pool" in rule ? objects.blockPool(rule) : objects.pool(rule.to_address);

            entry.set("srcintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.in_interface)));
            entry.set("dstintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.out_interface)));
            entry.set("srcaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.src), match?.src_address_set, "ipv6")));
            entry.set("dstaddr", FortiOsTree.quote("all"));
            entry.set("action", "accept");
            entry.set("schedule", FortiOsTree.quote("always"));
            entry.set("service", FortiOsTree.quote("ALL"));
            entry.set("ippool", "enable");
            entry.set("poolname", FortiOsTree.quote(pool));
            if (rule.description) entry.set("comments", FortiOsTree.quote(rule.description));
        });
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const rules = FortiOsNat64.rules(device);

        for (const { rule, index } of rules) {
            const where = `firewall.nat.source[${index}]`;
            const prefix = FortiOsNat64.prefixOf(rule);
            if (prefix && !prefix.endsWith(`/${FortiOsNat64.PREFIX_LENGTH}`))
                found.push(
                    `${where}.if.dst ${prefix}: FortiOS 6.2 accepts only a NAT64 prefix of /${FortiOsNat64.PREFIX_LENGTH}. Write a prefix of that length.`
                );

            for (const field of ["protocol", "src_port", "dst_port"] as const)
                if (rule.if?.[field] !== undefined)
                    found.push(
                        `${where}.if.${field}: The NAT64 policy that Circuit writes on FortiOS translates all protocols. Remove ${field}.`
                    );
        }

        const dns64 = device.services?.dns64;
        if (dns64 && !FortiOsNames.network(dns64.prefix).endsWith(`/${FortiOsNat64.PREFIX_LENGTH}`))
            found.push(
                `services.dns64.prefix ${dns64.prefix}: FortiOS 6.2 accepts only a NAT64 prefix of /${FortiOsNat64.PREFIX_LENGTH}. Write a prefix of that length.`
            );

        const prefixes = FortiOsNat64.prefixes(device);
        const holders = dns64 ? "firewall.nat.source and services.dns64" : "firewall.nat.source";
        if (prefixes.length > 1)
            found.push(
                `${holders}, NAT64 prefixes ${prefixes.join(", ")}: A VDOM has only one prefix for NAT64 and DNS64. Write the same prefix in each.`
            );

        if (rules.length && device.services?.dns_server && !dns64)
            found.push(
                `services.dns_server with a nat64 rule, without services.dns64: When NAT64 is on, the DNS server of FortiOS is also DNS64. Write services.dns64 with the prefix of the rule.`
            );

        return found;
    }

    static warnings(device: Device): Finding[] {
        const forward = device.firewall?.filter?.forward;
        const filters = Boolean(forward?.rules?.length) || forward?.default_action === "drop";
        if (!filters || !FortiOsNat64.rules(device).length) return [];

        return [
            {
                level: "warning",
                device: device.name,
                message:
                    "firewall.nat.source, nat64: FortiOS examines NAT64 traffic only with its NAT64 policies. Thus firewall.filter.forward does not filter it. A nat64 rule accepts all the traffic that its if matches.",
            },
        ];
    }

    static experimental(device: Device): string[] {
        const found = FortiOsNat64.rules(device).map(({ index }) => `firewall.nat.source[${index}].then nat64`);
        if (device.services?.dns64) found.push("services.dns64");
        return found;
    }
}
