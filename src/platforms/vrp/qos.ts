import { Derive } from "../../core/derive";
import type { Device, MarkingRule, Port, Rate } from "../../model";
import { LineDiff } from "../line-diff";
import type { Dialect, Group } from "../line-diff";

type Trust = "dscp" | "pcp";

export class VrpQos {
    private static readonly SERVICE_CLASSES = ["be", "af1", "af2", "af3", "af4", "ef", "cs6", "cs7"] as const;

    private static readonly DOMAIN = "circuit";

    /** This domain puts each packet in the queue of the default class. */
    private static readonly UNTRUSTED_DOMAIN = "circuit-untrusted";

    private static readonly DSCPS = 64;

    private static readonly PCPS = 8;

    private static readonly DSCPS_PER_CLASS = 8;

    private static readonly COLOR: Readonly<Record<number, string>> = {
        12: "yellow",
        14: "red",
        20: "yellow",
        22: "red",
        28: "yellow",
        30: "red",
        36: "yellow",
        38: "red",
    };

    private static readonly DEFAULT_WEIGHT = 1;

    private static readonly KBIT = 1000;

    private static readonly SHAPING_KBIT = { min: 64, max: 100_000_000 };

    private static readonly PORT_HEADER = /^interface (?!Eth-Trunk|Vlanif)\S+$/;

    static queues(device: Device): Map<string, number> {
        const fallback = device.qos?.default_class;
        const others = Object.keys(device.qos?.classes ?? {}).filter((name) => name !== fallback);
        return new Map(fallback ? [[fallback, 0], ...others.map((name, at) => [name, at + 1] as [string, number])] : []);
    }

    static trust(device: Device): Trust | undefined {
        const qos = device.qos;
        if (!qos?.default_class) return undefined;
        const others = Object.entries(qos.classes ?? {}).filter(([name]) => name !== qos.default_class);
        return others.some(([, settings]) => settings?.dscp?.length) ? "dscp" : "pcp";
    }

    static lines(device: Device): string[] {
        const trust = VrpQos.trust(device);
        if (!trust) return [];

        const queues = VrpQos.queues(device);
        const byDscp = new Map<number, number>();
        const byPcp = new Map<number, number>();
        for (const [name, settings] of Object.entries(device.qos?.classes ?? {})) {
            if (name === device.qos?.default_class) continue;
            for (const dscp of settings?.dscp ?? []) byDscp.set(Derive.DSCP[dscp], queues.get(name)!);
            for (const pcp of settings?.pcp ?? []) byPcp.set(pcp, queues.get(name)!);
        }

        const lines: string[] = [];
        const { SERVICE_CLASSES: classes, DSCPS_PER_CLASS: perClass } = VrpQos;
        for (let pcp = 0; pcp < VrpQos.PCPS; pcp++) {
            const queue = trust === "pcp" ? (byPcp.get(pcp) ?? 0) : 0;
            if (queue !== pcp) lines.push(` 8021p-inbound ${pcp} phb ${classes[queue]} green`);
        }
        const dscps = trust === "dscp" ? VrpQos.DSCPS : 0;
        for (let dscp = 0; dscp < dscps; dscp++) {
            const queue = byDscp.get(dscp) ?? 0;
            if (queue !== Math.floor(dscp / perClass))
                lines.push(` ip-dscp-inbound ${dscp} phb ${classes[queue]} ${VrpQos.COLOR[dscp] ?? "green"}`);
        }

        const untrusted = Derive.ports(device).some(([, port]) => !port.in_lag && !VrpQos.trusts(device, port));
        const untrustedLines = Array.from({ length: VrpQos.PCPS - 1 }, (_, at) => ` 8021p-inbound ${at + 1} phb ${classes[0]} green`);
        return [
            `diffserv domain ${VrpQos.DOMAIN}`,
            ...lines,
            "#",
            ...(untrusted ? [`diffserv domain ${VrpQos.UNTRUSTED_DOMAIN}`, ...untrustedLines, "#"] : []),
        ];
    }

    private static trusts(device: Device, port: Port): boolean {
        const trust = VrpQos.trust(device);
        return trust !== undefined && (port.qos_trust ?? []).includes(trust);
    }

