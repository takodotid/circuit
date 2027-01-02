import type { HardwareReader, LearnedModel, ReadSession } from "../platform";
import { LearnedPorts } from "../learned-ports";
import type { FoundPort } from "../learned-ports";

export class JunosLearn {
    static readonly CHASSIS = "show chassis hardware | no-more";
    static readonly PORTS = "show interfaces terse | no-more";

    static readonly READER: HardwareReader = {
        command: "show version",
        answer: /^Junos: /m,
        read: (session, version) => JunosLearn.read(session, version),
    };

    private static readonly SUPPORTED_MAJOR = "21";
    private static readonly PORT_CARD = /^ +PIC (\d+) .*?(\S+)\s*$/gm;
    private static readonly PORT_GROUP = /^(\d+)x(\d+)GE?$/;
    private static readonly PORT = /^(ge|xe|et)-0\/(\d+)\/(\d+)(?::\d+)?$/;
    private static readonly MANAGEMENT = /^(?:em[01]|me0|fxp0)$/;
    private static readonly TEN_GIGABIT = 10;

    private static async read(session: ReadSession, version: string): Promise<LearnedModel> {
        const model = /^Model: (\S+)/m.exec(version)?.[1]?.toUpperCase();
        const release = /^Junos: (\S+)/m.exec(version)?.[1];
        if (!model || !release) throw LearnedPorts.stop("The switch did not show its model and its release.");
        const os = `Juniper Junos ${release}`;
        if (release.split(".")[0] !== JunosLearn.SUPPORTED_MAJOR)
            return { os, model, unsupported: `Circuit configures only Junos ${JunosLearn.SUPPORTED_MAJOR}.` };

        const cards = JunosLearn.cards(await session.run(JunosLearn.CHASSIS));
        const shown = (await session.run(JunosLearn.PORTS)).split("\n").map((line) => line.split(/\s+/)[0]!);
        for (const name of shown) JunosLearn.compare(name, cards);

        const management = shown.filter((name) => JunosLearn.MANAGEMENT.test(name));
        return {
            os,
            model,
            spec: LearnedPorts.classes([
                ...cards,
                ...management.map((name) => ({ ...LearnedPorts.numbered(name, LearnedPorts.GIGABIT), kind: "mgmt" })),
            ]),
        };
    }

    /** A port without a transceiver is not in the list of interfaces, thus the card tells the ports. */
    private static cards(chassis: string): FoundPort[] {
        if ((chassis.match(/^FPC \d+/gm) ?? []).length !== 1)
            throw LearnedPorts.stop("Circuit reads only a switch with one FPC, which is not in a Virtual Chassis.");

        return [...chassis.matchAll(JunosLearn.PORT_CARD)].flatMap(([, card, text = ""]) => {
            let next = 0;
            return text.split("-").flatMap((part) => {
                const [, count, gigabits] = JunosLearn.PORT_GROUP.exec(part) ?? [];
                if (!gigabits) throw LearnedPorts.stop(`Circuit cannot read the ports of PIC ${card} from the text ${text}.`);

                const first = next;
                next += Number(count);
                return Array.from({ length: Number(count) }, (_, index) =>
                    LearnedPorts.numbered(
                        `${JunosLearn.typeOf(Number(gigabits))}-0/${card}/${first + index}`,
                        Number(gigabits) * LearnedPorts.GIGABIT
                    )
                );
            });
        });
    }

    private static typeOf(gigabits: number): string {
        if (gigabits < JunosLearn.TEN_GIGABIT) return "ge";
        return gigabits === JunosLearn.TEN_GIGABIT ? "xe" : "et";
    }

    private static compare(name: string, cards: readonly FoundPort[]): void {
        const [, type, card, position] = JunosLearn.PORT.exec(name) ?? [];
        if (!type) return;

        const names = new Set(cards.map((port) => port.name));
        const possible = type === "et" ? ["et"] : ["xe", "ge", ...(name.includes(":") ? ["et"] : [])];
        if (!possible.some((each) => names.has(`${each}-0/${card}/${position}`)))
            throw LearnedPorts.stop(`The port ${name} of the switch does not agree with the ports of its PIC.`);
    }
}
