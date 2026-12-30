import { isPort, MODELS, portsOf, spell } from "../config/models";
import type { ModelLimits, ModelSpec } from "../config/models";
import type { Device } from "../model";
import { Derive } from "./derive";

export class Catalog {
    static ports(platform: string, model: string): string[] {
        if (!Catalog.spec(platform, model)) throw new Error(`${platform} has no model ${model}.`);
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
        return Catalog.spec(platform, model)?.limits ?? {};
    }

    static serialConsole(platform: string, model: string): boolean {
        return Catalog.spec(platform, model)?.serial_console !== false;
    }

    static virtual(platform: string, model: string): boolean {
        return Catalog.spec(platform, model)?.virtual === true;
    }

    static spell(platform: string, model: string, port: string): string {
        const kind = /^(.+)-\d+$/.exec(port)?.[1];
        if (!kind || !Catalog.spec(platform, model)?.spelling[kind]) throw new Error(`${model} has no port ${port}.`);
        return spell(platform, model, port);
    }

    private static spec(platform: string, model: string): ModelSpec | undefined {
        return (MODELS as Record<string, Record<string, ModelSpec>>)[platform]?.[model];
    }
}
