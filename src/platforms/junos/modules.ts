import { Derive } from "../../core/derive";
import type { Device } from "../../model";
import type { ReadSession } from "../platform";
import { JunosNames } from "./names";

export class JunosModules {
    static readonly CAGES = "show chassis pic fpc-slot 0 pic-slot 0 | display xml | no-more";

    private static readonly ANSWERED = "<pic-detail>";
    private static readonly IN_CAGE = /<port-number>(\d+)<\/port-number>\s*<cable-type>([^<]*)<\/cable-type>/g;

    private static readonly TEN_GIG_CAGE = /^(?:xe|ge)-0\/0\/(\d+)$/;

    private static readonly ONE_GIG = /^GIGE 1000/;
    private static readonly TEN_GIG = /^10GBASE (?!T\b)/;

    static async warnings(device: Device, session: ReadSession): Promise<string[]> {
        return JunosModules.misfits(device, await session.run(JunosModules.CAGES));
    }

    static misfits(device: Device, xml: string): string[] {
        if (!xml.includes(JunosModules.ANSWERED)) throw new Error("The switch did not list its modules.");

        const names = new JunosNames(device);
        const modules = new Map([...xml.matchAll(JunosModules.IN_CAGE)].map(([, number, module]) => [number!, module!.trim()]));

        return Derive.ports(device).flatMap(([port, { speed }]) => {
            const number = JunosModules.TEN_GIG_CAGE.exec(names.port(port))?.[1];
            const module = number && modules.get(number);
            if (!module) return [];

            if (speed === "1g" && JunosModules.TEN_GIG.test(module))
                return [
                    `port ${port}: The speed is 1g, but the module is a 10G module, ${module}. The port stays down with this combination. Remove speed, or change the module.`,
                ];
            if (!speed && JunosModules.ONE_GIG.test(module))
                return [
                    `port ${port}: The module is a 1G module, ${module}, but the port has no speed. The port stays down with this combination. Write speed: "1g", or change the module.`,
                ];
            return [];
        });
    }
}
