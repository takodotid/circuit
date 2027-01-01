import { Eos } from "./eos";
import { FortiOs } from "./fortios";
import { Junos } from "./junos";
import type { Platform } from "./platform";
import { ProjectAdapters } from "./project-adapters";
import { RaisecomRos } from "./raisecom-ros";
import { RouterOs } from "./routeros";
import { Vrp } from "./vrp";

export class Platforms {
    private static readonly BY_NAME: ReadonlyMap<string, Platform> = new Map(
        [new RouterOs(), new Vrp(), new RaisecomRos(), new Junos(), new FortiOs(), new Eos()].map((platform) => [platform.name, platform])
    );

    static find(name: string): Platform | undefined {
        return Platforms.BY_NAME.get(name) ?? ProjectAdapters.find(name);
    }

    static get(name: string): Platform {
        const platform = Platforms.find(name);
        if (!platform) throw new Error(`Circuit has no adapter for platform ${name}.`);

        return platform;
    }

    static all(): Platform[] {
        return [...Platforms.BY_NAME.values()];
    }

    static names(): string[] {
        return [...Platforms.BY_NAME.keys()];
    }
}
