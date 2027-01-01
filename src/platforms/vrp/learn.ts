import type { HardwareReader, LearnedModel, ReadSession } from "../platform";
import { LearnedPorts } from "../learned-ports";
import type { FoundPort } from "../learned-ports";

/** Reads the hardware of a switch that is not in the project, and makes no changes. */
export class VrpLearn {
    static readonly NO_PAGES = "screen-length 0 temporary";
    static readonly PORTS = "display interface brief";

    static readonly READER: HardwareReader = {
        command: "display version",
        answer: /^VRP \(R\) software/m,
        read: (session, version) => VrpLearn.read(session, version),
    };

    private static readonly MODEL = /^HUAWEI (\S+) uptime is/m;
    private static readonly RELEASE = /^VRP \(R\) software, Version \S+ \(\S+ (V\d+R\d+C\d+\w*)\)/m;
    private static readonly DATA_CENTER_MODEL = /^CE\d/;
    private static readonly PORT = /^(\d*)GE\d+\/\d+\/\d+$/;

    private static async read(session: ReadSession, version: string): Promise<LearnedModel> {
        const model = VrpLearn.MODEL.exec(version)?.[1];
        const release = VrpLearn.RELEASE.exec(version)?.[1];
        if (!model || !release) throw LearnedPorts.stop("The switch did not show its model and its release.");
        const os = `Huawei VRP ${release}`;
        if (!VrpLearn.DATA_CENTER_MODEL.test(model))
            return { os, model, unsupported: "Circuit configures only CloudEngine switches (CE)." };

        await session.run(VrpLearn.NO_PAGES);
        const ports = (await session.run(VrpLearn.PORTS)).split("\n").flatMap((line) => VrpLearn.port(line.trim().split(/\s+/)[0]!));
        return { os, model, spec: LearnedPorts.classes(ports) };
    }

    private static port(shown: string): FoundPort[] {
        const name = shown.replace(/\([^)]*\)$/, "");
        const match = VrpLearn.PORT.exec(name);
        if (match) return [LearnedPorts.numbered(name, Number(match[1] || 1) * LearnedPorts.GIGABIT)];
        if (/^\d*GE\d.*:\d+$/.test(name)) throw LearnedPorts.stop(`The port ${name} is a part of a different port.`);
        return [];
    }
}
