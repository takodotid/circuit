import { Derive } from "../../core/derive";
import { spell } from "../../config/models";
import type { Device, Lag, Port } from "../../model";

/** What EOS calls a port or an interface, and how deep a block's lines sit: shared by the render and the routing protocols it writes. */
export class EosNames {
    /** How deep a block's lines sit. */
    static readonly INDENT = "   ";

    /** The class of the out-of-band management port, which routes and switches nothing. */
    static readonly MANAGEMENT_CLASS = "1g";

    /** The number of the first GRE interface. */
    private static readonly FIRST_TUNNEL = 1;

    /** What EOS calls a port, from the model's spelling: `100g-3` is `Ethernet3/1`. */
    static port(device: Device, port: string): string {
        return spell(device.platform, device.model, port);
    }

    /** What EOS calls a loopback: `Loopback0` and on, numbered in the order the config lists them. */
    static loopback(device: Device, name: string): string {
        return `Loopback${Object.keys(device.interfaces?.loopback ?? {}).indexOf(name)}`;
    }

    /** What EOS calls a LAG: `Port-Channel` and its number. */
    static lag(device: Device, name: string): string {
        return `Port-Channel${Derive.lagIds(device).get(name)}`;
    }

    /** The VLAN interface of a VLAN: `Vlan` and the VLAN's ID. */
    static vlanInterface(device: Device, vlan: string): string {
        return `Vlan${device.switching!.vlans![vlan]!.id}`;
    }

    /** What EOS calls a GRE interface: `Tunnel` and its number, from 1 in the order the config lists them. */
    static gre(device: Device, name: string): string {
        return `Tunnel${Object.keys(device.interfaces?.gre ?? {}).indexOf(name) + EosNames.FIRST_TUNNEL}`;
    }

    /** What EOS calls a port or an interface, by its name in the config. */
    static of(device: Device, name: string): string {
        const interfaces = device.interfaces;
        if (interfaces?.lag?.[name]) return EosNames.lag(device, name);
        if (interfaces?.loopback?.[name]) return EosNames.loopback(device, name);
        if (interfaces?.gre?.[name]) return EosNames.gre(device, name);
        const vlanInterface = interfaces?.vlan_interface?.[name];
        return vlanInterface ? EosNames.vlanInterface(device, vlanInterface.vlan) : EosNames.port(device, name);
    }

    /** Numbers as EOS prints a list of them, such as VLAN IDs or AS numbers: in order, each run of two or more as a range. 99, 100, and 1000 are `99-100` and `1000`. */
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

    /** Whether the port is the out-of-band management port. */
    static isManagement(port: string): boolean {
        return port.startsWith(`${EosNames.MANAGEMENT_CLASS}-`);
    }

    /** Whether the port or LAG switches: it is in a VLAN, or a QinQ port's outer one. */
    static isSwitched(settings: Port | Lag): boolean {
        return settings.access_vlan !== undefined || settings.trunk_vlans !== undefined || settings.qinq_vlan !== undefined;
    }
}
