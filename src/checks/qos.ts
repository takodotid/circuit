import { closest } from "../config/keys";
import { Derive } from "../core/derive";
import type { Device, Finding, Port, Queue, Scheduler } from "../model";
import { RateLimitChecks } from "./rate-limit";

type Report = (message: string) => void;

export class QosChecks {
    private static readonly MAX_PCP = 7;

    private static readonly PERCENT = 100;

    static check(device: Device, report: Report): void {
        (device.qos?.marking ?? []).forEach((rule, index) => {
            const where = `qos.marking[${index}]`;
            const then: unknown = rule.then;

            if (!then || typeof then !== "object")
                report(
                    `${where}.then ${JSON.stringify(then)} is not a marking. Write one or more of dscp, pcp, and class, such as { dscp: "ef" }, { pcp: 5 }, or { class: "voice" }.`
                );
            else if (rule.then.dscp === undefined && rule.then.pcp === undefined && rule.then.class === undefined)
                report(`${where}.then has no mark. Write one or more of dscp, pcp, and class.`);
            else {
                if (rule.then.dscp !== undefined) QosChecks.dscp(`${where}.then.dscp`, rule.then.dscp, report);
                if (rule.then.pcp !== undefined) QosChecks.pcp(`${where}.then.pcp`, rule.then.pcp, report);
            }

            const matched = rule.if?.dscp;
            if (Array.isArray(matched) && !matched.length)
                report(`${where}.if.dscp is an empty list, thus the rule matches no packet. Write a DSCP, or remove dscp.`);
            for (const dscp of [matched ?? []].flat()) QosChecks.dscp(`${where}.if.dscp`, dscp, report);
        });

        QosChecks.classes(device, report);
        for (const [name, scheduler] of Object.entries(device.qos?.schedulers ?? {}))
            if (scheduler) QosChecks.scheduler(device, name, scheduler, report);
        QosChecks.scheduled(device, report);
        QosChecks.trust(device, report);
        for (const { where, limit } of Derive.twoRates(device))
            if (limit.exceed && typeof limit.exceed === "object") QosChecks.dscp(`${where}.exceed.dscp`, limit.exceed.dscp, report);
    }

    private static trust(device: Device, report: Report): void {
        const kinds = ["ethernet", "lag", "vlan_interface"] as const;
        for (const kind of kinds)
            for (const [name, settings] of Object.entries<{ qos_trust?: unknown } | undefined>(device.interfaces?.[kind] ?? {})) {
                const trust = settings?.qos_trust;
                if (trust === undefined) continue;
                const where = `interfaces.${kind}.${name}.qos_trust`;
                if (!Array.isArray(trust)) {
                    report(`${where} ${JSON.stringify(trust)} is not a list. Write ["dscp"], ["pcp"], or ["dscp", "pcp"].`);
                    continue;
                }

                for (const value of trust as unknown[])
                    if (value !== "dscp" && value !== "pcp") report(`${where}: ${JSON.stringify(value)} is not "dscp" or "pcp".`);
                if (new Set(trust).size < trust.length) report(`${where} has a mark two times. Remove one of them.`);
                const lag = kind === "ethernet" ? device.interfaces?.ethernet?.[name]?.in_lag : undefined;
                if (lag && trust.length) report(`${where} is on a member of ${lag}. Write it on the LAG.`);
            }
    }

    static warnings(device: Device): Finding[] {
        const qos = device.qos;
        if (!qos?.classes) return [];

        const trusted = new Set(Derive.trusting(device).flatMap(({ trust }) => trust));
        const found: Finding[] = [];
        for (const field of ["dscp", "pcp"] as const) {
            const listing = Object.entries(qos.classes).flatMap(([name, settings]) =>
                name !== qos.default_class && settings?.[field]?.length ? [name] : []
            );
            if (!listing.length || trusted.has(field)) continue;

            const mark = field.toUpperCase();
            found.push({
                level: "warning",
                device: device.name,
                message: `qos.classes: no port or interface trusts the ${mark}, thus only a marking rule can put a packet in ${listing.join(", ")}. Write qos_trust: ["${field}"] on each port that has a ${mark} that you trust.`,
            });
        }
        return found;
    }

