import type { HardwareReader, LearnedModel, ReadSession } from "../platform";
import { LearnedPorts } from "../learned-ports";
import type { FoundPort } from "../learned-ports";

export class RaisecomRosLearn {
    static readonly NO_PAGES = "terminal page-break disable";
    static readonly PORTS = "show interface brief";

    static readonly READER: HardwareReader = {
        command: "show version",
        answer: /^ROS Version: /m,
        read: (session, version) => RaisecomRosLearn.read(session, version),
    };

    /** The names of the port types, in the list of ports and in the config. */
    private static readonly TYPES: Readonly<Record<string, { name: string; gigabits: number }>> = {
        "100GE": { name: "hundredgige", gigabits: 100 },
        "25GE": { name: "twenty-fivegige", gigabits: 25 },
        TGE: { name: "tengigabitethernet", gigabits: 10 },
    };

    private static readonly PORT = /^(\w*GE)(\d+\/\d+\/\d+)$/;

    private static async read(session: ReadSession, version: string): Promise<LearnedModel> {
        const model = /^Product Name: *(\S+)/m.exec(version)?.[1];
        const release = /^ROS Version: *([\d.]+)/m.exec(version)?.[1];
        if (!model || !release) throw LearnedPorts.stop("The switch did not show its model and its release.");

        await session.run(RaisecomRosLearn.NO_PAGES);
        const lines = (await session.run(RaisecomRosLearn.PORTS)).split("\n");
        const ports = lines.flatMap((line) => RaisecomRosLearn.port(line.trim().split(/\s+/)[0]!));
        return { os: `Raisecom ROS ${release}`, model, spec: LearnedPorts.classes(ports) };
    }

    private static port(shown: string): FoundPort[] {
        const [, type = "", position] = RaisecomRosLearn.PORT.exec(shown) ?? [];
        if (!type) return [];

        const known = RaisecomRosLearn.TYPES[type];
        if (!known) throw LearnedPorts.stop(`Circuit does not know the name of the port ${shown} in the config.`);
        return [LearnedPorts.numbered(`${known.name} ${position}`, known.gigabits * LearnedPorts.GIGABIT)];
    }
}
