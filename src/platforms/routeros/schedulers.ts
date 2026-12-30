import { Derive } from "../../core/derive";
import type { Device, MarkingRule, Queue, Rate, Red, Switched } from "../../model";
import { RouterOsQueues } from "./queues";
import type { RouterOsRender, Value } from "./render";

export class RouterOsSchedulers {
    private static readonly MANGLE = ["/ip firewall mangle", "/ipv6 firewall mangle"] as const;

    private static readonly STRICT_PRIORITY = 1;

    private static readonly PERCENT = 100;

    private static readonly STEP = 1000;

    private static readonly RED_PACKET_BYTES = 1500;

    private static readonly RED_BURST_PARTS = 3;

    private static readonly TRUST = {
        none: "qos-trust-none",
        dscp: "qos-trust-dscp",
        pcp: "qos-trust-pcp",
        all: "qos-trust-dscp-pcp",
    } as const;

    static render(render: RouterOsRender, device: Device): void {
        const qos = device.qos;
        const fallback = qos?.default_class;
        if (!fallback || !RouterOsSchedulers.schedules(device)) return;

        const others = Object.entries(qos.classes ?? {}).filter(([each]) => each !== fallback);
        const listed = others.flatMap(([each, settings]) => (settings?.dscp ?? []).map((dscp) => ({ each, dscp: Derive.DSCP[dscp] })));
        const tagged = others.flatMap(([each, settings]) => (settings?.pcp ?? []).map((pcp) => ({ each, pcp })));
        const marked = [...new Set((qos.marking ?? []).flatMap((rule) => RouterOsSchedulers.markedClass(device, rule) ?? []))];

        const trusts = listed.length + tagged.length > 0;
        const { TRUST } = RouterOsSchedulers;
        const used = new Set(trusts ? RouterOsSchedulers.trust(render, device) : []);
        const notPcpOnly = used.has(TRUST.pcp) ? `!${TRUST.pcp}` : undefined;
        const notDscpOnly = used.has(TRUST.dscp) ? `!${TRUST.dscp}` : undefined;

        for (const { name, scheduler: schedulerName } of Derive.scheduled(device)) {
            const scheduler = qos.schedulers?.[schedulerName];
            if (!scheduler?.rate) continue;

            const iface = render.name(name);
            const root = `${iface}-${schedulerName}`;
            const mark = (queue: string, match: Parameters<typeof RouterOsSchedulers.mark>[2] = {}) =>
                RouterOsSchedulers.mark(iface, `${root}-${queue}`, match);
            for (const menu of RouterOsSchedulers.MANGLE) {
                for (const each of marked) render.add(menu, "add", mark(each, { "packet-mark": each }));
                if (trusts) render.add(menu, "add", mark(fallback, { "packet-mark": TRUST.none }));
                for (const { each, dscp } of listed) render.add(menu, "add", mark(each, { dscp, "packet-mark": notPcpOnly }));
                for (const { each, pcp } of tagged)
                    render.add(menu, "add", mark(each, { "ingress-priority": pcp, "packet-mark": notDscpOnly }));
                render.add(menu, "add", mark(fallback));
            }
            RouterOsSchedulers.queues(render, root, scheduler.rate, scheduler.queues);
        }
    }

    private static schedules(device: Device): boolean {
        return Derive.scheduled(device).some(({ scheduler }) => device.qos?.schedulers?.[scheduler]?.rate);
    }

    static markedClass(device: Device, rule: MarkingRule): string | undefined {
        if (rule.then.class !== undefined) return rule.then.class;
        const dscp = rule.then.dscp;
        if (dscp === undefined || !device.qos?.default_class || !RouterOsSchedulers.schedules(device)) return undefined;
        return Object.entries(device.qos.classes ?? {}).find(([, settings]) => settings?.dscp?.includes(dscp))?.[0];
    }

    private static trust(render: RouterOsRender, device: Device): string[] {
        const { TRUST } = RouterOsSchedulers;
        const trusting = Derive.trusting(device).map(({ name, trust }) => {
            const dscp = trust.includes("dscp");
            const pcp = trust.includes("pcp");
            return { iface: render.name(name), mark: dscp && pcp ? TRUST.all : dscp ? TRUST.dscp : TRUST.pcp };
        });

        for (const menu of RouterOsSchedulers.MANGLE) {
            for (const { iface, mark } of trusting)
                render.add(menu, "add", { action: "mark-packet", chain: "forward", "in-interface": iface, "new-packet-mark": mark });
            render.add(menu, "add", { action: "mark-packet", chain: "forward", "new-packet-mark": TRUST.none, "packet-mark": "no-mark" });
        }
        return [...trusting.map(({ mark }) => mark), TRUST.none];
    }

    private static mark(
        iface: string,
        queue: string,
        match: { dscp?: number; "ingress-priority"?: number; "packet-mark"?: string } = {}
    ): Record<string, Value> {
        return {
            action: "mark-packet",
            chain: "postrouting",
            dscp: match.dscp,
            "ingress-priority": match["ingress-priority"],
            "new-packet-mark": queue,
            "out-interface": iface,
            "packet-mark": match["packet-mark"],
            passthrough: "no",
        };
    }