    private static classes(device: Device, report: Report): void {
        const qos = device.qos;
        const names = Object.keys(qos?.classes ?? {});
        if (names.length && qos?.default_class === undefined)
            report(
                `qos.classes is set without default_class, which is the class for all other packets. Write default_class, with one of ${names.join(", ")}.`
            );
        if (!names.length && Object.keys(qos?.schedulers ?? {}).length)
            report("qos.schedulers is set without qos.classes. Write qos.classes, which gives the classes of the queues.");

        const owners = { dscp: new Map<unknown, string>(), pcp: new Map<unknown, string>() };
        for (const [name, settings] of Object.entries(qos?.classes ?? {})) {
            const where = `qos.classes.${name}`;
            if (settings?.dscp === undefined && settings?.pcp === undefined) {
                report(`${where} has no DSCP and no PCP. Write a minimum of one, such as dscp: ["ef"].`);
                continue;
            }

            for (const field of ["dscp", "pcp"] as const) {
                const values: unknown = settings[field];
                if (values === undefined) continue;
                if (!Array.isArray(values) || !values.length) {
                    report(
                        `${where}.${field} has no ${field.toUpperCase()}. Write a minimum of one, such as ${field === "dscp" ? '["ef"]' : "[5]"}, or remove ${field}.`
                    );
                    continue;
                }

                for (const value of values as unknown[]) {
                    if (field === "dscp") QosChecks.dscp(`${where}.dscp`, value, report);
                    else QosChecks.pcp(`${where}.pcp`, value, report);
                    const first = owners[field].get(value);
                    if (first === undefined) owners[field].set(value, name);
                    else
                        report(
                            `${where}.${field}: ${String(value)} is also in qos.classes.${first}. A ${field.toUpperCase()} can be in only one class. Remove it from one of the two.`
                        );
                }
            }
        }
    }

    private static scheduler(device: Device, name: string, scheduler: Scheduler, report: Report): void {
        const where = `qos.schedulers.${name}`;
        const rate =
            scheduler.rate !== undefined && RateLimitChecks.rate(`${where}.rate`, scheduler.rate, report) ? scheduler.rate : undefined;
        const queues: unknown = scheduler.queues;
        if (!Array.isArray(queues) || !queues.length) {
            report(`${where}.queues is empty. Write one queue for each class.`);
            return;
        }

        const seen = new Set<string>();
        let shares = 0;
        let weighted = 0;
        let strictBits = 0;
        scheduler.queues.forEach((queue, index) => {
            const at = `${where}.queues[${index}]`;
            QosChecks.management(at, queue, report);
            if (seen.has(queue.class)) report(`${at}.class ${queue.class} has two queues. Write only one queue for each class.`);
            seen.add(queue.class);

            const priority: unknown = queue.priority;
            if (priority !== undefined) {
                if (priority !== "strict")
                    report(`${at}.priority ${JSON.stringify(priority)} is not a priority. Write "strict", or write share.`);
                if (queue.share !== undefined) report(`${at} has priority and share, but a strict queue has no share. Remove one of them.`);
                if (queue.max === undefined || !RateLimitChecks.rate(`${at}.max`, queue.max, report)) return;
                strictBits += Derive.bitsPerSecond(queue.max);
                if (rate !== undefined && Derive.bitsPerSecond(queue.max) > Derive.bitsPerSecond(rate))
                    report(`${at}.max ${queue.max} is more than the rate of the scheduler, ${rate}. Write ${rate} or less.`);
                return;
            }

            if (queue.share === undefined) {
                report(`${at} has no priority and no share. Write priority: "strict", or write share.`);
                return;
            }
            weighted++;
            if (Number.isInteger(queue.share) && queue.share >= 1 && queue.share <= QosChecks.PERCENT) shares += queue.share;
            else report(`${at}.share ${queue.share} is not an integer from 1 to ${QosChecks.PERCENT}, in percent.`);
        });

        const missing = Object.keys(device.qos?.classes ?? {}).filter((each) => !seen.has(each));
        if (missing.length) report(`${where}.queues has no queue for ${missing.join(", ")}. Write one queue for each class.`);
        if (weighted && shares !== QosChecks.PERCENT)
            report(`${where}.queues: the sum of the shares is ${shares}. Change the shares until the sum is 100.`);
        if (weighted && rate !== undefined && strictBits >= Derive.bitsPerSecond(rate))
            report(
                `${where}: the sum of max on the strict queues is not less than the rate, ${rate}, thus the weighted queues get no bandwidth. Decrease a max, or increase the rate.`
            );
    }

