import type { Device, RouteMatch } from "../model";

type Report = (message: string) => void;

type Reasons = { match: string; set: string };

export class PrefixPolicyChecks {
    static readonly MATCHES: readonly string[] = ["family", "prefix", "prefix_set", "prefix_length"] satisfies (keyof RouteMatch)[];

    static check(device: Device, at: string, name: string, reasons: Reasons, report: Report, seen = new Set<string>()): void {
        if (seen.has(name)) return;
        seen.add(name);

        (device.routing?.policies?.[name] ?? []).forEach((rule, index) => {
            if (rule.call !== undefined) return PrefixPolicyChecks.check(device, at, rule.call, reasons, report, seen);
            if (rule.communities !== undefined) return;

            const where = `${at}: routing.policies.${name}[${index}]`;
            const other = Object.keys(rule.if ?? {}).filter((key) => !PrefixPolicyChecks.MATCHES.includes(key));
            if (other.length)
                report(`${where}.if has ${other.join(", ")}, but ${reasons.match}. Use only ${PrefixPolicyChecks.MATCHES.join(", ")}.`);
            if (rule.set) report(`${where} has the key set, but ${reasons.set}. Remove set, and write then: "accept" or "reject".`);
        });
    }
}