    static portLines(device: Device, port: Port): string[] {
        const trust = VrpQos.trust(device);
        if (!trust) return [];

        const trusted = VrpQos.trusts(device, port);
        const domain = trusted ? VrpQos.DOMAIN : VrpQos.UNTRUSTED_DOMAIN;
        const lines = [...(trusted && trust === "dscp" ? ["trust dscp"] : []), `trust upstream ${domain}`, "qos phb marking 8021p disable"];
        const scheduler = port.scheduler ? device.qos?.schedulers?.[port.scheduler] : undefined;
        if (!scheduler) return lines;

        const queues = VrpQos.queues(device);
        const weighted = scheduler.queues.filter((queue) => queue.share !== undefined);
        if (weighted.length) lines.push(`qos drr ${VrpQos.list(weighted.map((queue) => queues.get(queue.class)!))}`);
        for (const queue of [...scheduler.queues].sort((a, b) => queues.get(a.class)! - queues.get(b.class)!)) {
            const index = queues.get(queue.class)!;
            if (queue.share !== undefined && queue.share !== VrpQos.DEFAULT_WEIGHT)
                lines.push(`qos queue ${index} drr weight ${queue.share}`);
            if (queue.max) lines.push(`qos queue ${index} shaping cir ${VrpQos.kbit(queue.max)} kbps pir ${VrpQos.kbit(queue.max)} kbps`);
        }
        if (scheduler.rate) lines.push(`qos lr cir ${VrpQos.kbit(scheduler.rate)} kbps outbound`);

        return lines;
    }

    static markedClass(device: Device, rule: MarkingRule): string | undefined {
        const queues = VrpQos.queues(device);
        const set = rule.then.class;
        if (set !== undefined) return VrpQos.SERVICE_CLASSES[queues.get(set)!];

        const dscp = rule.then.dscp;
        const trust = VrpQos.trust(device);
        if (dscp === undefined || !trust) return undefined;
        const holder = Object.entries(device.qos?.classes ?? {}).find(([, settings]) => settings?.dscp?.includes(dscp));
        if (holder) return VrpQos.SERVICE_CLASSES[queues.get(holder[0])!];
        return trust === "dscp" ? VrpQos.SERVICE_CLASSES[0] : undefined;
    }

    static unsupported(device: Device): string[] {
        const qos = device.qos;
        const found: string[] = [];
        const names = Object.keys(qos?.classes ?? {});
        if (names.length > VrpQos.SERVICE_CLASSES.length)
            found.push(
                `qos.classes: The config has ${names.length} classes, and a port has ${VrpQos.SERVICE_CLASSES.length} queues. Write a maximum of ${VrpQos.SERVICE_CLASSES.length} classes.`
            );

        const others = Object.entries(qos?.classes ?? {}).filter(([name]) => name !== qos?.default_class);
        if (others.some(([, settings]) => settings?.dscp?.length) && others.some(([, settings]) => settings?.pcp?.length))
            found.push(
                "qos.classes by DSCP and by PCP: A port sorts its packets by their DSCP or by their PCP, but not by the two. Write only one of the two."
            );
        if (names.length && Object.keys(device.interfaces?.lag ?? {}).length)
            found.push(
                "qos.classes with a LAG: Circuit cannot do this on VRP at this time. The trust settings are not tested on an Eth-Trunk. Remove one of the two."
            );

        for (const [name, scheduler] of Object.entries(qos?.schedulers ?? {})) {
            const where = `qos.schedulers.${name}`;
            const strict = scheduler?.queues.filter((queue) => queue.priority === "strict") ?? [];
            if (strict.length > 1)
                found.push(
                    `${where}, ${strict.length} strict queues: The switch sends the higher queue first, but strict queues in Circuit send packets in turn. Write only one strict queue.`
                );
            scheduler?.queues.forEach((queue, index) => {
                const at = `${where}.queues[${index}]`;
                if (queue.depth_packets !== undefined)
                    found.push(`${at}.depth_packets: V200R005 sets no depth in packets. Remove depth_packets.`);
                if (queue.red) found.push(`${at}.red: RED must have depth_packets, and V200R005 sets no depth in packets. Remove red.`);
                if (queue.max && !VrpQos.shapes(queue.max))
                    found.push(
                        `${at}.max: The switch accepts an integer number of kbit/s, from ${VrpQos.SHAPING_KBIT.min}k to ${VrpQos.SHAPING_KBIT.max / VrpQos.KBIT / VrpQos.KBIT}G. Write a rate in that range.`
                    );
            });
            if (scheduler?.rate && !Number.isInteger(Derive.bitsPerSecond(scheduler.rate) / VrpQos.KBIT))
                found.push(`${where}.rate: The switch accepts only an integer number of kbit/s. Write a different rate.`);
        }

        for (const { where, kind } of Derive.trusting(device))
            if (kind === "vlan_interface")
                found.push(
                    `${where}.qos_trust on a VLAN interface: The switch sorts a packet on the port that receives it. Write qos_trust on the ports of the VLAN.`
                );
        for (const { where, kind } of Derive.scheduled(device))
            if (kind !== "ethernet")
                found.push(
                    `${where}.scheduler on a ${kind === "lag" ? "LAG: Circuit cannot do this on VRP at this time. Remove scheduler." : "VLAN interface: The switch has queues only on its ports. Write scheduler on the ports."}`
                );
        for (const { where } of Derive.twoRates(device))
            found.push(
                `${where}, two rates: Above the first rate, CAR on a CE6855 can set a service class and a color, but not a DSCP. Write one rate.`
            );
        for (const { where, rateLimit } of Derive.rateLimited(device))
            if (rateLimit.per_prefix)
                found.push(
                    `${where}.rate_limit.per_prefix: The CE6855 has no rate for each address. Its CAR has one rate for all traffic of a port or of a traffic class. Remove per_prefix.`
                );

        return found;
    }