    private static management(at: string, queue: Queue, report: Report): void {
        const depth = queue.depth_packets;
        if (depth !== undefined && !(Number.isInteger(depth) && depth >= 1))
            report(`${at}.depth_packets ${depth} is not an integer of 1 or more, in packets.`);

        const red: unknown = queue.red;
        if (red === undefined) return;
        if (!red || typeof red !== "object") {
            report(
                `${at}.red ${JSON.stringify(red)} is not a RED profile. Write it as { min_threshold_percent: 20, max_threshold_percent: 80 }.`
            );
            return;
        }
        if (depth === undefined)
            report(`${at}.red is set without depth_packets. Write depth_packets, because each threshold is a percentage of it.`);

        const { min_threshold_percent: min, max_threshold_percent: max } = queue.red!;
        const whole = (value: number) => Number.isInteger(value) && value >= 0 && value <= QosChecks.PERCENT;
        for (const [key, value] of [
            ["min_threshold_percent", min],
            ["max_threshold_percent", max],
        ] as const)
            if (!whole(value)) report(`${at}.red.${key} ${value} is not an integer from 0 to ${QosChecks.PERCENT}, in percent.`);
        if (whole(min) && whole(max) && min >= max)
            report(
                `${at}.red.min_threshold_percent ${min} is not less than max_threshold_percent ${max}. Decrease min_threshold_percent, or increase max_threshold_percent.`
            );
    }

    private static scheduled(device: Device, report: Report): void {
        for (const { where, kind, name } of Derive.scheduled(device)) {
            const settings = device.interfaces?.[kind]?.[name] as Pick<Port, "shaping" | "rate_limit"> | undefined;
            if (settings?.shaping)
                report(
                    `${where}.scheduler is set with shaping, but each of them shapes the output. Write rate in the scheduler, and remove shaping.`
                );
            const output = settings?.rate_limit && Derive.limitsOutput(settings.rate_limit);
            if (output)
                report(
                    `${where}.scheduler is set with rate_limit.${output}, but each of them limits the output. Write rate in the scheduler, and remove rate_limit.${output}.`
                );
            const lag = kind === "ethernet" ? device.interfaces?.ethernet?.[name]?.in_lag : undefined;
            if (lag) report(`${where}.scheduler is on a member of ${lag}. Write it on the LAG.`);
        }
    }

    private static pcp(where: string, value: unknown, report: Report): void {
        if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= QosChecks.MAX_PCP) return;
        report(`${where} ${JSON.stringify(value)} is not an integer from 0 to ${QosChecks.MAX_PCP}.`);
    }

    private static dscp(where: string, value: unknown, report: Report): void {
        const names = Object.keys(Derive.DSCP);
        if (typeof value === "string" && names.includes(value)) return;

        const hint = typeof value === "string" ? closest(value.toLowerCase(), names) : undefined;
        report(
            `${where} ${JSON.stringify(value)} is not a DSCP name. ${hint ? `The nearest name is ${hint}.` : `The names are ${names.join(", ")}.`}`
        );
    }
}
