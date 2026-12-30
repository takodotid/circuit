import { Derive } from "../../core/derive";
import type { Device, Finding, Lag, Port, QosTrust } from "../../model";
import type { JunosNames } from "./names";
import { JunosStatements } from "./statements";

type Arrival = { physical: string; routed: boolean; untagged: boolean; trust: readonly QosTrust[] };

export class JunosQos {
    static readonly QUEUES = 8;

    private static readonly DSCPS = 64;

    private static readonly PCPS = 8;

    private static readonly DSCP_BITS = 6;
    private static readonly PCP_BITS = 3;

    static readonly CLASSIFIER = "circuit";

    static readonly UNTRUSTED_CLASSIFIER = "circuit-untrusted";

    static readonly LOSS_PRIORITY = "low";

    static queues(device: Device): Map<string, number> {
        return new Map(Object.keys(device.qos?.classes ?? {}).map((name, queue) => [name, queue]));
    }

    static byPcp(device: Device): boolean {
        const fallback = device.qos?.default_class;
        return Object.entries(device.qos?.classes ?? {}).some(([name, settings]) => name !== fallback && settings?.pcp?.length);
    }

    static classOfWritten(device: Device, value: number): string | undefined {
        const listing = Object.entries(device.qos?.classes ?? {}).find(([, settings]) =>
            (settings?.dscp ?? []).some((dscp) => Derive.DSCP[dscp] === value)
        );
        if (listing) return listing[0];
        return JunosQos.byPcp(device) ? undefined : device.qos?.default_class;
    }

    static render(out: JunosStatements, device: Device, names: JunosNames): void {
        const fallback = device.qos?.default_class;
        if (!fallback) return;

        for (const [name, queue] of JunosQos.queues(device)) out.set(`class-of-service forwarding-classes class ${name} queue-num`, queue);

        const byPcp = JunosQos.byPcp(device);
        const untaggedClass = JunosQos.owner(device, "pcp", 0);
        for (let value = 0; value < JunosQos.DSCPS; value++) {
            const name = byPcp ? untaggedClass : JunosQos.owner(device, "dscp", value);
            JunosQos.code(out, "dscp", name, value.toString(2).padStart(JunosQos.DSCP_BITS, "0"));
        }
        for (let value = 0; value < JunosQos.PCPS; value++) {
            const name = byPcp ? JunosQos.owner(device, "pcp", value) : fallback;
            JunosQos.code(out, "ieee-802.1", name, value.toString(2).padStart(JunosQos.PCP_BITS, "0"));
        }

        const arrivals = JunosQos.arrivals(device, names);
        let untrusting = false;
        for (const { physical, routed, untagged, trust } of arrivals) {
            const at = routed ? `class-of-service interfaces ${physical}` : `class-of-service interfaces ${physical} unit 0`;
            if (!trust.includes(byPcp ? "pcp" : "dscp")) {
                out.set(at, "classifiers dscp", JunosQos.UNTRUSTED_CLASSIFIER);
                out.set(at, "classifiers ieee-802.1", JunosQos.UNTRUSTED_CLASSIFIER);
                untrusting = true;
                continue;
            }
            if (!byPcp || untagged) out.set(at, "classifiers dscp", JunosQos.CLASSIFIER);
            out.set(at, "classifiers ieee-802.1", JunosQos.CLASSIFIER);
        }

        if (untrusting) {
            for (let value = 0; value < JunosQos.DSCPS; value++)
                JunosQos.code(out, "dscp", fallback, value.toString(2).padStart(JunosQos.DSCP_BITS, "0"), JunosQos.UNTRUSTED_CLASSIFIER);
            for (let value = 0; value < JunosQos.PCPS; value++)
                JunosQos.code(
                    out,
                    "ieee-802.1",
                    fallback,
                    value.toString(2).padStart(JunosQos.PCP_BITS, "0"),
                    JunosQos.UNTRUSTED_CLASSIFIER
                );
        }

        JunosQos.schedulers(out, device, names);
    }

    private static schedulers(out: JunosStatements, device: Device, names: JunosNames): void {
        const used = new Set(Derive.scheduled(device).map(({ scheduler }) => scheduler));

        for (const [name, scheduler] of Object.entries(device.qos?.schedulers ?? {})) {
            if (!scheduler || !used.has(name)) continue;

            for (const queue of scheduler.queues) {
                const each = `class-of-service schedulers ${name}-${queue.class}`;
                if (queue.priority === "strict") {
                    out.set(each, "priority strict-high");
                    if (queue.max) out.set(each, "shaping-rate", JunosStatements.amount(Derive.bitsPerSecond(queue.max)));
                } else out.set(each, "transmit-rate percent", queue.share);
                out.set(`class-of-service scheduler-maps ${name} forwarding-class ${queue.class} scheduler ${name}-${queue.class}`);
            }
        }

        for (const { kind, name, scheduler } of Derive.scheduled(device))
            if (kind !== "vlan_interface") out.set(`class-of-service interfaces ${names.physical(name)} scheduler-map`, scheduler);
    }

    private static code(
        out: JunosStatements,
        type: "dscp" | "ieee-802.1",
        name: string,
        bits: string,
        classifier = JunosQos.CLASSIFIER
    ): void {
        out.set(
            `class-of-service classifiers ${type} ${classifier} forwarding-class ${name} loss-priority ${JunosQos.LOSS_PRIORITY} code-points`,
            bits
        );
    }

