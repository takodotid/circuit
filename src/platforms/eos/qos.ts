import { Derive } from "../../core/derive";
import type { Device, Lag, Limit, Port, Rate, TwoRateLimit } from "../../model";
import { EosNames } from "./names";

type Holder = { where: string; kind: "ethernet" | "lag"; name: string; settings: Port | Lag };

type Policer = { name: string; police: string; holders: string[] };

export class EosQos {
    static readonly RENDERED: readonly string[] = [
        "qos.default_class",
        ...["dscp", "pcp"].map((key) => `qos.classes.*.${key}`),
        ...["rate", "queues[].class", "queues[].priority", "queues[].share", "queues[].max", "queues[].depth_packets", "queues[].red"].map(
            (key) => `qos.schedulers.*.${key}`
        ),
        "qos.marking",
        ...(["ethernet", "lag", "vlan_interface"] as const).flatMap((kind) => [
            ...["scheduler", "qos_trust", "shaping.algorithm", "shaping.mbps"].map((key) => `interfaces.${kind}.*.${key}`),
            ...["input", "output"].flatMap((direction) =>
                ["cir", "bc", "pir", "be", "exceed.dscp"].map((key) => `interfaces.${kind}.*.rate_limit.${direction}.${key}`)
            ),
            ...["ipv4", "ipv6", "input", "output"].map((key) => `interfaces.${kind}.*.rate_limit.per_prefix.${key}`),
        ]),
    ];

    private static readonly TRAFFIC_CLASSES = 8;

    private static readonly FACTORY_CLASS = [1, 0, 2, 3, 4, 5, 6, 7];

    private static readonly DSCPS = 64;

    private static readonly PCPS = 8;

    private static readonly DSCPS_PER_STEP = 8;

    private static readonly SHAPE_KBPS = { min: 8, max: 40_000_000 };

    private static readonly KBIT = 1000;

    private static readonly SUGGESTED_BURST_SECONDS = 0.01;

    private static readonly INPUT = "circuit-input";

    private static traffic(device: Device): Map<string, number> {
        const fallback = device.qos?.default_class;
        if (!fallback) return new Map();

        const others = Object.keys(device.qos?.classes ?? {}).filter((name) => name !== fallback);
        return new Map([fallback, ...others].map((name, index) => [name, index]));
    }

    private static codes(device: Device, field: "dscp" | "pcp"): number[] {
        const classes = EosQos.traffic(device);
        const fallback = classes.get(device.qos?.default_class ?? "") ?? 0;
        const owned = new Map<number, number>();

        for (const [name, settings] of Object.entries(device.qos?.classes ?? {})) {
            const values = field === "dscp" ? (settings?.dscp ?? []).map((dscp) => Derive.DSCP[dscp]) : (settings?.pcp ?? []);
            for (const value of values) owned.set(value, classes.get(name)!);
        }

        const size = field === "dscp" ? EosQos.DSCPS : EosQos.PCPS;
        return Array.from({ length: size }, (_, value) => owned.get(value) ?? fallback);
    }

    private static fallbackCode(device: Device, field: "dscp" | "pcp"): number | undefined {
        const fallback = EosQos.traffic(device).get(device.qos?.default_class ?? "");
        const found = EosQos.codes(device, field).indexOf(fallback ?? -1);
        return found === -1 ? undefined : found;
    }

