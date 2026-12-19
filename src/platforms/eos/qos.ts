// Classes, schedulers, marking, and rate limits on Arista EOS. A DCS-7060CX-32S has a Tomahawk chip, which Arista's chipset table maps to its Trident and Tomahawk QoS pages. Forms are from the manual of EOS 4.37, the newest online.

import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, Dscp, Family, Lag, Limit, MarkingRule, Port, Ports, Rate, TwoRateLimit } from "../../model";
import { EosNames } from "./names";

/** A port or a LAG that carries QoS settings: a port in a LAG leaves them to its LAG, and the management port has none. */
type Holder = { where: string; kind: "ethernet" | "lag"; name: string; settings: Port | Lag };

/** An input policer shared by every interface with the same limit. */
type Policer = { name: string; police: string; holders: string[] };

/** What a rule's ACL entries hold, by family. */
type Entries = Record<Family, string[]>;

export class EosQos {
    /** Key patterns this file renders, in the form `EosUnsupported.RENDERED` takes. Rule `description` and `in_interface` are left out: the allowlist refuses them. */
    static readonly RENDERED: readonly string[] = [
        "qos.default_class",
        ...["dscp", "pcp"].map((key) => `qos.classes.*.${key}`),
        ...["rate", "queues[].class", "queues[].priority", "queues[].share", "queues[].max", "queues[].depth_packets", "queues[].red"].map(
            (key) => `qos.schedulers.*.${key}`
        ),
        ...["family", "protocol", "src", "dst", "src_address_set", "dst_address_set", "src_port", "dst_port", "dscp"].map(
            (key) => `qos.marking[].if.${key}`
        ),
        ...["out_interface", "out_interface_set"].map((key) => `qos.marking[].if.${key}`),
        ...["dscp", "pcp", "class"].map((key) => `qos.marking[].then.${key}`),
        ...(["ethernet", "lag", "vlan_interface"] as const).flatMap((kind) => [
            ...["scheduler", "qos_trust", "shaping.algorithm", "shaping.mbps"].map((key) => `interfaces.${kind}.*.${key}`),
            ...["input", "output"].flatMap((direction) =>
                ["cir", "bc", "pir", "be", "exceed.dscp"].map((key) => `interfaces.${kind}.*.rate_limit.${direction}.${key}`)
            ),
            ...["ipv4", "ipv6", "input", "output"].map((key) => `interfaces.${kind}.*.rate_limit.per_prefix.${key}`),
        ]),
    ];

    /** The traffic classes of the chip, 0 to 7. */
    private static readonly TRAFFIC_CLASSES = 8;

    /** The traffic class EOS gives each step of its factory maps: a step is 8 DSCPs, or one CoS. */
    private static readonly FACTORY_CLASS = [1, 0, 2, 3, 4, 5, 6, 7];

    private static readonly DSCPS = 64;

    private static readonly PCPS = 8;

    private static readonly DSCPS_PER_STEP = 8;

    /** The rates a shaper takes, in kbit/s. */
    private static readonly SHAPE_KBPS = { min: 8, max: 40_000_000 };

    private static readonly KBIT = 1000;

    /** The burst a refusal suggests for a policer, in seconds at its rate. */
    private static readonly SUGGESTED_BURST_SECONDS = 0.01;

    /** The protocols whose ACL entries are built, and the ones that have ports. */
    private static readonly PROTOCOLS = ["tcp", "udp", "icmp"] as const;
    private static readonly PORTED = ["tcp", "udp"] as const;

    /** The step between two ACL entries, as EOS numbers a list entered without numbers. */
    private static readonly ACL_STEP = 10;

    private static readonly MARKING = "circuit-marking";

    private static readonly INPUT = "circuit-input";

    private static readonly NOT_BUILT = "which Circuit doesn't build on EOS yet";

    /** The ways EOS spells a DSCP in an ACL. The others print as numbers. */
    private static readonly DSCP_KEYWORD: Readonly<Partial<Record<Dscp, string>>> = {
        cs1: "cs1",
        cs2: "cs2",
        cs3: "cs3",
        cs4: "cs4",
        cs5: "cs5",
        cs6: "cs6",
        cs7: "cs7",
        af11: "af11",
        af12: "af12",
        af13: "af13",
        af21: "af21",
        af22: "af22",
        af23: "af23",
        af31: "af31",
        af32: "af32",
        af33: "af33",
        af41: "af41",
        af42: "af42",
        af43: "af43",
        ef: "ef",
    };

