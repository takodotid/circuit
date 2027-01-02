import type { HardwareReader, LearnedModel, ReadSession } from "../platform";
import { LearnedPorts } from "../learned-ports";
import type { FoundPort } from "../learned-ports";

type ShownPort = FoundPort & { showsMaximum: boolean; copper?: boolean };

export class EosLearn {
    static readonly NO_PAGES = "terminal length 0";
    static readonly INVENTORY = "show inventory";
    static readonly PORTS = "show interfaces status";

    static readonly READER: HardwareReader = {
        command: "show version",
        answer: /^Software image version: /m,
        read: (session, version) => EosLearn.read(session, version),
    };

    private static readonly SUPPORTED = "4.29";
    private static readonly PORT = /^(Et|Ma)(\d+)(?:\/(\d+))?$/;
    private static readonly COPPER = /^\d+G?BASE-T\b/;
    private static readonly NO_TRANSCEIVER = "Not Present";

    private static async read(session: ReadSession, version: string): Promise<LearnedModel> {
        const release = /^Software image version: (\S+)/m.exec(version)?.[1];
        await session.run(EosLearn.NO_PAGES);
        const model = /^ +Model +Description *\n[ -]+\n +(\S+)/m.exec(await session.run(EosLearn.INVENTORY))?.[1];
        if (!model || !release) throw LearnedPorts.stop("The switch did not show its model and its release.");

        const os = `Arista EOS ${release}`;
        if (!release.startsWith(`${EosLearn.SUPPORTED}.`))
            return { os, model, unsupported: `Circuit configures only EOS ${EosLearn.SUPPORTED}.` };

        return { os, model, spec: LearnedPorts.classes(EosLearn.ports(await session.run(EosLearn.PORTS))) };
    }

    private static ports(output: string): FoundPort[] {
        const lines = output.split("\n");
        const header = lines.find((line) => /^Port .* Speed +Type/.test(line)) ?? "";
        const [speed, type] = [header.indexOf("Speed"), header.indexOf("Type")];

        const shown = lines.flatMap((line): ShownPort[] => {
            const [, kind, position, lane] = EosLearn.PORT.exec(line.split(" ")[0]!) ?? [];
            if (!kind || (lane !== undefined && lane !== "1")) return [];

            const details = line.slice(type).trim();
            if (kind === "Ma")
                return [
                    { ...LearnedPorts.numbered(`Management${position}`, EosLearn.copperSpeed(details)), kind: "mgmt", showsMaximum: true },
                ];

            const megabits = LearnedPorts.megabitsOf(line.slice(speed, type).trim().replace(/^a-/, "")) ?? 0;
            const copper = EosLearn.copperSpeed(details);
            if (copper) return [{ ...LearnedPorts.numbered(`Ethernet${position}`, copper), kind: "rj45", showsMaximum: true }];

            const port = LearnedPorts.numbered(`Ethernet${position}`, megabits, lane === undefined ? "" : `/${lane}`);
            return [{ ...port, showsMaximum: details.startsWith(EosLearn.NO_TRANSCEIVER), copper: EosLearn.COPPER.test(details) }];
        });

        return [...Map.groupBy(shown, (port) => port.pattern).values()].flatMap((group) => EosLearn.withMaximum(group));
    }

    private static copperSpeed(type: string): number {
        const fastest = /^(?:\d+\/)*(\d+)$/.exec(type.split(" ")[0]!)?.[1];
        return Number(fastest ?? 0);
    }

    /** A port with a transceiver shows its speed, thus the empty ports near it tell the maximum speed. */
    private static withMaximum(group: readonly ShownPort[]): FoundPort[] {
        const ports = group.toSorted((a, b) => a.position - b.position);
        const exact = ports.filter((port) => port.showsMaximum);
        const speeds = new Set(exact.map((port) => port.speed));

        return ports.map((port) => {
            const before = exact.findLast((each) => each.position <= port.position)?.speed;
            const after = exact.find((each) => each.position >= port.position)?.speed;
            const speed = port.copper ? undefined : speeds.size === 1 ? [...speeds][0]! : before === after ? before : undefined;
            if (!speed || port.speed > speed)
                throw LearnedPorts.stop(
                    `The switch did not show the maximum speed of ${port.name}, because the port can have a transceiver.`
                );
            return { ...port, speed };
        });
    }
}
