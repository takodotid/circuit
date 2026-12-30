import { Derive } from "../../core/derive";
import type { Device } from "../../model";
import type { ReadSession } from "../platform";
import { JunosNames } from "./names";

/** Where a 10G port's `speed` doesn't fit the module in its cage. A 1G module comes up as `ge-` and a 10G one as `xe-`, and Circuit turns off the name `speed` doesn't pick. */
export class JunosModules {
    /** As XML, since a module's name in the table has spaces. */
    static readonly CAGES = "show chassis pic fpc-slot 0 pic-slot 0 | display xml | no-more";

    private static readonly ANSWERED = "<pic-detail>";
    private static readonly IN_CAGE = /<port-number>(\d+)<\/port-number>\s*<cable-type>([^<]*)<\/cable-type>/g;

    /** A 10G cage in either name, with the number `show chassis pic` gives it. */
    private static readonly TEN_GIG_CAGE = /^(?:xe|ge)-0\/0\/(\d+)$/;

    private static readonly ONE_GIG = /^GIGE 1000/;
    /** Not `10GBASE T`: Juniper's copper 10G module, JNP-SFPP-10GE-T, also runs at 1G and comes up as `ge-`. */
    private static readonly TEN_GIG = /^10GBASE (?!T\b)/;

    static async warnings(device: Device, session: ReadSession): Promise<string[]> {
        return JunosModules.misfits(device, await session.run(JunosModules.CAGES));
    }

    /** An empty cage, and a module whose speed its name doesn't settle, give no warning. */
    static misfits(device: Device, xml: string): string[] {
        if (!xml.includes(JunosModules.ANSWERED)) throw new Error("the switch did not list its modules");

        const names = new JunosNames(device);
        const modules = new Map([...xml.matchAll(JunosModules.IN_CAGE)].map(([, number, module]) => [number!, module!.trim()]));

        return Derive.ports(device).flatMap(([port, { speed }]) => {
            const number = JunosModules.TEN_GIG_CAGE.exec(names.port(port))?.[1];
            const module = number && modules.get(number);
            if (!module) return [];

            if (speed === "1g" && JunosModules.TEN_GIG.test(module))
                return [
                    `port ${port}: speed is 1g, but its module is a 10G one, ${module}. The port is down with both: remove speed, or change the module`,
                ];
            if (!speed && JunosModules.ONE_GIG.test(module))
                return [
                    `port ${port}: its module is a 1G one, ${module}, but it has no speed. The port is down with both: write speed: "1g", or change the module`,
                ];
            return [];
        });
    }
}