    /** The traffic class of each class: the default class first, then the others as `qos.classes` lists them. Empty without a default class. */
    private static traffic(device: Device): Map<string, number> {
        const fallback = device.qos?.default_class;
        if (!fallback) return new Map();

        const others = Object.keys(device.qos?.classes ?? {}).filter((name) => name !== fallback);
        return new Map([fallback, ...others].map((name, index) => [name, index]));
    }

    /** The traffic class of each DSCP or PCP: the class that lists it, else the default class. */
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

    /** The lowest DSCP or PCP that is in the default class: the port's own default, which sorts what carries none. */
    private static fallbackCode(device: Device, field: "dscp" | "pcp"): number | undefined {
        const fallback = EosQos.traffic(device).get(device.qos?.default_class ?? "");
        const found = EosQos.codes(device, field).indexOf(fallback ?? -1);
        return found === -1 ? undefined : found;
    }

    /** Ports and LAGs that carry QoS: not the management port, and not a port in a LAG. */
    private static holders(device: Device): Holder[] {
        const ports = Derive.ports(device)
            .filter(([name, port]) => !port.in_lag && !EosNames.isManagement(name))
            .map(([name, settings]): Holder => ({ where: `interfaces.ethernet.${name}`, kind: "ethernet", name, settings }));
        const lags = Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, settings]): Holder[] =>
            settings ? [{ where: `interfaces.lag.${name}`, kind: "lag", name, settings }] : []
        );
        return [...ports, ...lags];
    }

    /** What a holder trusts, as EOS says it: CoS for the PCP. Both is refused. */
    private static trusted(settings: Port | Lag): "dscp" | "cos" | "none" | "both" {
        const trust = settings.qos_trust ?? [];
        if (trust.includes("dscp") && trust.includes("pcp")) return "both";
        if (trust.includes("dscp")) return "dscp";
        return trust.includes("pcp") ? "cos" : "none";
    }

    /** A rate in whole kbit/s, or undefined when it isn't. */
    private static kbps(rate: Rate): number | undefined {
        const value = Derive.bitsPerSecond(rate) / EosQos.KBIT;
        return Number.isInteger(value) ? value : undefined;
    }

    /** A rate in whole bit/s, or undefined when it isn't. */
    private static bps(rate: Rate): number | undefined {
        const value = Derive.bitsPerSecond(rate);
        return Number.isInteger(value) ? value : undefined;
    }

    /** EOS's own maps send each DSCP and CoS to a traffic class. Only a code point that goes elsewhere prints, grouped by its class. */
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

    /** A DSCP-trusted or untrusted port gets a new CoS from its traffic class, unless told not to. Circuit's packet leaves with the PCP it came with. */
    private static rewrite(device: Device): string[] {
        if (!EosQos.traffic(device).size) return [];
        return EosQos.holders(device).some(({ settings }) => EosQos.trusted(settings) !== "cos") ? ["no qos rewrite cos"] : [];
    }

    /** The top-level lines: the maps from DSCP and CoS to a traffic class, then what marking and input limits are made of. */
    static lines(device: Device): string[] {
        const marking = EosQos.marking(device);
        const policers = EosQos.policers(device);
        return [
            ...EosQos.maps(device),
            ...EosQos.rewrite(device),
            ...marking.acls,
            ...marking.classMaps,
            ...marking.policy,
            ...policers.flatMap(({ name, police }) => [
                `policy-map type quality-of-service ${name}`,
                `${EosNames.INDENT}class class-default`,
                `${EosNames.INDENT}${EosNames.INDENT}${police}`,
            ]),
        ];
    }

    /** A port's or LAG's own lines: its trust, its shaping and queues, and the policy it takes. */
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

    /**
     * A port sorts a packet by its CoS, its DSCP, or nothing. A port that trusts the DSCP sorts a packet without one by the port's default DSCP, and an untrusted port every packet by its default CoS. So those defaults must name the default class.
     */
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

    /** The rate of everything a port or LAG sends: its scheduler's rate, else its output limit. */
    private static rate(device: Device, settings: Port | Lag): Rate | undefined {
        const scheduler = settings.scheduler ? device.qos?.schedulers?.[settings.scheduler] : undefined;
        const output = settings.rate_limit?.output;
        return scheduler?.rate ?? (typeof output === "string" ? output : undefined);
    }

    /** The port's shape rate, which EOS prints in kbit/s without the unit. */
    private static shaper(device: Device, settings: Port | Lag): string[] {
        const rate = EosQos.rate(device, settings);
        const kbps = rate === undefined ? undefined : EosQos.kbps(rate);
        return kbps === undefined ? [] : [`shape rate ${kbps}`];
    }

    /**
     * A queue of a scheduler: its traffic class is its transmit queue, `tx-queue` 0 to 7 on this switch. A strict queue is the default, and a round robin queue takes every queue below it, so `no priority` goes on the highest weighted queue.
     */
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

    /** The one input policy a port or LAG takes: its own limit, else the marking policy on a routed one. */
    private static policy(device: Device, holder: Holder): string[] {
        const limit = EosQos.policers(device).find(({ holders }) => holders.includes(holder.name));
        if (limit) return [`service-policy type qos input ${limit.name}`];
        if (EosNames.isSwitched(holder.settings) || !EosQos.marking(device).policy.length) return [];
        return [`service-policy type qos input ${EosQos.MARKING}`];
    }

    /** What EOS needs for an input limit: a policer in the one class of a policy, which each interface with the same limit shares. */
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

    /** A policer in the form EOS prints. One rate is `police rate`, two is the second rate after the DSCP of what passes between them. */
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

    /** The ACLs, class maps, and the policy of the marking rules. */
    private static marking(device: Device): { acls: string[]; classMaps: string[]; policy: string[] } {
        const acls: string[] = [];
        const classMaps: string[] = [];
        const classes: string[][] = [];

        (device.qos?.marking ?? []).forEach((rule, index) => {
            const entries = EosQos.entries(device, rule);
            for (const family of ["ipv4", "ipv6"] as const) {
                if (!entries[family].length) continue;

                const name = `${EosQos.MARKING}-${index + 1}${family === "ipv6" ? "-v6" : ""}`;
                const keyword = family === "ipv4" ? "ip" : "ipv6";
                acls.push(
                    `${keyword} access-list ${name}`,
                    ...entries[family].map((entry, at) => `${EosNames.INDENT}${(at + 1) * EosQos.ACL_STEP} ${entry}`)
                );
                classMaps.push(`class-map type qos match-any ${name}`, `${EosNames.INDENT}match ${keyword} access-group ${name}`);
                classes.push([
                    `${EosNames.INDENT}class ${name}`,
                    ...EosQos.actions(device, rule).map((line) => `${EosNames.INDENT}${EosNames.INDENT}${line}`),
                ]);
            }
        });

        if (!classes.length) return { acls, classMaps, policy: [] };

        // A class typed without a place goes to the top of the policy, so the last rule is typed first and the first rule ends up first.
        const policy = [
            `policy-map type quality-of-service ${EosQos.MARKING}`,
            ...classes.reverse().flat(),
            `${EosNames.INDENT}class class-default`,
        ];
        return { acls, classMaps, policy };
    }

    /** What a marking rule writes: the DSCP, the CoS, and the traffic class, which a rule that writes a DSCP also gives the class of that DSCP. */
    private static actions(device: Device, rule: MarkingRule): string[] {
        const { dscp, pcp, class: named } = rule.then;
        const classes = EosQos.traffic(device);
        const tc =
            named !== undefined
                ? classes.get(named)
                : dscp !== undefined && classes.size
                  ? EosQos.codes(device, "dscp")[Derive.DSCP[dscp]]
                  : undefined;

        return [
            ...(dscp === undefined ? [] : [`set dscp ${Derive.DSCP[dscp]}`]),
            ...(pcp === undefined ? [] : [`set cos ${pcp}`]),
            ...(tc === undefined ? [] : [`set traffic-class ${tc}`]),
        ];
    }

    /** The ACL entries of a rule, without their numbers: one for each combination of protocol, address, port, and DSCP. */
    private static entries(device: Device, rule: MarkingRule): Entries {
        const match = rule.if ?? {};
        const ported = match.src_port !== undefined || match.dst_port !== undefined;
        const dscps =
            match.dscp === undefined ? [""] : [match.dscp].flat().map((dscp) => `dscp ${EosQos.DSCP_KEYWORD[dscp] ?? Derive.DSCP[dscp]}`);
        const found: Entries = { ipv4: [], ipv6: [] };

        for (const family of ["ipv4", "ipv6"] as const) {
            if (match.family && match.family !== family) continue;

            const src = EosQos.addresses(device, match.src, match.src_address_set, family);
            const dst = EosQos.addresses(device, match.dst, match.dst_address_set, family);
            if (src?.length === 0 || dst?.length === 0) continue;

            const plain = family === "ipv4" ? "ip" : "ipv6";
            const protocols = (match.protocol !== undefined ? [match.protocol] : ported ? [...EosQos.PORTED] : [plain]).map((protocol) =>
                protocol === "icmp" && family === "ipv6" ? "icmpv6" : String(protocol)
            );
            const rows = EosQos.product([
                protocols,
                src ?? ["any"],
                EosQos.eachPort(match.src_port),
                dst ?? ["any"],
                EosQos.eachPort(match.dst_port),
                dscps,
            ]);
            for (const [protocol, from, sport, to, dport, dscp] of rows)
                found[family].push(["permit", protocol, from, sport, to, dport, dscp].filter((word) => word !== "").join(" "));
        }

        return found;
    }

    /** Every way to take one item from each list, in order. */
    private static product(lists: readonly (readonly string[])[]): string[][] {
        return lists.reduce<string[][]>((rows, list) => rows.flatMap((row) => list.map((item) => [...row, item])), [[]]);
    }

    /** A side's prefixes of the family as an ACL writes them, or undefined when the rule matches any address. An empty list matches no packet of the family. */
    private static addresses(
        device: Device,
        prefixes: string | readonly string[] | undefined,
        set: string | undefined,
        family: Family
    ): string[] | undefined {
        const listed = set ? Derive.addressSet(device, set) : prefixes === undefined ? undefined : [prefixes].flat();
        if (listed === undefined) return undefined;

        return listed
            .map((entry) => Address.canonical(entry))
            .filter((entry) => Address.family(Address.host(entry)) === family)
            .map((entry) => {
                const { addr, len } = Address.split(Address.withLength(entry));
                if (len === 0) return "any";
                return len === Address.bits(family) ? `host ${addr}` : Address.prefixOf(`${addr}/${len}`);
            });
    }

    /** Each port or range as an ACL entry writes it, `eq 80` or `range 1000 2000`. One empty word when the rule names none. */
    private static eachPort(ports: Ports | undefined): string[] {
        if (ports === undefined) return [""];
        return [ports].flat().map((port) => {
            if (typeof port === "number") return `eq ${port}`;
            return port.min === port.max ? `eq ${port.min}` : `range ${port.min} ${port.max}`;
        });
    }

    /** What EOS can't take, or that Circuit doesn't build on it yet, each with what to write instead. */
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
            `qos.classes, ${count} of them: the switch has ${EosQos.TRAFFIC_CLASSES} traffic classes, one for each class: write ${EosQos.TRAFFIC_CLASSES} or fewer`,
        ];
    }

    /** A strict queue goes first only above every round robin queue (Arista's QoS guide, priority). */
    private static schedulerRefusals(device: Device): string[] {
        const found: string[] = [];
        const classes = EosQos.traffic(device);

        for (const [name, scheduler] of Object.entries(device.qos?.schedulers ?? {})) {
            if (!scheduler) continue;

            const where = `qos.schedulers.${name}`;
            const strict = scheduler.queues.filter((queue) => queue.priority === "strict");
            if (strict.length > 1)
                found.push(
                    `${where}.queues, ${strict.length} strict queues: EOS sends the strict queue of the higher rank first, where Circuit's take turns: write one strict queue`
                );

            scheduler.queues.forEach((queue, index) => {
                const at = `${where}.queues[${index}]`;
                if (queue.depth_packets !== undefined)
                    found.push(`${at}.depth_packets, which EOS can't set: its queue limits are in segments of the buffer, not packets`);
                if (queue.red)
                    found.push(`${at}.red, which EOS can't set: random-detect marks ECN on a transmit queue, and drops nothing early`);
                if (queue.max !== undefined) found.push(...EosQos.shapeRefusal(`${at}.max`, queue.max));
            });

            const top = Math.max(
                ...scheduler.queues.filter((queue) => queue.share !== undefined).map((queue) => classes.get(queue.class) ?? -1)
            );
            for (const queue of strict)
                if ((classes.get(queue.class) ?? Infinity) < top)
                    found.push(
                        `${where}.queues, strict class ${queue.class} is below a weighted queue: EOS makes every queue below a round robin queue round robin too. Write ${queue.class} last in qos.classes`
                    );

            if (scheduler.rate !== undefined) found.push(...EosQos.shapeRefusal(`${where}.rate`, scheduler.rate));
        }

        return found;
    }

    /** A shape rate is whole kbit/s in the range EOS takes. */
    private static shapeRefusal(where: string, rate: Rate): string[] {
        const kbps = EosQos.kbps(rate);
        const { min, max } = EosQos.SHAPE_KBPS;
        if (kbps === undefined) return [`${where} ${rate}, EOS shapes to whole kbit/s: write a rate in whole kbit/s`];
        if (kbps < min || kbps > max)
            return [`${where} ${rate}, EOS shapes from ${min}k to ${max / EosQos.KBIT / EosQos.KBIT}G: write a rate in that range`];
        return [];
    }

    /** Trust, schedulers, and shaping where EOS has none, and the defaults a port can't be given. */
    private static holderRefusals(device: Device): string[] {
        const found: string[] = [];
        const classes = EosQos.traffic(device);

        for (const holder of EosQos.holders(device)) {
            const { where, settings } = holder;
            const trusted = EosQos.trusted(settings);
            if (trusted === "both")
                found.push(
                    `${where}.qos_trust dscp and pcp, EOS trusts the DSCP or the CoS of a port, and a port that trusts the DSCP sorts a packet without one by its default DSCP: write one`
                );

            if (
                classes.size &&
                (trusted === "dscp" || trusted === "none") &&
                EosQos.fallbackCode(device, trusted === "dscp" ? "dscp" : "pcp") === undefined
            ) {
                const what =
                    trusted === "dscp"
                        ? "a DSCP-trusted port puts a packet without a DSCP in the class of its default DSCP"
                        : "an untrusted port puts every packet in the class of its default CoS";
                const field = trusted === "dscp" ? "DSCP" : "PCP";
                found.push(
                    `${where}, ${what}, and every ${field} is in a class other than ${device.qos?.default_class}: leave one ${field} out of the classes`
                );
            }

            const scheduler = settings.scheduler ? device.qos?.schedulers?.[settings.scheduler] : undefined;
            const output = settings.rate_limit?.output;
            if (scheduler?.rate !== undefined && typeof output === "string")
                found.push(`${where}.rate_limit.output beside the scheduler's rate: both are the port's shape rate. Write one of them`);
        }

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const reason = EosNames.isManagement(name)
                ? "the management port only routes"
                : port.in_lag
                  ? "the LAG carries it: write it on the LAG"
                  : undefined;
            if (!reason) continue;
            for (const key of ["scheduler", "qos_trust", "rate_limit"] as const)
                if (port[key] !== undefined) found.push(`${where}.${key}, ${reason}`);
        }

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            const where = `interfaces.vlan_interface.${name}`;
            if (iface?.scheduler !== undefined)
                found.push(`${where}.scheduler, EOS queues what leaves a port or a LAG: write it on the ports the VLAN leaves through`);
            if (iface?.qos_trust !== undefined)
                found.push(`${where}.qos_trust, EOS trusts the CoS or the DSCP on a port or a LAG: write it on the VLAN's ports`);
        }

        const cake = "EOS has no CAKE: shape the rate with rate_limit.output, which waits in the queues";
        for (const kind of ["ethernet", "lag", "vlan_interface"] as const)
            for (const [name, settings] of Object.entries<{ shaping?: { algorithm: string } } | undefined>(device.interfaces?.[kind] ?? {}))
                if (settings?.shaping) found.push(`interfaces.${kind}.${name}.shaping.algorithm ${settings.shaping.algorithm}, ${cake}`);

        return found;
    }

    private static limitRefusals(device: Device): string[] {
        const found: string[] = [];

        for (const { where, kind, name, rateLimit } of Derive.rateLimited(device)) {
            const direction = (side: "input" | "output") => `${where}.rate_limit.${side}`;
            const port = kind === "ethernet" ? device.interfaces?.ethernet?.[name] : undefined;
            if (kind !== "vlan_interface" && (port?.in_lag || (port && EosNames.isManagement(name)))) continue;

            if (rateLimit.per_prefix)
                found.push(
                    `${where}.rate_limit.per_prefix, EOS has no rate for each prefix: a policer is a class of an ACL, so each customer would need one. Write rate_limit on each customer's own interface`
                );

            if (kind === "vlan_interface") {
                if (rateLimit.input)
                    found.push(
                        `${direction("input")}, on a VLAN interface: Arista lists QoS policies on an SVI for the DCS-7500E, 7280E, 7010, 7050X, 7250X, 7300X, and 7020TR, not the 7060X. Write it on the VLAN's ports`
                    );
                if (rateLimit.output)
                    found.push(
                        `${direction("output")}, on a VLAN interface: EOS shapes a port or a LAG. Write it on the ports the VLAN leaves through`
                    );
                continue;
            }

            const input = rateLimit.input;
            if (typeof input === "string") found.push(EosQos.noBurst(direction("input"), input));
            else if (input) {
                for (const rate of Derive.isTwoRate(input) ? [input.cir, input.pir] : [input.cir])
                    if (EosQos.bps(rate) === undefined)
                        found.push(`${direction("input")} ${rate}, EOS polices whole bit/s: write a whole number`);
                if (rateLimit.input && Derive.isTwoRate(input) && Derive.bitsPerSecond(input.pir) < Derive.bitsPerSecond(input.cir))
                    found.push(`${direction("input")}, pir ${input.pir} is below cir ${input.cir}: write a pir of at least the cir`);
            }

            const output = rateLimit.output;
            if (output !== undefined && Derive.isTwoRate(output))
                found.push(`${direction("output")}, two rates: EOS shapes to one rate, with no second rate or burst. Write one rate`);
            else if (typeof output === "object")
                found.push(`${direction("output")}, a burst: shape rate takes none. Write the rate alone, "${output.cir}"`);
            else if (output !== undefined) found.push(...EosQos.shapeRefusal(direction("output"), output));
        }

        return found;
    }

    /** A plain rate has no burst, and EOS's police command takes the rate and the burst together. */
    private static noBurst(where: string, rate: Rate): string {
        const burst = Math.ceil((Derive.bitsPerSecond(rate) * EosQos.SUGGESTED_BURST_SECONDS) / Derive.BITS_PER_BYTE);
        return `${where} ${rate}, EOS's police command takes a burst with the rate: write { cir: "${rate}", bc: ${burst} }, 10 ms at the rate, or a burst of your own`;
    }

    private static markingRefusals(device: Device): string[] {
        const found: string[] = [];
        const rules = device.qos?.marking ?? [];
        if (!rules.length) return found;

        if (Object.keys(device.interfaces?.vlan_interface ?? {}).length)
            found.push(
                "qos.marking, beside VLAN interfaces: EOS marks with an input policy on a port, which marks what the port switches too, and Arista lists QoS policies on an SVI for the DCS-7500E, 7280E, 7010, 7050X, 7250X, 7300X, and 7020TR, not the 7060X"
            );

        rules.forEach((rule, index) => {
            const where = `qos.marking[${index}]`;
            for (const key of ["out_interface", "out_interface_set"] as const)
                if (rule.if?.[key] !== undefined)
                    found.push(
                        `${where}.if.${key}, which an input policy can't see: it runs where the packet arrives, before EOS picks the port it leaves through`
                    );

            const protocol = rule.if?.protocol;
            const known = (EosQos.PROTOCOLS as readonly (string | number)[]).includes(protocol ?? "tcp");
            if (protocol !== undefined && !known)
                found.push(`${where}.if.protocol ${protocol}, ${EosQos.NOT_BUILT}: write tcp, udp, or icmp`);
            const ported = rule.if?.src_port !== undefined || rule.if?.dst_port !== undefined;
            if (ported && protocol !== undefined && !(EosQos.PORTED as readonly (string | number)[]).includes(protocol))
                found.push(`${where}.if, ports with protocol ${protocol}: only TCP and UDP have ports`);
        });

        for (const holder of EosQos.holders(device)) {
            if (EosNames.isSwitched(holder.settings)) continue;
            if (holder.settings.rate_limit?.input !== undefined)
                found.push(
                    `${holder.where}.rate_limit.input beside qos.marking: a port takes one input policy, and the policer of each class is a bucket of its own, so one rate can't hold across them`
                );
        }

        return found;
    }
}