    private static owner(device: Device, field: "dscp" | "pcp", value: number): string {
        const fallback = device.qos!.default_class!;
        const listing = Object.entries(device.qos?.classes ?? {}).find(
            ([name, settings]) =>
                name !== fallback &&
                (field === "dscp"
                    ? (settings?.dscp ?? []).some((dscp) => Derive.DSCP[dscp] === value)
                    : (settings?.pcp ?? []).some((pcp) => pcp === value))
        );
        return listing?.[0] ?? fallback;
    }

    static arrivals(device: Device, names: JunosNames): Arrival[] {
        const holders: [string, Port | Lag][] = [
            ...Derive.ports(device).filter(([name, port]) => !port.in_lag && !names.port(name).startsWith("em")),
            ...Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, lag]): [string, Lag][] => (lag ? [[name, lag]] : [])),
        ];

        return holders.flatMap(([name, settings]) => {
            const switched = !!(settings.access_vlan || settings.trunk_vlans || settings.qinq_vlan);
            if (!switched && !settings.addresses?.length) return [];
            const untagged = !switched || !!settings.access_vlan;
            return [{ physical: names.physical(name), routed: !switched, untagged, trust: settings.qos_trust ?? [] }];
        });
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const qos = device.qos;
        const fallback = qos?.default_class;

        const count = Object.keys(qos?.classes ?? {}).length;
        if (count > JunosQos.QUEUES)
            found.push(
                `qos.classes: The config has ${count} classes. A QFX5100 has ${JunosQos.QUEUES} unicast queues, one for each class. Write a maximum of ${JunosQos.QUEUES}.`
            );

        const others = Object.entries(qos?.classes ?? {}).filter(([name]) => name !== fallback);
        if (others.some(([, settings]) => settings?.dscp?.length) && others.some(([, settings]) => settings?.pcp?.length))
            found.push(
                "qos.classes: The classes use DSCP and PCP. On a port with a DSCP classifier, a QFX5100 sorts an IP packet only by its DSCP, and does not use the PCP. Use only one of them."
            );
        if (fallback && Derive.switchedHolders(device).some(({ settings }) => settings.qinq_vlan))
            found.push(
                "qos.classes together with a QinQ VLAN: The frames of a QinQ VLAN come in on units that the switch does not classify. It classifies only unit 0. Remove one of them."
            );

        for (const [name, scheduler] of Object.entries(qos?.schedulers ?? {})) {
            if (!scheduler) continue;
            const where = `qos.schedulers.${name}`;
            if (scheduler.rate !== undefined)
                found.push(
                    `${where}.rate: On a QFX5100, Junos ignores the shaping-rate of a port. Remove rate, and the queues share the speed of the port.`
                );
            if (scheduler.queues.filter((queue) => queue.priority === "strict").length > 1)
                found.push(
                    `${where}.queues: The scheduler has more than one strict queue. Juniper does not tell if they are equal on a QFX5100. On a QFX5200, the higher queue goes first. Write one strict queue.`
                );
            scheduler.queues.forEach((queue, index) => {
                if (queue.depth_packets !== undefined)
                    found.push(
                        `${where}.queues[${index}].depth_packets: A QFX5100 cannot set this. It gives a queue a part of the port buffer in percent, not a number of packets. Remove it.`
                    );
                if (queue.red)
                    found.push(
                        `${where}.queues[${index}].red: A QFX5100 cannot set this. Its RED uses percent of the queue buffer, not a number of packets. Remove it.`
                    );
            });
        }

        for (const { where, kind } of Derive.trusting(device))
            if (kind === "vlan_interface")
                found.push(
                    `${where}.qos_trust on a VLAN interface: A QFX5100 classifies a packet on its input port, and an IRB interface accepts no classifier. Write it on the ports of the VLAN.`
                );

        for (const { where, kind, scheduler } of Derive.scheduled(device)) {
            if (kind === "vlan_interface")
                found.push(
                    `${where}.scheduler on a VLAN interface: A QFX5100 has queues on a port or LAG. Write it on the ports of the VLAN.`
                );
            const strict = qos?.schedulers?.[scheduler]?.queues.some((queue) => queue.priority === "strict" && queue.max);
            if (kind === "lag" && strict)
                found.push(
                    `${where}.scheduler: The scheduler has a strict queue with max. On a LAG, Junos shapes each member to the rate. Remove max, or use a different scheduler.`
                );
        }

        return found;
    }

    static findings(device: Device): Finding[] {
        if (!Derive.scheduled(device).some(({ kind }) => kind !== "vlan_interface")) return [];
        return [
            {
                level: "warning",
                device: device.name,
                message:
                    "qos.schedulers: A QFX5100 sends broadcast, multicast, and flooded frames from a different queue, mcast. No class of a scheduler has this queue.",
            },
        ];
    }

    static experimental(device: Device): string[] {
        const qos = device.qos;
        const fields = (["classes", "default_class", "schedulers"] as const).filter((field) => qos?.[field] !== undefined);
        return [
            ...fields.map((field) => `qos.${field}`),
            ...Derive.scheduled(device).map(({ where }) => `${where}.scheduler`),
            ...Derive.trusting(device).map(({ where }) => `${where}.qos_trust`),
        ];
    }
}