    private static queues(render: RouterOsRender, root: string, rate: Rate, queues: readonly Queue[]): void {
        const { STEP, PERCENT } = RouterOsSchedulers;
        const bits = Derive.bitsPerSecond(rate);
        const strict = queues.reduce((sum, queue) => sum + (queue.max ? Derive.bitsPerSecond(queue.max) : 0), 0);

        render.add("/queue tree", "add", { "max-limit": RouterOsQueues.rate(bits), name: root, parent: "global" });
        for (const queue of queues) {
            const leaf = `${root}-${queue.class}`;
            const max = queue.max ? Derive.bitsPerSecond(queue.max) : undefined;
            const kept = max ?? Math.floor(((queue.share ?? 0) * (bits - strict)) / PERCENT / STEP) * STEP;
            const type = RouterOsSchedulers.type(leaf, queue);
            if (type) render.add("/queue type", "add", type);
            render.add("/queue tree", "add", {
                "limit-at": RouterOsQueues.rate(kept),
                "max-limit": RouterOsQueues.rate(max ?? bits),
                name: leaf,
                "packet-mark": leaf,
                parent: root,
                priority: queue.priority === "strict" ? RouterOsSchedulers.STRICT_PRIORITY : undefined,
                queue: type ? leaf : undefined,
            });
        }
    }

    private static type(name: string, queue: Queue): Record<string, Value> | undefined {
        const depth = queue.depth_packets;
        if (depth === undefined) return undefined;
        if (!queue.red) return { kind: "pfifo", name, "pfifo-limit": depth };

        const { min, max } = RouterOsSchedulers.thresholds(depth, queue.red);
        return {
            kind: "red",
            name,
            "red-avg-packet": RouterOsSchedulers.RED_PACKET_BYTES,
            "red-burst": Math.ceil((min + min + max) / RouterOsSchedulers.RED_BURST_PARTS),
            "red-limit": depth,
            "red-max-threshold": max,
            "red-min-threshold": min,
        };
    }

    /** RED needs two different numbers of full packets. */
    private static thresholds(depth: number, red: Red): { min: number; max: number } {
        const packets = (percent: number) => Math.floor((depth * percent) / RouterOsSchedulers.PERCENT);
        return { min: packets(red.min_threshold_percent), max: packets(red.max_threshold_percent) };
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const scheduled = Derive.scheduled(device);
        const used = new Set(scheduled.map(({ scheduler }) => scheduler));

        for (const [name, scheduler] of Object.entries(device.qos?.schedulers ?? {})) {
            if (!scheduler || !used.has(name)) continue;
            if (scheduler.rate === undefined)
                found.push(
                    `qos.schedulers.${name} without rate: RouterOS holds packets in the queues only when the traffic is more than a rate. Write a rate that is slightly less than the speed of each interface with this scheduler.`
                );
            scheduler.queues.forEach((queue, index) => {
                if (queue.priority === "strict" && queue.max === undefined)
                    found.push(
                        `qos.schedulers.${name}.queues[${index}] strict without max: RouterOS sends a strict queue first only up to the rate that it keeps for the queue. Write max, the maximum rate of the class.`
                    );
                const depth = queue.depth_packets;
                if (depth === undefined || !queue.red) return;
                const { min, max } = RouterOsSchedulers.thresholds(depth, queue.red);
                if (min >= max && queue.red.min_threshold_percent < queue.red.max_threshold_percent)
                    found.push(
                        `qos.schedulers.${name}.queues[${index}].red: With ${depth} packets, the two thresholds become ${max} full packets, but the lower threshold must be less than the upper threshold. Increase the difference between them, or increase depth_packets.`
                    );
            });
        }

        for (const { where, kind, name } of Derive.trusting(device)) {
            const switched = kind === "vlan_interface" ? undefined : (device.interfaces?.[kind]?.[name] as Switched | undefined);
            if (switched?.access_vlan || switched?.trunk_vlans || switched?.qinq_vlan)
                found.push(
                    `${where}.qos_trust on a switched port or LAG: Its routed packets come through a VLAN interface. Write qos_trust on that interface.`
                );
        }

        const fastPath = Object.values(device.firewall?.filter ?? {}).some((chain) => chain?.rules?.some((rule) => rule.fast_path));
        for (const { where, kind, name } of scheduled) {
            const switched = kind === "vlan_interface" ? undefined : (device.interfaces?.[kind]?.[name] as Switched | undefined);
            if (switched?.access_vlan || switched?.trunk_vlans || switched?.qinq_vlan)
                found.push(
                    `${where}.scheduler on a switched port or LAG: Its routed packets go out through a VLAN interface. Write scheduler on that interface.`
                );
            if (fastPath)
                found.push(
                    `${where}.scheduler with a fast_path rule: The flows of that rule skip the mangle table and the queues. Remove fast_path.`
                );
            const software = kind === "vlan_interface" && device.interfaces?.vlan_interface?.[name]?.hardware_offload === false;
            if (device.system?.hardware_offload && !software)
                found.push(
                    `${where}.scheduler with system.hardware_offload: The traffic that the switch chip routes skips the queues. Write scheduler on a VLAN interface with hardware_offload: false.`
                );
        }

        return found;
    }
}
