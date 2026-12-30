import { Derive } from "../../core/derive";
import type { Device, Dscp, Family, MarkingRule, Queue, Scheduler } from "../../model";
import { FortiOsFirewall } from "./firewall";
import { FortiOsNames } from "./names";
import { FortiOsTree } from "./tree";
import type { FortiOsNode } from "./tree";

export class FortiOsQos {
    static readonly INTERFACE_SETTINGS = ["outbandwidth", "egress-shaping-profile"] as const;

    private static readonly CLASS_IDS = { first: 2, last: 31 };

    private static readonly NAME_LENGTH = 35;
    private static readonly SERVICE_LENGTH = 79;

    static readonly DEPTH = { min: 5, max: 10_000, default: 1000 };

    private static readonly KBPS = { bits: 1000, max: 16_776_000 };

    private static readonly PERCENT = 100;

    private static readonly DSCP_MASK = "0xfc";
    private static readonly DSCP_SHIFT = 2;
    private static readonly DSCP_BITS = 6;
    private static readonly HEX = 16;

    private static readonly PRIORITY = { strict: "top", weighted: "low" } as const;

    private static readonly V6 = "-v6";

    static classIds(device: Device): Map<string, number> {
        const names = Object.keys(device.qos?.classes ?? {});
        return new Map(names.map((name, index) => [name, FortiOsQos.CLASS_IDS.first + index]));
    }

    static render(root: FortiOsNode, device: Device): void {
        const qos = device.qos;
        const ids = FortiOsQos.classIds(device);
        if (!qos || (!qos.marking && !ids.size)) return;

        for (const [name, id] of ids) root.block("firewall traffic-class").entry(id).set("class-name", FortiOsTree.quote(name));

        const policies = root.block("firewall shaping-policy");
        const objects = FortiOsFirewall.objects(root, device);
        let id = policies.entries.size;

        (qos.marking ?? []).forEach((rule, index) => {
            for (const family of FortiOsFirewall.familiesOf(device, rule.if)) {
                const entry = FortiOsQos.policy(policies.entry(++id), `marking-${index + 1}`, family);
                FortiOsQos.marking(entry, objects, device, rule, family, ids);
            }
        });

        const trusting = Derive.trusting(device).filter(({ trust }) => trust.includes("dscp"));
        const srcintf = trusting.map(({ name }) => FortiOsTree.quote(FortiOsNames.of(device, name))).join(" ");
        for (const [name, settings] of Object.entries(qos.classes ?? {})) {
            if (name === qos.default_class || !srcintf) continue;

            for (const dscp of settings?.dscp ?? [])
                for (const family of ["ipv4", "ipv6"] as const) {
                    const entry = FortiOsQos.policy(policies.entry(++id), `${name}-${dscp}`, family);
                    entry.set("srcintf", srcintf).set("dstintf", FortiOsTree.quote("any"));
                    entry.set(family === "ipv6" ? "srcaddr6" : "srcaddr", FortiOsTree.quote("all"));
                    entry.set(family === "ipv6" ? "dstaddr6" : "dstaddr", FortiOsTree.quote("all"));
                    entry.set("service", FortiOsTree.quote(objects.service(undefined, family)));
                    FortiOsQos.tos(entry, dscp);
                    entry.set("class-id", ids.get(name)!);
                }
        }

        const used = new Set<string>();
        for (const { name, scheduler } of Derive.scheduled(device)) {
            const settings = qos.schedulers?.[scheduler];
            if (!settings?.rate || !qos.default_class) continue;

            if (!used.has(scheduler))
                FortiOsQos.profile(root.block("firewall shaping-profile").entry(scheduler), settings, ids, qos.default_class);
            used.add(scheduler);

            root.block("system interface")
                .entry(FortiOsNames.of(device, name))
                .set("outbandwidth", Derive.bitsPerSecond(settings.rate) / FortiOsQos.KBPS.bits)
                .set("egress-shaping-profile", FortiOsTree.quote(scheduler));
        }
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const qos = device.qos;
        const classes = Object.entries(qos?.classes ?? {});
        const scheduled = Derive.scheduled(device);
        const sorts = Boolean(qos?.marking?.length) || scheduled.length > 0;

        if (sorts && device.system?.hardware_offload)
            found.push(
                "system.hardware_offload with qos.marking or a scheduler: On FortiOS 6.2, the egress shaping profile does not apply to an offloaded session (Fortinet bug 469798). No test showed that FortiOS marks such a session. Write system.hardware_offload: false, and Circuit writes auto-asic-offload disable on each policy that accepts. As an alternative, remove qos."
            );
        if (sorts)
            (device.firewall?.filter?.forward?.rules ?? []).forEach((rule, index) => {
                if (rule.fast_path)
                    found.push(
                        `firewall.filter.forward.rules[${index}].fast_path with qos.marking or a scheduler: FortiOS 6.2 offloads the sessions of this rule, and an offloaded session gets no marking and no scheduler (Fortinet bug 469798). Remove fast_path.`
                    );
            });
        if (sorts && FortiOsNames.isTransparent(device))
            found.push("qos: Circuit does not build this in transparent mode at this time. Remove qos, or the bridge.");
        if (qos?.marking?.length || classes.length)
            for (const { where } of Derive.rateLimited(device))
                found.push(
                    `${where}.rate_limit with qos.marking or qos.classes: Each of the two must have its shaping policy, but FortiOS applies only one to a session. Write the rate in a scheduler.`
                );

        const longest = FortiOsQos.NAME_LENGTH - FortiOsQos.V6.length;
        if (classes.length > FortiOsQos.CLASS_IDS.last - FortiOsQos.CLASS_IDS.first + 1)
            found.push(
                `qos.classes: FortiOS 6.2 has a maximum of ${FortiOsQos.CLASS_IDS.last - FortiOsQos.CLASS_IDS.first + 1} classes. Remove the others.`
            );
        for (const [name, settings] of classes) {
            if (settings?.pcp)
                found.push(
                    `qos.classes.${name}.pcp: A shaping policy of FortiOS 6.2 cannot match a PCP. Write the DSCPs of the packets in dscp.`
                );
            const dscp = (settings?.dscp ?? []).find((each) => `${name}-${each}`.length > longest);
            if (dscp)
                found.push(
                    `qos.classes.${name}: With the DSCP ${dscp}, the name of a class on FortiOS has a maximum of ${longest - dscp.length - 1} characters. Write a shorter name.`
                );
        }

        (qos?.marking ?? []).forEach((rule, index) => {
            const where = `qos.marking[${index}]`;
            if (rule.then.pcp !== undefined) found.push(`${where}.then.pcp: FortiOS 6.2 sets a PCP only in a firewall policy. Set a DSCP.`);
            if (!FortiOsFirewall.familiesOf(device, rule.if).length)
                found.push(`${where}: Its source and its destination do not have the same address family. Write addresses of one family.`);
            for (const family of FortiOsFirewall.familiesOf(device, rule.if))
                if (FortiOsFirewall.serviceOf(rule.if, family).name.length > FortiOsQos.SERVICE_LENGTH)
                    found.push(`${where}.if: This rule has too many ports for one service of FortiOS. Divide it into more rules.`);
        });

        const management = new Set(device.system?.vdoms?.management?.interfaces ?? []);
        for (const { where, name } of scheduled)
            if (management.has(name))
                found.push(
                    `${where}.scheduler: Circuit does not build this on an interface of the management VDOM at this time. Remove it.`
                );
        for (const { where, name, trust } of Derive.trusting(device)) {
            if (management.has(name))
                found.push(
                    `${where}.qos_trust: Circuit does not build this on an interface of the management VDOM at this time. Remove it.`
                );
            if (trust.includes("pcp"))
                found.push(`${where}.qos_trust pcp: A shaping policy of FortiOS 6.2 cannot match a PCP. Trust only the DSCP.`);
        }

        const used = new Set(scheduled.map(({ scheduler }) => scheduler));
        for (const [name, scheduler] of Object.entries(qos?.schedulers ?? {}))
            if (scheduler && used.has(name)) found.push(...FortiOsQos.schedulerGaps(`qos.schedulers.${name}`, name, scheduler));

        return found;
    }

