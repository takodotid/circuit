import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";

export class JunosNames {
    readonly lags: Map<string, number>;
    readonly loopbacks = new Map<string, number>();
    readonly tunnels = new Map<string, number>();

    constructor(private readonly device: Device) {
        this.lags = Derive.lagIds(device);

        const loopbacks = Derive.interfaces(device).filter((entry) => entry.kind === "loopback");
        let unit = 0;

        for (const { name, settings } of loopbacks) if (!settings.vrf) this.loopbacks.set(name, 0);

        for (const { name, settings } of loopbacks) if (settings.vrf) this.loopbacks.set(name, ++unit);

        const tunnels = Derive.interfaces(device).filter((entry) => entry.kind === "gre");
        tunnels.forEach(({ name }, index) => this.tunnels.set(name, index));
    }

    port(port: string): string {
        const name = Catalog.spell(this.device.platform, this.device.model, port);
        const settings = this.device.interfaces?.ethernet?.[port];
        return settings?.speed === "1g" ? name.replace(/^xe-/, "ge-") : name;
    }

    physical(name: string): string {
        if (this.device.interfaces?.lag?.[name]) return `ae${this.lags.get(name)}`;

        return this.port(name);
    }

    unit(name: string): string {
        const vlanInterface = this.device.interfaces?.vlan_interface?.[name];
        if (vlanInterface) return `irb.${this.device.switching!.vlans![vlanInterface.vlan]!.id}`;

        if (this.device.interfaces?.loopback?.[name]) return `lo0.${this.loopbacks.get(name)}`;

        if (this.device.interfaces?.gre?.[name]) return `gr-0/0/0.${this.tunnels.get(name)}`;

        return `${this.physical(name)}.0`;
    }

    members(name: string): string[] {
        if (!this.device.interfaces?.lag?.[name]) return [this.port(name)];

        const ports = Derive.ports(this.device).filter(([, settings]) => settings.in_lag === name);
        return ports.map(([port]) => this.port(port));
    }
}
