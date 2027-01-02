import { isDeepStrictEqual } from "node:util";
import type { ForPorts, PortSpeed, ProjectModel } from "../config/models";

/** If the device does not show the maximum speed of a port, `speed` is 0. */
export type FoundPort = { name: string; family: string; position: number; pattern: string; speed: number } & Partial<{
    kind: string;
    speeds: readonly PortSpeed[];
    numbered_as_front: true;
}>;

type Numbered = { port: FoundPort; number: number; pattern: string };

export class LearnedPorts {
    static readonly GIGABIT = 1000;
    static readonly MANUAL = "Write the model manually, as https://circuit.tako.id/guide/project#a-new-model shows.";

    private static readonly NUMBERED = /^(.*?)(\d+)$/;
    private static readonly KINDS: readonly string[] = ["osfp", "qsfpdd", "qsfp", "sfp", "rj45", "mgmt"];
    private static readonly SFP_PLUS = 10_000;
    private static readonly QSFP = 40_000;
    private static readonly SFP56 = 50_000;
    private static readonly MANY_CAGES = 400_000;
    private static readonly SPEED = /^([\d.]+)([MG])/;

    static stop(problem: string): Error {
        return new Error(`${problem} ${LearnedPorts.MANUAL}`);
    }

    static megabitsOf(text: string): number | undefined {
        const match = LearnedPorts.SPEED.exec(text);
        return match ? Number(match[1]) * (match[2] === "G" ? LearnedPorts.GIGABIT : 1) : undefined;
    }

    static numbered(name: string, speed: number, end = ""): FoundPort {
        const [, start = name, position] = LearnedPorts.NUMBERED.exec(name) ?? [];
        return {
            name: `${name}${end}`,
            family: start.replace(/[^a-z].*$/i, "").toLowerCase(),
            position: Number(position ?? 1),
            pattern: `${start}${position === undefined ? "" : "{n}"}${end}`,
            speed,
        };
    }

    static classes(found: readonly FoundPort[]): Pick<ProjectModel, "ports" | "spelling" | "speeds"> {
        if (!found.length) throw LearnedPorts.stop("The device showed no Ethernet ports.");

        const groups = [...Map.groupBy(found, (port) => `${LearnedPorts.kindOf(port)} ${port.pattern}`).values()]
            .map((ports) => ports.toSorted((a, b) => a.position - b.position))
            .toSorted(
                ([a], [b]) =>
                    LearnedPorts.KINDS.indexOf(LearnedPorts.kindOf(a!)) - LearnedPorts.KINDS.indexOf(LearnedPorts.kindOf(b!)) ||
                    a!.speed - b!.speed
            );
        const classes = new Map<string, Numbered[]>();
        for (const ports of groups) {
            const first = ports[0]!;
            const last = classes.get(LearnedPorts.kindOf(first))?.at(-1);
            const shift = last ? last.number + 1 - first.position : 0;
            const continues = !last || (!first.numbered_as_front && shift >= 0 && last.port.speed !== first.speed);
            const name = continues ? LearnedPorts.kindOf(first) : first.family;
            if (!name || (!continues && classes.has(name)))
                throw LearnedPorts.stop(`Circuit cannot give a name to the type of the port ${first.name}.`);

            const gap = ports.find((port, index) => port.position !== first.position + index);
            if (gap) throw LearnedPorts.stop(`The ${name} ports of the device are not in sequence at ${gap.name}.`);

            const added = ports.map((port) => {
                const pattern = continues && shift ? port.pattern.replace("{n}", `{n-${shift}}`) : port.pattern;
                return { port, number: port.position + (continues ? shift : 0), pattern };
            });
            classes.set(name, [...(classes.get(name) ?? []), ...added]);
        }

        const known = [...classes].filter(([, ports]) => ports.every(({ port }) => port.speed));
        const namesOf = ({ port }: Numbered) => port.speeds ?? [LearnedPorts.speedName(port.speed)];
        return {
            ports: Object.fromEntries(
                [...classes].map(([name, ports]) => {
                    const [from, to] = [ports[0]!.number, ports.at(-1)!.number];
                    return [name, from === 1 ? to : { from, to }];
                })
            ),
            spelling: Object.fromEntries(
                [...classes].map(([name, ports]) => [name, LearnedPorts.byNumber(ports, ({ pattern }) => pattern)])
            ),
            speeds: Object.fromEntries(known.map(([name, ports]) => [name, LearnedPorts.byNumber(ports, namesOf)])),
        };
    }

    private static byNumber<T>(ports: readonly Numbered[], valueOf: (port: Numbered) => T): ForPorts<T> {
        const ranges: { from: number; to: number; value: T }[] = [];
        for (const port of ports) {
            const [last, value] = [ranges.at(-1), valueOf(port)];
            if (last && isDeepStrictEqual(last.value, value)) last.to = port.number;
            else ranges.push({ from: port.number, to: port.number, value });
        }
        if (ranges.length === 1) return ranges[0]!.value;
        return Object.fromEntries(ranges.map(({ from, to, value }) => [from === to ? `${from}` : `${from}-${to}`, value]));
    }

    /** If the device shows only the speed, the speed gives the type, but from 400G there are two types. */
    private static kindOf({ kind, speed, family }: FoundPort): string {
        if (kind) return kind;
        if (!speed) return family;
        if (speed >= LearnedPorts.MANY_CAGES) return LearnedPorts.speedName(speed);
        if (speed >= LearnedPorts.QSFP && speed !== LearnedPorts.SFP56) return "qsfp";
        return speed >= LearnedPorts.SFP_PLUS ? "sfp" : "rj45";
    }

    static speedName(megabits: number): PortSpeed {
        return (megabits >= LearnedPorts.GIGABIT ? `${megabits / LearnedPorts.GIGABIT}g` : `${megabits}m`) as PortSpeed;
    }
}
