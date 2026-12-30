import { Derive } from "../../core/derive";
import type { Device, Family, Limit } from "../../model";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

export class FortiOsShaping {
    static readonly FACTORY_SHAPERS = ["high-priority", "medium-priority", "low-priority", "guarantee-100kbps", "shared-1M-pipe"];

    private static readonly UNITS: readonly (readonly [string, number])[] = [
        ["gbps", 1e9],
        ["mbps", 1e6],
        ["kbps", 1e3],
    ];
    private static readonly DEFAULT_UNIT = "kbps";

    static render(root: FortiOsNode, device: Device): void {
        const shapers = root.block("firewall shaper traffic-shaper");
        const policies = root.block("firewall shaping-policy");
        let id = 0;

        for (const { name, rateLimit } of Derive.rateLimited(device)) {
            const iface = FortiOsNames.of(device, name);
            const [inLimit, outLimit] = [Derive.oneRate(rateLimit.input), Derive.oneRate(rateLimit.output)];
            const input = inLimit && FortiOsShaping.shaper(shapers, `rate-limit-${iface}-in`, inLimit);
            const output = outLimit && FortiOsShaping.shaper(shapers, `rate-limit-${iface}-out`, outLimit);

            for (const family of ["ipv4", "ipv6"] as const) {
                const from = FortiOsShaping.policy(policies.entry(++id), `rate-limit-${iface}-from`, family, input, output);
                from.set("srcintf", FortiOsTree.quote(iface)).set("dstintf", FortiOsTree.quote("any"));
                const to = FortiOsShaping.policy(policies.entry(++id), `rate-limit-${iface}-to`, family, output, input);
                to.set("srcintf", FortiOsTree.quote("any")).set("dstintf", FortiOsTree.quote(iface));
            }
        }
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const management = new Set(device.system?.vdoms?.management?.interfaces ?? []);

        for (const { where, name, rateLimit } of Derive.rateLimited(device)) {
            if (FortiOsNames.isTransparent(device))
                found.push(`${where}.rate_limit: Circuit does not build this in transparent mode at this time. Remove it.`);
            if (management.has(name))
                found.push(
                    `${where}.rate_limit: Circuit does not build this on an interface of the management VDOM at this time. Remove it.`
                );
            const perPrefix = `${where}.rate_limit.per_prefix`;
            if (rateLimit.per_prefix)
                found.push(
                    `${perPrefix}: The \`per-ip-shaper\` of FortiOS 6.2 counts a session for the address that started it. If the far end starts the session, the limit applies to the incorrect address. Remove this limit.`
                );

            for (const direction of ["input", "output"] as const) {
                if (rateLimit[direction] && !Derive.oneRate(rateLimit[direction]))
                    found.push(
                        `${where}.rate_limit.${direction}, two rates: The shaper of a FortiGate marks packets by the measured rate, and has no burst. It does not use the two buckets of RFC 2698. Write one rate.`
                    );
                const limit = Derive.oneRate(rateLimit[direction]);
                if (!limit) continue;
                const { rate, burst } = Derive.limit(limit);
                if (burst !== undefined)
                    found.push(`${where}.rate_limit.${direction}.bc: The shaper of a FortiGate has no burst setting. Write only the rate.`);
                if (!FortiOsShaping.bandwidth(Derive.bitsPerSecond(rate)))
                    found.push(`${where}.rate_limit.${direction}: FortiOS accepts only an integer rate in kbit/s. Write a different rate.`);
            }
        }

        return found;
    }

    private static shaper(shapers: FortiOsNode, name: string, limit: Limit): string {
        const [unit, amount] = FortiOsShaping.bandwidth(Derive.bitsPerSecond(Derive.limit(limit).rate)) ?? [FortiOsShaping.DEFAULT_UNIT, 0];
        const entry = shapers.entry(name).set("maximum-bandwidth", amount);
        if (unit !== FortiOsShaping.DEFAULT_UNIT) entry.set("bandwidth-unit", unit);
        return name;
    }

    private static bandwidth(bits: number): readonly [string, number] | undefined {
        const unit = FortiOsShaping.UNITS.find(([, scale]) => Number.isInteger(bits / scale));
        return unit && [unit[0], bits / unit[1]];
    }

    private static policy(entry: FortiOsNode, name: string, family: Family, forward?: string, reverse?: string): FortiOsNode {
        const v6 = family === "ipv6";
        entry.set("name", FortiOsTree.quote(v6 ? `${name}-v6` : name));
        if (v6) entry.set("ip-version", 6);
        entry.set("service", FortiOsTree.quote("ALL"));
        entry.set(v6 ? "srcaddr6" : "srcaddr", FortiOsTree.quote("all")).set(v6 ? "dstaddr6" : "dstaddr", FortiOsTree.quote("all"));
        if (forward) entry.set("traffic-shaper", FortiOsTree.quote(forward));
        if (reverse) entry.set("traffic-shaper-reverse", FortiOsTree.quote(reverse));
        return entry;
    }
}