    private static schedulerGaps(where: string, name: string, scheduler: Scheduler): string[] {
        const found: string[] = [];
        const { KBPS, PERCENT, DEPTH } = FortiOsQos;

        if (name.length > FortiOsQos.NAME_LENGTH)
            found.push(`${where}: This name has a maximum of ${FortiOsQos.NAME_LENGTH} characters on FortiOS. Write a shorter name.`);
        if (!scheduler.rate) {
            found.push(`${where} without rate: FortiOS divides the \`outbandwidth\` of an interface between the queues. Write rate.`);
            return found;
        }

        const bits = Derive.bitsPerSecond(scheduler.rate);
        if (!Number.isInteger(bits / KBPS.bits) || bits / KBPS.bits > KBPS.max)
            found.push(`${where}.rate: FortiOS accepts an integer in kbit/s, with a maximum of ${KBPS.max}k. Write a different rate.`);

        scheduler.queues.forEach((queue, index) => {
            const at = `${where}.queues[${index}]`;
            if (queue.red)
                found.push(
                    `${at}.red: RED on FortiOS must have a drop probability, and Circuit has no key for it. Write only depth_packets.`
                );
            const depth = queue.depth_packets;
            if (depth !== undefined && (depth < DEPTH.min || depth > DEPTH.max))
                found.push(`${at}.depth_packets: FortiOS accepts ${DEPTH.min} to ${DEPTH.max} packets. Write a number in that range.`);

            if (queue.priority === "strict" && !queue.max)
                found.push(`${at} without max: FortiOS reserves the max of a strict queue. Write max.`);
            if (queue.max && !Number.isInteger((Derive.bitsPerSecond(queue.max) * PERCENT) / bits))
                found.push(
                    `${at}.max: FortiOS accepts only an integer percentage of the scheduler rate, ${scheduler.rate}. Write a different max.`
                );
        });

        for (const [index, percents] of FortiOsQos.percents(scheduler).entries())
            if (percents && scheduler.queues[index]?.share !== undefined && !percents.guaranteed)
                found.push(
                    `${where}.queues[${index}].share: After the strict queues, this share is less than 1% of the rate. FortiOS accepts only an integer percentage. Write a larger share.`
                );

        return found;
    }

