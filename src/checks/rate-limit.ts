import { Address } from "../core/address";
import { Derive } from "../core/derive";
import type { Device, Limit, PerPrefix, TwoRateLimit } from "../model";

type Report = (message: string) => void;

export class RateLimitChecks {
    private static readonly RATE = /^(\d+(\.\d+)?)[kMG]$/;

    static check(device: Device, report: Report): void {
        for (const { where, kind, name, rateLimit } of Derive.rateLimited(device)) {
            if (!rateLimit.input && !rateLimit.output && !rateLimit.per_prefix)
                report(`${where}.rate_limit is empty. Write one or more of input, output, and per_prefix.`);
            for (const direction of ["input", "output"] as const) {
                const limit = rateLimit[direction];
                if (limit) RateLimitChecks.limit(`${where}.rate_limit.${direction}`, limit, report);
            }

            if (rateLimit.per_prefix) RateLimitChecks.perPrefix(`${where}.rate_limit.per_prefix`, rateLimit.per_prefix, report);

            const lag = kind === "ethernet" ? device.interfaces?.ethernet?.[name]?.in_lag : undefined;
            if (lag) report(`${where}.rate_limit is on a member of ${lag}. Write it on the LAG.`);
            const output = Derive.limitsOutput(rateLimit);
            if (output && Derive.settings(device, name)?.shaping)
                report(`${where}.rate_limit.${output} is set with shaping, but each of them limits the output. Remove one of them.`);
        }

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {}))
            (rules ?? []).forEach((rule, index) => {
                if (rule.rate) RateLimitChecks.limit(`switching.acls.${name}[${index}].rate`, rule.rate, report);
            });
    }

    static rate(where: string, rate: unknown, report: Report): boolean {
        const amount = typeof rate === "string" ? RateLimitChecks.RATE.exec(rate)?.[1] : undefined;
        if (amount && Number(amount) > 0) return true;
        report(
            `${where} ${typeof rate === "string" ? rate : JSON.stringify(rate)} is not a rate of more than 0, such as 200M, 1.5G, or 64k.`
        );
        return false;
    }

    private static perPrefix(where: string, perPrefix: PerPrefix, report: Report): void {
        if (!perPrefix.input && !perPrefix.output) report(`${where} has no rate. Write one or more of input and output.`);
        for (const direction of ["input", "output"] as const) {
            const rate = perPrefix[direction];
            if (rate !== undefined) RateLimitChecks.rate(`${where}.${direction}`, rate, report);
        }

        for (const family of ["ipv4", "ipv6"] as const) {
            const max = Address.bits(family);
            const length: unknown = perPrefix[family];
            if (!(typeof length === "number" && Number.isInteger(length) && length >= 1 && length <= max))
                report(
                    `${where}.${family} ${JSON.stringify(length)} is not a prefix length from 1 to ${max}. To limit each address, write ${max}.`
                );
        }
    }

    private static twoRate(where: string, limit: TwoRateLimit, report: Report): void {
        const cir = RateLimitChecks.rate(`${where}.cir`, limit.cir, report) ? limit.cir : undefined;
        const pir = RateLimitChecks.rate(`${where}.pir`, limit.pir, report) ? limit.pir : undefined;
        if (cir && pir && Derive.bitsPerSecond(pir) < Derive.bitsPerSecond(cir))
            report(
                `${where}.pir ${pir} is less than cir ${cir}, but the peak rate cannot be less than the committed rate (RFC 2698). Write ${cir} or more.`
            );

        for (const key of ["bc", "be"] as const) {
            const burst: unknown = limit[key];
            if (!(typeof burst === "number" && Number.isInteger(burst) && burst > 0))
                report(
                    `${where}.${key} ${JSON.stringify(burst)} is not an integer of 1 or more, in bytes. Each rate must have a burst (RFC 2698).`
                );
        }
        if (!limit.exceed || typeof limit.exceed !== "object")
            report(`${where}.exceed is not set. Write the DSCP of the packets between cir and pir, such as { dscp: "af12" }.`);
    }

    private static limit(where: string, limit: Limit | TwoRateLimit, report: Report): void {
        if (Derive.isTwoRate(limit)) return RateLimitChecks.twoRate(where, limit, report);
        if (typeof limit === "object" && (limit.be !== undefined || limit.exceed !== undefined))
            return report(
                `${where} has a key for two rates (be or exceed), but it has no pir. Write pir, which is the peak rate, or remove the key.`
            );

        const { rate, burst } = Derive.limit(limit);
        RateLimitChecks.rate(where, rate, report);
        if (burst !== undefined && !(Number.isInteger(burst) && burst > 0))
            report(`${where}.bc ${burst} is not an integer of 1 or more, in bytes.`);
    }
}
