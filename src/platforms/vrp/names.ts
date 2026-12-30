import type { Device } from "../../model";

export class VrpNames {
    static loopback(device: Device, name: string): string | undefined {
        const index = Object.keys(device.interfaces?.loopback ?? {}).indexOf(name);
        return index === -1 ? undefined : `LoopBack${index}`;
    }

    static tunnel(device: Device, name: string): string | undefined {
        const index = Object.keys(device.interfaces?.gre ?? {}).indexOf(name);
        return index === -1 ? undefined : `Tunnel${index}`;
    }
}
