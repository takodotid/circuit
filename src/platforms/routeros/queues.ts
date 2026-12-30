import { Derive } from "../../core/derive";
import type { Device, PerPrefix, Rate, Switched } from "../../model";
import type { RouterOsRender } from "./render";

export class RouterOsQueues {
    private static readonly BUCKET_SIZE = "0.1";
    private static readonly BUCKET_STEPS = 1000;
    private static readonly MAX_BUCKET = 10;
    private static readonly SMALL_FIFO = "default-small";

    static render(render: RouterOsRender, device: Device): void {
        for (const { name, rateLimit } of Derive.rateLimited(device)) {
            const target = render.name(name);
            const limits = [rateLimit.input, rateLimit.output].map((limit) => {
                const one = Derive.oneRate(limit);
                return one && Derive.limit(one);
            });
            const whole = limits.some(Boolean);
            const bursts = limits.some((limit) => limit?.burst !== undefined);
            const queue = rateLimit.per_prefix && RouterOsQueues.perPrefix(render, target, rateLimit.per_prefix);

            render.add("/queue simple", "add", {
                "bucket-size": bursts && limits.map((limit) => RouterOsQueues.bucketSize(limit)).join("/"),
                "max-limit":
                    whole && limits.map((limit) => (limit ? RouterOsQueues.rate(Derive.bitsPerSecond(limit.rate)) : "0")).join("/"),
                name: `${target}-rate-limit`,
                queue,
                target,
            });
        }
    }

    /** A PCQ queue type gives each prefix the same rate. */
    private static perPrefix(render: RouterOsRender, target: string, perPrefix: PerPrefix): string {
        const types = (["input", "output"] as const).map((direction) => {
            const rate = perPrefix[direction];
            if (!rate) return RouterOsQueues.SMALL_FIFO;

            const name = `${target}-rate-limit-${direction}`;
            const side = direction === "input" ? "src" : "dst";
            render.add("/queue type", "add", {
                kind: "pcq",
                name,
                "pcq-classifier": `${side}-address`,
                "pcq-rate": RouterOsQueues.rate(Derive.bitsPerSecond(rate)),
                [`pcq-${side}-address-mask`]: perPrefix.ipv4,
                [`pcq-${side}-address6-mask`]: perPrefix.ipv6,
            });
            return name;
        });
        return types.join("/");
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const fastPath = Object.values(device.firewall?.filter ?? {}).some((chain) => chain?.rules?.some((rule) => rule.fast_path));

        for (const { where, kind, name, rateLimit } of Derive.rateLimited(device)) {
            const switched = kind === "vlan_interface" ? undefined : (device.interfaces?.[kind]?.[name] as Switched | undefined);
            if (switched?.access_vlan || switched?.trunk_vlans || switched?.qinq_vlan)
                found.push(
                    `${where}.rate_limit on a switched port or LAG: Its queue does not see the traffic that the router routes. Limit the VLAN interface.`
                );
            if (fastPath) found.push(`${where}.rate_limit with a fast_path rule: The flows of that rule skip the queue. Remove fast_path.`);
            const software = kind === "vlan_interface" && device.interfaces?.vlan_interface?.[name]?.hardware_offload === false;
            if (device.system?.hardware_offload && !software)
                found.push(
                    `${where}.rate_limit with system.hardware_offload: The traffic that the switch chip routes skips the queue. Limit a VLAN interface with hardware_offload: false.`
                );

            for (const direction of ["input", "output"] as const) {
                const limit = rateLimit[direction];
                if (limit && Derive.isTwoRate(limit))
                    found.push(
                        `${where}.rate_limit.${direction} with two rates: RouterOS has no policer with two rates (RFC 2698). A queue shapes, and the limit of the firewall polices one rate. Write one rate.`
                    );
                const one = Derive.oneRate(limit);
                const { rate, burst } = one ? Derive.limit(one) : {};
                if (rate === undefined || burst === undefined) continue;

                const { BUCKET_STEPS, MAX_BUCKET } = RouterOsQueues;
                const steps = RouterOsQueues.bucketSteps(rate, burst);
                if (Number.isInteger(steps) && steps <= MAX_BUCKET * BUCKET_STEPS) continue;
                const step = Derive.bitsPerSecond(rate) / Derive.BITS_PER_BYTE / BUCKET_STEPS;
                found.push(
                    `${where}.rate_limit.${direction}.bc ${burst}: The burst of RouterOS is a share of the rate in thousandths, up to ${MAX_BUCKET} times the rate. At ${rate}, write a burst in steps of ${step} bytes, up to ${step * MAX_BUCKET * BUCKET_STEPS}.`
                );
            }
        }

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {}))
            (rules ?? []).forEach((rule, index) => {
                if (rule.rate && Derive.limit(rule.rate).burst !== undefined)
                    found.push(
                        `switching.acls.${name}[${index}].rate.bc: A switch rule accepts a rate, but no burst. Write only the rate.`
                    );
            });

        return found;
    }

    static rate(bits: number): string {
        const units = Object.entries(Derive.RATE_UNITS).reverse();
        const [unit, scale] = units.find(([, each]) => Number.isInteger(bits / each)) ?? ["", 1];
        return `${bits / scale}${unit}`;
    }

    private static bucketSteps(rate: Rate, burst: number): number {
        return (burst * Derive.BITS_PER_BYTE * RouterOsQueues.BUCKET_STEPS) / Derive.bitsPerSecond(rate);
    }

    private static bucketSize(limit: { rate: Rate; burst?: number } | undefined): string {
        if (limit?.burst === undefined) return RouterOsQueues.BUCKET_SIZE;
        return String(Math.round(RouterOsQueues.bucketSteps(limit.rate, limit.burst)) / RouterOsQueues.BUCKET_STEPS);
    }
}