    private static percents(scheduler: Scheduler): ({ guaranteed: number; maximum: number } | undefined)[] {
        const { PERCENT } = FortiOsQos;
        if (!scheduler.rate) return [];

        const bits = Derive.bitsPerSecond(scheduler.rate);
        const strict = (queue: Queue) => (queue.max ? Math.round((Derive.bitsPerSecond(queue.max) * PERCENT) / bits) : 0);
        const left = PERCENT - scheduler.queues.reduce((sum, queue) => sum + strict(queue), 0);

        return scheduler.queues.map((queue) => {
            if (queue.priority === "strict") return { guaranteed: strict(queue), maximum: strict(queue) };
            return { guaranteed: Math.floor(((queue.share ?? 0) * left) / PERCENT), maximum: PERCENT };
        });
    }

    private static profile(entry: FortiOsNode, scheduler: Scheduler, ids: Map<string, number>, fallback: string): void {
        entry.set("type", "queuing").set("default-class-id", ids.get(fallback)!);
        const entries = entry.block("shaping-entries");
        const percents = FortiOsQos.percents(scheduler);

        scheduler.queues.forEach((queue, index) => {
            const shares = percents[index]!;
            const shaping = entries.entry(index + 1);
            shaping.set("class-id", ids.get(queue.class)!);
            shaping.set("priority", queue.priority === "strict" ? FortiOsQos.PRIORITY.strict : FortiOsQos.PRIORITY.weighted);
            shaping.set("guaranteed-bandwidth-percentage", shares.guaranteed);
            shaping.set("maximum-bandwidth-percentage", shares.maximum);
            if (queue.depth_packets !== undefined) shaping.set("limit", queue.depth_packets);
        });
    }

    private static policy(entry: FortiOsNode, name: string, family: Family): FortiOsNode {
        entry.set("name", FortiOsTree.quote(family === "ipv6" ? `${name}${FortiOsQos.V6}` : name));
        if (family === "ipv6") entry.set("ip-version", 6);
        return entry;
    }

    private static marking(
        entry: FortiOsNode,
        objects: ReturnType<typeof FortiOsFirewall.objects>,
        device: Device,
        rule: MarkingRule,
        family: Family,
        ids: Map<string, number>
    ): void {
        const match = rule.if;
        const v6 = family === "ipv6";

        if (rule.description) entry.set("comment", FortiOsTree.quote(rule.description));
        entry.set("srcintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.in_interface)));
        entry.set("dstintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.out_interface)));
        entry.set(
            v6 ? "srcaddr6" : "srcaddr",
            FortiOsTree.quote(objects.address(FortiOsNames.single(match?.src), match?.src_address_set, family))
        );
        entry.set(
            v6 ? "dstaddr6" : "dstaddr",
            FortiOsTree.quote(objects.address(FortiOsNames.single(match?.dst), match?.dst_address_set, family))
        );
        entry.set("service", FortiOsTree.quote(objects.service(match, family)));

        const arrives = FortiOsNames.single(match?.dscp);
        if (arrives) FortiOsQos.tos(entry, arrives);

        const { dscp, class: named } = rule.then;
        if (dscp) {
            const value = Derive.DSCP[dscp].toString(2).padStart(FortiOsQos.DSCP_BITS, "0");
            entry.set("diffserv-forward", "enable").set("diffservcode-forward", value);
        }

        const sorted =
            named ?? Object.entries(device.qos?.classes ?? {}).find(([, settings]) => dscp && settings?.dscp?.includes(dscp))?.[0];
        const id = sorted === undefined ? undefined : ids.get(sorted);
        if (id !== undefined) entry.set("class-id", id);
    }

    private static tos(entry: FortiOsNode, dscp: Dscp): void {
        const tos = (Derive.DSCP[dscp] << FortiOsQos.DSCP_SHIFT).toString(FortiOsQos.HEX).padStart(2, "0");
        entry.set("tos-mask", FortiOsQos.DSCP_MASK).set("tos", `0x${tos}`);
    }
}
