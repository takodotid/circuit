import { isPort, portsOf, specOf, speedsOf, spell } from "../config/models";
import type { ModelLimits } from "../config/models";
import type { Device } from "../model";
import { Derive } from "./derive";

export class Catalog {
    static readonly UNKNOWN_SPEED = "Circuit does not know the speeds of this port. Write them in the speeds of the model.";

    private static readonly GIGABIT = 1000;

    static ports(platform: string, model: string): string[] {
        if (!specOf(platform, model)) throw new Error(`${platform} has no model ${model}.`);
        return portsOf(platform, model);
    }

    static devicePorts(device: Device): string[] {
        if (!Catalog.virtual(device.platform, device.model)) return Catalog.ports(device.platform, device.model);
        return Derive.ports(device).map(([name]) => name);
    }

    static isPort(platform: string, model: string, port: string): boolean {
        return isPort(platform, model, port);
    }

    static limits(platform: string, model: string): ModelLimits {
        return specOf(platform, model)?.limits ?? {};
    }

    static serialConsole(platform: string, model: string): boolean {
        return specOf(platform, model)?.serial_console !== false;
    }

    static virtual(platform: string, model: string): boolean {
        return specOf(platform, model)?.virtual === true;
    }

    /** The result is `undefined` if a model of the project does not have the speeds of its ports. */
    static highestSpeed(device: Device, port: string): string | undefined {
        const speeds = speedsOf(device.platform, device.model, port);
        return speeds.toSorted((a, b) => Catalog.megabits(a) - Catalog.megabits(b)).at(-1);
    }

    static megabits(speed: string): number {
        return Number.parseFloat(speed) * (speed.endsWith("g") ? Catalog.GIGABIT : 1);
    }

    static spell(platform: string, model: string, port: string): string {
        const kind = /^(.+)-\d+$/.exec(port)?.[1];
        if (!kind || !specOf(platform, model)?.spelling[kind]) throw new Error(`${model} has no port ${port}.`);
        return spell(platform, model, port);
    }

    static switchChip(platform: string, model: string): string | undefined {
        return specOf(platform, model)?.switch_chip;
    }
}