    static experimental(device: Device): string[] {
        const found = Object.keys(device.qos?.classes ?? {}).length ? ["qos.classes"] : [];
        for (const name of Object.keys(device.qos?.schedulers ?? {})) found.push(`qos.schedulers.${name}`);
        (device.qos?.marking ?? []).forEach((rule, index) => {
            if (rule.then.class !== undefined) found.push(`qos.marking[${index}].then.class`);
        });
        for (const { where } of Derive.trusting(device)) found.push(`${where}.qos_trust`);
        return found;
    }

    private static list(queues: number[]): string {
        const sorted = [...new Set(queues)].sort((a, b) => a - b);
        const ranges: string[] = [];
        for (let at = 0; at < sorted.length; at++) {
            let end = at;
            while (sorted[end + 1] === sorted[end]! + 1) end++;
            ranges.push(at === end ? `${sorted[at]}` : `${sorted[at]} to ${sorted[end]}`);
            at = end;
        }
        return ranges.join(" ");
    }

    private static kbit(rate: Rate): number {
        return Derive.bitsPerSecond(rate) / VrpQos.KBIT;
    }

    private static shapes(rate: Rate): boolean {
        const kbit = VrpQos.kbit(rate);
        return Number.isInteger(kbit) && kbit >= VrpQos.SHAPING_KBIT.min && kbit <= VrpQos.SHAPING_KBIT.max;
    }

    static undo(line: string): string | undefined {
        if (line === "trust dscp") return "undo trust";
        const kept = /^(trust upstream|qos queue \d+ shaping|qos queue \d+ drr weight|ip-dscp-inbound \d+|8021p-inbound \d+) /.exec(line);
        return kept ? `undo ${kept[1]}` : undefined;
    }

    static order(groups: Group[], desired: string, dialect: Dialect): string[] {
        const weight = /^qos queue \d+ drr weight /;
        for (const group of groups) {
            const header = group.path[0] ?? "";
            if (group.path.length !== 1 || !VrpQos.PORT_HEADER.test(header)) continue;
            if (![...group.add, ...group.remove].some((line) => line.startsWith("qos drr "))) continue;

            const weights = LineDiff.entries(desired, dialect).filter((entry) => entry.path[0] === header && weight.test(entry.line));
            group.remove = group.remove.filter((line) => !weight.test(line));
            group.add = [...group.add.filter((line) => !weight.test(line)), ...weights.map((entry) => entry.line)];
        }

        const top = groups.find((group) => group.path.length === 0);
        const domains = top?.remove.filter((line) => line.startsWith("diffserv domain ")) ?? [];
        if (top) top.remove = top.remove.filter((line) => !domains.includes(line));
        return domains;
    }
}