    private static holders(device: Device): Holder[] {
        const ports = Derive.ports(device)
            .filter(([name, port]) => !port.in_lag && !EosNames.isManagement(device, name))
            .map(([name, settings]): Holder => ({ where: `interfaces.ethernet.${name}`, kind: "ethernet", name, settings }));
        const lags = Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, settings]): Holder[] =>
            settings ? [{ where: `interfaces.lag.${name}`, kind: "lag", name, settings }] : []
        );
        return [...ports, ...lags];
    }

    private static trusted(settings: Port | Lag): "dscp" | "cos" | "none" | "both" {
        const trust = settings.qos_trust ?? [];
        if (trust.includes("dscp") && trust.includes("pcp")) return "both";
        if (trust.includes("dscp")) return "dscp";
        return trust.includes("pcp") ? "cos" : "none";
    }

    private static kbps(rate: Rate): number | undefined {
        const value = Derive.bitsPerSecond(rate) / EosQos.KBIT;
        return Number.isInteger(value) ? value : undefined;
    }

    private static bps(rate: Rate): number | undefined {
        const value = Derive.bitsPerSecond(rate);
        return Number.isInteger(value) ? value : undefined;
    }

    private static maps(device: Device): string[] {
        if (!EosQos.traffic(device).size) return [];

        return (["dscp", "pcp"] as const).flatMap((field) => {
            const step = field === "dscp" ? EosQos.DSCPS_PER_STEP : 1;
            const moved = new Map<number, number[]>();
            EosQos.codes(device, field).forEach((tc, value) => {
                if (tc !== EosQos.FACTORY_CLASS[Math.floor(value / step)]) moved.set(tc, [...(moved.get(tc) ?? []), value]);
            });

            return [...moved.entries()]
                .sort(([a], [b]) => a - b)
                .map(([tc, values]) => `qos map ${field === "dscp" ? "dscp" : "cos"} ${values.join(" ")} to traffic-class ${tc}`);
        });
    }

    private static rewrite(device: Device): string[] {
        if (!EosQos.traffic(device).size) return [];
        return EosQos.holders(device).some(({ settings }) => EosQos.trusted(settings) !== "cos") ? ["no qos rewrite cos"] : [];
    }

    static lines(device: Device): string[] {
        return [
            ...EosQos.maps(device),
            ...EosQos.rewrite(device),
            ...EosQos.policers(device).flatMap(({ name, police }) => [
                `policy-map type quality-of-service ${name}`,
                `${EosNames.INDENT}class class-default`,
                `${EosNames.INDENT}${EosNames.INDENT}${police}`,
            ]),
        ];
    }

    static interfaceLines(device: Device, name: string): string[] {
        const holder = EosQos.holders(device).find((found) => found.name === name);
        if (!holder) return [];

        return [
            ...EosQos.trust(device, holder.settings),
            ...EosQos.shaper(device, holder.settings),
            ...EosQos.queues(device, holder.settings),
            ...EosQos.policy(device, holder),
        ];
    }

    private static trust(device: Device, settings: Port | Lag): string[] {
        if (!EosQos.traffic(device).size) return [];

        const trusted = EosQos.trusted(settings);
        if (trusted === "both") return [];
        if (trusted === "cos") return ["qos trust cos"];

        const dscp = trusted === "dscp";
        const own = EosQos.fallbackCode(device, dscp ? "dscp" : "pcp");
        const lines = dscp ? ["qos trust dscp"] : ["no qos trust"];
        return own ? [...lines, `${dscp ? "qos dscp" : "qos cos"} ${own}`] : lines;
    }

    private static rate(device: Device, settings: Port | Lag): Rate | undefined {
        const scheduler = settings.scheduler ? device.qos?.schedulers?.[settings.scheduler] : undefined;
        const output = settings.rate_limit?.output;
        return scheduler?.rate ?? (typeof output === "string" ? output : undefined);
    }

    private static shaper(device: Device, settings: Port | Lag): string[] {
        const rate = EosQos.rate(device, settings);
        const kbps = rate === undefined ? undefined : EosQos.kbps(rate);
        return kbps === undefined ? [] : [`shape rate ${kbps}`];
    }

    private static queues(device: Device, settings: Port | Lag): string[] {
        const scheduler = settings.scheduler ? device.qos?.schedulers?.[settings.scheduler] : undefined;
        const classes = EosQos.traffic(device);
        if (!scheduler) return [];

        const weighted = scheduler.queues.filter((queue) => queue.share !== undefined);
        const top = Math.max(...weighted.map((queue) => classes.get(queue.class) ?? -1));
        const blocks = scheduler.queues.flatMap((queue) => {
            const tc = classes.get(queue.class)!;
            const kbps = queue.max === undefined ? undefined : EosQos.kbps(queue.max);
            const body = [
                ...(queue.share !== undefined && tc === top ? ["no priority"] : []),
                ...(queue.share !== undefined ? [`bandwidth percent ${queue.share}`] : []),
                ...(kbps === undefined ? [] : [`shape rate ${kbps}`]),
            ];
            return body.length ? [{ tc, body }] : [];
        });

        return blocks
            .sort((a, b) => a.tc - b.tc)
            .flatMap(({ tc, body }) => [`tx-queue ${tc}`, ...body.map((line) => `${EosNames.INDENT}${line}`)]);
    }

    private static policy(device: Device, holder: Holder): string[] {
        const limit = EosQos.policers(device).find(({ holders }) => holders.includes(holder.name));
        return limit ? [`service-policy type qos input ${limit.name}`] : [];
    }

    private static policers(device: Device): Policer[] {
        const found: Policer[] = [];

        for (const { name, settings } of EosQos.holders(device)) {
            const limit = settings.rate_limit?.input;
            const police = limit === undefined ? undefined : EosQos.police(limit);
            if (police === undefined) continue;

            const same = found.find((policer) => policer.police === police);
            if (same) same.holders.push(name);
            else found.push({ name: `${EosQos.INPUT}-${found.length + 1}`, police, holders: [name] });
        }

        return found;
    }

    private static police(limit: Limit | TwoRateLimit): string | undefined {
        if (typeof limit === "string") return undefined;

        const committed = EosQos.bps(limit.cir);
        if (committed === undefined) return undefined;
        const first = `police rate ${committed} bps burst-size ${limit.bc} bytes`;
        if (!Derive.isTwoRate(limit)) return first;

        const peak = EosQos.bps(limit.pir);
        return peak === undefined
            ? undefined
            : `${first} action set dscp ${Derive.DSCP[limit.exceed.dscp]} rate ${peak} bps burst-size ${limit.be} bytes`;
    }

    static refused(device: Device): string[] {
        return [
            ...EosQos.classRefusals(device),
            ...EosQos.schedulerRefusals(device),
            ...EosQos.holderRefusals(device),
            ...EosQos.limitRefusals(device),
            ...EosQos.markingRefusals(device),
        ];
    }

    private static classRefusals(device: Device): string[] {
        const count = Object.keys(device.qos?.classes ?? {}).length;
        if (count <= EosQos.TRAFFIC_CLASSES) return [];
        return [
            `qos.classes: The config has ${count} classes. The switch has ${EosQos.TRAFFIC_CLASSES} traffic classes, one for each class. Write a maximum of ${EosQos.TRAFFIC_CLASSES}.`,
        ];
    }

    private static schedulerRefusals(device: Device): string[] {
        const found: string[] = [];
        const classes = EosQos.traffic(device);

        for (const [name, scheduler] of Object.entries(device.qos?.schedulers ?? {})) {
            if (!scheduler) continue;

            const where = `qos.schedulers.${name}`;
            const strict = scheduler.queues.filter((queue) => queue.priority === "strict");
            if (strict.length > 1)
                found.push(
                    `${where}.queues: The scheduler has ${strict.length} strict queues. EOS sends the strict queue of the higher rank first, but the strict queues of Circuit are equal. Write one strict queue.`
                );

            scheduler.queues.forEach((queue, index) => {
                const at = `${where}.queues[${index}]`;
                if (queue.depth_packets !== undefined)
                    found.push(
                        `${at}.depth_packets: EOS cannot set this. Its queue limits are in segments of the buffer, not in packets. Remove it.`
                    );
                if (queue.red)
                    found.push(
                        `${at}.red: EOS cannot set this. Its random-detect marks ECN on a transmit queue, and does not drop packets before the queue is full. Remove it.`
                    );
                if (queue.max !== undefined) found.push(...EosQos.shapeRefusal(`${at}.max`, queue.max));
            });

            const top = Math.max(
                ...scheduler.queues.filter((queue) => queue.share !== undefined).map((queue) => classes.get(queue.class) ?? -1)
            );
            for (const queue of strict)
                if ((classes.get(queue.class) ?? Infinity) < top)
                    found.push(
                        `${where}.queues: The strict class ${queue.class} is below a weighted queue. EOS makes each queue below a round robin queue round robin too. Write ${queue.class} last in qos.classes.`
                    );

            if (scheduler.rate !== undefined) found.push(...EosQos.shapeRefusal(`${where}.rate`, scheduler.rate));
        }

        return found;
    }

    private static shapeRefusal(where: string, rate: Rate): string[] {
        const kbps = EosQos.kbps(rate);
        const { min, max } = EosQos.SHAPE_KBPS;
        if (kbps === undefined) return [`${where} ${rate}: EOS shapes in steps of 1 kbit/s. Write a rate in those steps.`];
        if (kbps < min || kbps > max)
            return [`${where} ${rate}: EOS shapes from ${min}k to ${max / EosQos.KBIT / EosQos.KBIT}G. Write a rate in that range.`];
        return [];
    }

    private static holderRefusals(device: Device): string[] {
        const found: string[] = [];
        const classes = EosQos.traffic(device);

        for (const holder of EosQos.holders(device)) {
            const { where, settings } = holder;
            const trusted = EosQos.trusted(settings);
            if (trusted === "both")
                found.push(
                    `${where}.qos_trust dscp and pcp: EOS trusts the DSCP or the CoS of a port. If a port trusts the DSCP, a packet without one gets the default DSCP of the port. Write one of them.`
                );

            if (classes.size && trusted === "none" && EosQos.fallbackCode(device, "pcp") === undefined)
                found.push(
                    `${where}: If a port has no trust, each packet gets the class of the default CoS. But each PCP is in a class other than ${device.qos?.default_class}. Remove one PCP from the classes.`
                );

            const scheduler = settings.scheduler ? device.qos?.schedulers?.[settings.scheduler] : undefined;
            const output = settings.rate_limit?.output;
            if (scheduler?.rate !== undefined && typeof output === "string")
                found.push(
                    `${where}.rate_limit.output with the rate of the scheduler: EOS has one shape rate for a port. Write one of the two.`
                );
        }

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const reason = EosNames.isManagement(device, name)
                ? "The management port only routes packets. Remove it."
                : port.in_lag
                  ? "The LAG has this setting. Write it on the LAG."
                  : undefined;
            if (!reason) continue;
            for (const key of ["scheduler", "qos_trust", "rate_limit"] as const)
                if (port[key] !== undefined) found.push(`${where}.${key}: ${reason}`);
        }

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            const where = `interfaces.vlan_interface.${name}`;
            if (iface?.scheduler !== undefined)
                found.push(`${where}.scheduler: EOS has queues on a port or a LAG. Write it on the ports of the VLAN.`);
            if (iface?.qos_trust !== undefined)
                found.push(`${where}.qos_trust: EOS trusts the CoS or the DSCP on a port or a LAG. Write it on the ports of the VLAN.`);
        }

        const cake = "EOS has no CAKE. Shape the rate with rate_limit.output, which uses the queues.";
        for (const kind of ["ethernet", "lag", "vlan_interface"] as const)
            for (const [name, settings] of Object.entries<{ shaping?: { algorithm: string } } | undefined>(device.interfaces?.[kind] ?? {}))
                if (settings?.shaping) found.push(`interfaces.${kind}.${name}.shaping.algorithm ${settings.shaping.algorithm}: ${cake}`);

        return found;
    }

    private static limitRefusals(device: Device): string[] {
        const found: string[] = [];

        for (const { where, kind, name, rateLimit } of Derive.rateLimited(device)) {
            const direction = (side: "input" | "output") => `${where}.rate_limit.${side}`;
            const port = kind === "ethernet" ? device.interfaces?.ethernet?.[name] : undefined;
            if (kind !== "vlan_interface" && (port?.in_lag || (port && EosNames.isManagement(device, name)))) continue;

            if (rateLimit.per_prefix)
                found.push(
                    `${where}.rate_limit.per_prefix: EOS has no rate for each prefix. A policer is a class of an ACL, thus each customer needs one. Write rate_limit on the interface of each customer.`
                );

            if (kind === "vlan_interface") {
                if (rateLimit.input)
                    found.push(
                        `${direction("input")} on a VLAN interface: Arista gives QoS policies on an SVI to the DCS-7500E, 7280E, 7010, 7050X, 7250X, 7300X, and 7020TR. The 7060X does not have them. Write it on the ports of the VLAN.`
                    );
                if (rateLimit.output)
                    found.push(
                        `${direction("output")} on a VLAN interface: EOS shapes a port or a LAG. Write it on the ports of the VLAN.`
                    );
                continue;
            }

            const input = rateLimit.input;
            if (typeof input === "string") found.push(EosQos.noBurst(direction("input"), input));
            else if (input) {
                for (const rate of Derive.isTwoRate(input) ? [input.cir, input.pir] : [input.cir])
                    if (EosQos.bps(rate) === undefined)
                        found.push(`${direction("input")} ${rate}: EOS polices in steps of 1 bit/s. Write a rate in those steps.`);
                if (rateLimit.input && Derive.isTwoRate(input) && Derive.bitsPerSecond(input.pir) < Derive.bitsPerSecond(input.cir))
                    found.push(
                        `${direction("input")}: The pir ${input.pir} is below the cir ${input.cir}. Write a pir that is equal to the cir or more.`
                    );
            }

            const output = rateLimit.output;
            if (output !== undefined && Derive.isTwoRate(output))
                found.push(
                    `${direction("output")}: The limit has two rates. EOS shapes to one rate, without a second rate or a burst. Write one rate.`
                );
            else if (typeof output === "object")
                found.push(
                    `${direction("output")}: The limit has a burst, and shape rate accepts none. Write only the rate, "${output.cir}".`
                );
            else if (output !== undefined) found.push(...EosQos.shapeRefusal(direction("output"), output));
        }

        return found;
    }

    private static noBurst(where: string, rate: Rate): string {
        const burst = Math.ceil((Derive.bitsPerSecond(rate) * EosQos.SUGGESTED_BURST_SECONDS) / Derive.BITS_PER_BYTE);
        return `${where} ${rate}: The police command of EOS needs a burst with the rate. Write { cir: "${rate}", bc: ${burst} }, which is 10 ms at the rate, or use a different burst.`;
    }

    private static markingRefusals(device: Device): string[] {
        if (!device.qos?.marking?.length) return [];
        return [
            "qos.marking: The TCAM of the switch has no space for an input policy that matches packets. Circuit does not change the TCAM profile on EOS. Remove it.",
        ];
    }
}
