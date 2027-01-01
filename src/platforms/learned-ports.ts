import type { ProjectModel } from "../config/models";

/** If the device does not show the maximum speed of a port, `speed` is 0. */
export type FoundPort = { name: string; family: string; position: number; pattern: string; speed: number; last?: boolean };

export class LearnedPorts {
    static readonly GIGABIT = 1000;
    static readonly MANUAL = "Write the model manually, as https://circuit.tako.id/guide/project#a-new-model shows.";

    private static readonly NUMBERED = /^(.*?)(\d+)$/;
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

    static classes(found: readonly FoundPort[]): Pick<ProjectModel, "ports" | "spelling"> {
        if (!found.length) throw LearnedPorts.stop("The device showed no Ethernet ports.");

        const groups = Map.groupBy(found, (port) => `${port.speed} ${port.pattern}`);
        const names = new Set<string>();
        const classes = [...groups.values()]
            .toSorted(([a], [b]) => b!.speed - a!.speed || Number(a!.last ?? false) - Number(b!.last ?? false))
            .map((group) => {
                const ports = group.toSorted((a, b) => a.position - b.position);
                const first = ports[0]!;
                const speed = LearnedPorts.speedName(first.speed);
                const name = first.speed && !names.has(speed) ? speed : first.family;
                if (!name || names.has(name)) throw LearnedPorts.stop(`Circuit cannot give a name to the class of the port ${first.name}.`);
                names.add(name);

                const gap = ports.find((port, index) => port.position !== first.position + index);
                if (gap) throw LearnedPorts.stop(`The ${name} ports of the device are not in sequence at ${gap.name}.`);
                return { name, first, count: ports.length };
            });

        return {
            ports: Object.fromEntries(classes.map(({ name, count }) => [name, count])),
            spelling: Object.fromEntries(classes.map(({ name, first }) => [name, LearnedPorts.spelling(first)])),
        };
    }

    private static speedName(megabits: number): string {
        return megabits >= LearnedPorts.GIGABIT ? `${megabits / LearnedPorts.GIGABIT}g` : `${megabits}m`;
    }

    private static spelling({ pattern, position }: FoundPort): string {
        const offset = position - 1;
        if (!offset) return pattern;
        return pattern.replace("{n}", offset > 0 ? `{n+${offset}}` : `{n${offset}}`);
    }
}
