import { Derive } from "../../core/derive";
import { spell } from "../../config/models";
import type { Device, Lag, Port } from "../../model";

export class EosNames {
    static readonly INDENT = "   ";

    static readonly MANAGEMENT_CLASS = "1g";

    private static readonly FIRST_TUNNEL = 1;

    static port(device: Device, port: string): string {
        return spell(device.platform, device.model, port);
    }

    static loopback(device: Device, name: string): string {
        return `Loopback${Object.keys(device.interfaces?.loopback ?? {}).indexOf(name)}`;
    }

    static lag(device: Device, name: string): string {
        return `Port-Channel${Derive.lagIds(device).get(name)}`;
    }

    static vlanInterface(device: Device, vlan: string): string {
        return `Vlan${device.switching!.vlans![vlan]!.id}`;
    }

    static gre(device: Device, name: string): string {
        return `Tunnel${Object.keys(device.interfaces?.gre ?? {}).indexOf(name) + EosNames.FIRST_TUNNEL}`;
    }

    static of(device: Device, name: string): string {
        const interfaces = device.interfaces;
        if (interfaces?.lag?.[name]) return EosNames.lag(device, name);
        if (interfaces?.loopback?.[name]) return EosNames.loopback(device, name);
        if (interfaces?.gre?.[name]) return EosNames.gre(device, name);
        const vlanInterface = interfaces?.vlan_interface?.[name];
        return vlanInterface ? EosNames.vlanInterface(device, vlanInterface.vlan) : EosNames.port(device, name);
    }

    static runs(numbers: readonly number[]): string[] {
        const sorted = [...new Set(numbers)].sort((a, b) => a - b);
        const runs: string[] = [];
        for (let first = 0; first < sorted.length;) {
            let last = first;
            while (last + 1 < sorted.length && sorted[last + 1] === sorted[last]! + 1) last++;
            runs.push(first === last ? `${sorted[first]}` : `${sorted[first]}-${sorted[last]}`);
            first = last + 1;
        }
        return runs;
    }

    static isManagement(port: string): boolean {
        return port.startsWith(`${EosNames.MANAGEMENT_CLASS}-`);
    }

    static runsWithoutStp(device: Device): boolean {
        return !device.switching?.stp && Derive.switchedHolders(device).some(({ settings }) => EosNames.isSwitched(settings));
    }

    static isSwitched(settings: Port | Lag): boolean {
        return settings.access_vlan !== undefined || settings.trunk_vlans !== undefined || settings.qinq_vlan !== undefined;
    }
}
