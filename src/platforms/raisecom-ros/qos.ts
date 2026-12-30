import { Derive } from "../../core/derive";
import type { Device, Port } from "../../model";
import type { Group } from "../line-diff";

export class RaisecomRosQos {
    static readonly DSCP_MAP = 1;
    static readonly UNTRUSTED_MAP = 2;

    private static readonly QUEUES = 8;

    private static readonly DSCPS = 64;

    private static readonly DSCPS_PER_QUEUE = 8;

    private static readonly MAP = /^mls qos mapping dscp-to-local-priority \d+$/;
    private static readonly MAP_LINE = /^dscp (\d+) to local-priority \d+$/;

    static queues(device: Device): Map<string, number> {
        const fallback = device.qos?.default_class;
        const others = Object.keys(device.qos?.classes ?? {}).filter((name) => name !== fallback);
        return new Map(fallback ? [[fallback, 0], ...others.map((name, at) => [name, at + 1] as [string, number])] : []);
    }

    static lines(device: Device): string[] {
        if (!device.qos?.default_class) return [];

        const queues = RaisecomRosQos.queues(device);
        const byDscp = new Map<number, number>();
        for (const [name, settings] of Object.entries(device.qos.classes ?? {})) {
            if (name === device.qos.default_class) continue;
            for (const dscp of settings?.dscp ?? []) byDscp.set(Derive.DSCP[dscp], queues.get(name)!);
        }

        const untrusted = Derive.ports(device).some(([, port]) => !port.in_lag && !RaisecomRosQos.trusts(port));
        return [
            ...RaisecomRosQos.map(RaisecomRosQos.DSCP_MAP, (dscp) => byDscp.get(dscp) ?? 0),
            ...(untrusted ? RaisecomRosQos.map(RaisecomRosQos.UNTRUSTED_MAP, () => 0) : []),
        ];
    }

    private static map(number: number, queueOf: (dscp: number) => number): string[] {
        const lines = [`mls qos mapping dscp-to-local-priority ${number}`];
        for (let dscp = 0; dscp < RaisecomRosQos.DSCPS; dscp++) {
            const queue = queueOf(dscp);
            if (queue !== RaisecomRosQos.ownQueue(dscp)) lines.push(`   dscp ${dscp} to local-priority ${queue}`);
        }
        return [...lines, "!"];
    }

    private static trusts(port: Port): boolean {
        return (port.qos_trust ?? []).includes("dscp");
    }

    static portLines(device: Device, port: Port, routed = false): string[] {
        if (!device.qos?.default_class) return [];
        const map = RaisecomRosQos.trusts(port) ? RaisecomRosQos.DSCP_MAP : RaisecomRosQos.UNTRUSTED_MAP;
        return [...(routed ? [] : ["mls qos trust dscp"]), `mls qos dscp-to-local-priority ${map}`];
    }

    static undo(line: string): string | undefined {
        const dscp = RaisecomRosQos.MAP_LINE.exec(line)?.[1];
        return dscp === undefined ? undefined : `dscp ${dscp} to local-priority ${RaisecomRosQos.ownQueue(Number(dscp))}`;
    }

    static head(line: string): string | undefined {
        return /^dscp \d+ to local-priority/.exec(line)?.[0];
    }

    static binding(header: string): string | undefined {
        const number = /^mls qos mapping dscp-to-local-priority (\d+)$/.exec(header)?.[1];
        return number === undefined ? undefined : `mls qos dscp-to-local-priority ${number}`;
    }

    static around(binding: string, before: string[], after: string[]): { before: string[]; after: string[] } {
        const kept = before.filter((port) => after.includes(port));
        return {
            before: before.flatMap((port) => [port, "no mls qos dscp-to-local-priority", "exit"]),
            after: kept.flatMap((port) => [port, binding, "exit"]),
        };
    }

    static removed(top: Group | undefined): string[] {
        if (!top) return [];
        const maps = top.remove.filter((line) => RaisecomRosQos.MAP.test(line));
        top.remove = top.remove.filter((line) => !maps.includes(line));
        return maps;
    }

    private static ownQueue(dscp: number): number {
        return Math.floor(dscp / RaisecomRosQos.DSCPS_PER_QUEUE);
    }

    static unsupported(device: Device): string[] {
        const qos = device.qos;
        const found: string[] = [];
        const names = Object.keys(qos?.classes ?? {});
        if (names.length > RaisecomRosQos.QUEUES)
            found.push(
                `qos.classes, ${names.length} classes: A port has ${RaisecomRosQos.QUEUES} queues, one for each class. Remove the others.`
            );

        for (const [name, settings] of Object.entries(qos?.classes ?? {}))
            if (name !== qos?.default_class && settings?.pcp?.length)
                found.push(
                    `qos.classes.${name}.pcp: A port on this platform cannot use a PCP map. \`mls qos mapping cos-to-local-priority\` makes a map, but no command on a port accepts it. Remove pcp.`
                );
        if (names.length && Object.keys(device.interfaces?.lag ?? {}).length)
            found.push("qos.classes with a LAG: Circuit did not test the trust settings on a LAG. Remove the LAG or qos.classes.");

        const noScheduler =
            "ROS 6.5.2 has no queue scheduler. The flow-queue profile of a port shapes each queue independently, and the switch rejects `mls qos queue`. Remove the scheduler.";
        for (const name of Object.keys(qos?.schedulers ?? {})) found.push(`qos.schedulers.${name}: ${noScheduler}`);
        for (const { where } of Derive.scheduled(device)) found.push(`${where}.scheduler: ${noScheduler}`);

        if (qos?.marking)
            found.push(
                "qos.marking: Circuit does not build this on Raisecom ROS. The switch marks with a traffic policy on the input port, and this policy marks the packets that the port routes and also those that it switches in a VLAN. Remove qos.marking."
            );

        for (const { where, kind } of Derive.trusting(device))
            if (kind === "vlan_interface")
                found.push(
                    `${where}.qos_trust on a VLAN interface: The switch sorts a packet on its input port. Write qos_trust on the ports of the VLAN.`
                );

        for (const { where } of Derive.twoRates(device))
            found.push(
                `${where}, two rates: The switch polices them, but writes no DSCP on the packets above them. A policer sets only a local priority. Write one rate.`
            );

        return found;
    }

    static experimental(device: Device): string[] {
        const found = device.qos?.default_class ? ["qos.classes"] : [];
        for (const { where } of Derive.trusting(device)) found.push(`${where}.qos_trust`);
        return found;
    }
}
