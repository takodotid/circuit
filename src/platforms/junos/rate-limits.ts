import { Derive } from "../../core/derive";
import type { Device, Rate } from "../../model";

export class JunosRateLimits {
    private static readonly SUGGESTED_BURST_SECONDS = 0.01;

    static gaps(device: Device): string[] {
        const found: string[] = [];

        for (const { where, kind, name, rateLimit } of Derive.rateLimited(device)) {
            const settings = kind === "lag" ? device.interfaces?.lag?.[name] : device.interfaces?.ethernet?.[name];
            const one = Derive.oneRate(rateLimit.input);
            const input = one && Derive.limit(one);
            if (rateLimit.input && !one)
                found.push(
                    `${where}.rate_limit.input: The limit has two rates. A QFX5100 gives the packets above cir a loss priority. Only a rewrite rule writes a DSCP from it, and that rule changes all packets of each class. Write one rate.`
                );

            if (input) {
                if (kind === "vlan_interface")
                    found.push(
                        `${where}.rate_limit.input: Circuit does not build this on a VLAN interface at this time. Write it on the ports of the VLAN.`
                    );
                else if (!settings?.access_vlan && !settings?.trunk_vlans)
                    found.push(
                        `${where}.rate_limit.input: The port or LAG switches no VLAN, and Circuit does not build this there at this time. Remove it.`
                    );

                const port = kind === "ethernet" ? device.interfaces?.ethernet?.[name] : undefined;
                if (port?.ingress_acl)
                    found.push(
                        `${where}.rate_limit.input: The port also has ingress_acl, and Junos accepts one filter on a port. Write only one of them.`
                    );
                if (settings?.ethertypes)
                    found.push(
                        `${where}.rate_limit.input: The port also has ethertypes, and Junos accepts one filter on a port. Write only one of them.`
                    );
                if (settings?.bound_to)
                    found.push(
                        `${where}.rate_limit.input: The port also has bound_to, and Junos accepts one filter on a port. Write only one of them.`
                    );
                if (input.burst === undefined) found.push(JunosRateLimits.noBurst(`${where}.rate_limit.input`, input.rate));
            }

            if (rateLimit.output)
                found.push(
                    `${where}.rate_limit.output: On a QFX5100, Junos ignores the shaping-rate of a port. Limit the traffic on its input port, or on the device at the other end.`
                );
            if (rateLimit.per_prefix)
                found.push(
                    `${where}.rate_limit.per_prefix: On a QFX5100, Junos ignores prefix-action, which is its policer for each prefix. Remove it.`
                );
        }

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {}))
            (rules ?? []).forEach((rule, index) => {
                const limit = rule.rate && Derive.limit(rule.rate);
                if (limit && limit.burst === undefined)
                    found.push(JunosRateLimits.noBurst(`switching.acls.${name}[${index}].rate`, limit.rate));
            });

        return found;
    }

    private static noBurst(where: string, rate: Rate): string {
        const burst = (Derive.bitsPerSecond(rate) * JunosRateLimits.SUGGESTED_BURST_SECONDS) / Derive.BITS_PER_BYTE;
        return `${where}: The limit has no bc, and a Junos policer needs a burst. Write { cir: "${rate}", bc: ${burst} }, which is 10 ms at the rate, or use a different burst.`;
    }
}
