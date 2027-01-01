import type { HardwareReader, LearnedModel, ReadSession } from "../platform";
import { LearnedPorts } from "../learned-ports";
import type { FoundPort } from "../learned-ports";

export class FortiOsLearn {
    static readonly PORTS = "get system interface physical";
    static readonly SPEEDS = "diagnose npu np6 port-list";

    static readonly READER: HardwareReader = {
        command: "get system status",
        answer: /^Version: Forti/m,
        read: (session, status) => FortiOsLearn.read(session, status),
    };

    private static readonly SUPPORTED = "6.2";
    private static readonly VERSION = /^Version: (Forti\w+)-(\S+) v(\d+\.\d+)\.(\d+)/m;
    private static readonly VDOMS = /^Virtual domain configuration: (?!disable)/m;
    private static readonly VIRTUAL = /_vlink|^(?:modem|ssl\.|fortilink|l2t\.|naf\.)/;
    private static readonly PRODUCTS: Readonly<Record<string, string>> = { FortiGate: "FG", FortiWiFi: "FWF" };

    private static async read(session: ReadSession, status: string): Promise<LearnedModel> {
        const [, product = "", number, release, patch] = FortiOsLearn.VERSION.exec(status) ?? [];
        const prefix = FortiOsLearn.PRODUCTS[product];
        if (!prefix || !release) throw LearnedPorts.stop("The firewall did not show its model and its release.");

        const os = `Fortinet FortiOS ${release}.${patch}`;
        const model = `${prefix}-${number}`;
        if (release !== FortiOsLearn.SUPPORTED)
            return { os, model, unsupported: `Circuit configures only FortiOS ${FortiOsLearn.SUPPORTED}.` };

        const vdoms = FortiOsLearn.VDOMS.test(status);
        if (vdoms) await session.run("config global");
        const ports = await session.run(FortiOsLearn.PORTS);
        const speeds = await session.run(FortiOsLearn.SPEEDS);
        if (vdoms) await session.run("end");

        return { os, model, spec: LearnedPorts.classes(FortiOsLearn.found(ports, FortiOsLearn.speedsIn(speeds))) };
    }

    private static speedsIn(output: string): Map<string, number> {
        const speeds = new Map<string, number>();
        for (const line of output.split("\n")) {
            const cells = line
                .replace(/^np6_\d+/, "")
                .trim()
                .split(/\s+/);
            const [, port, , speed = ""] = cells;
            const megabits = LearnedPorts.megabitsOf(speed);
            if (port && megabits) speeds.set(port, megabits);
        }
        if (!speeds.size)
            throw LearnedPorts.stop("The firewall did not show the speeds of its ports. Circuit reads them only from NP6 chips.");
        return speeds;
    }

    /** The NP6 list does not contain the management ports, thus Circuit does not know their speed. */
    private static found(output: string, speeds: ReadonlyMap<string, number>): FoundPort[] {
        const names = [...output.matchAll(/^\s*==\s*\[([^\]]+)\]/gm)].map((match) => match[1]!);
        return names
            .filter((name) => name !== "onboard" && !FortiOsLearn.VIRTUAL.test(name))
            .map((name) => LearnedPorts.numbered(name, speeds.get(name) ?? 0));
    }
}
