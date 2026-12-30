import { Derive } from "../../core/derive";
import type { Device, Lag, Port } from "../../model";
import type { JunosNames } from "./names";
import { JunosStatements } from "./statements";

type Switched = Port | Lag;

export class JunosSwitching {
    private static readonly DHCP_TRUSTED = "circuit-dhcp-trusted";
    private static readonly DHCP_UNTRUSTED = "circuit-dhcp-untrusted";

    private static readonly ANY_VLAN = "1-4094";

    private static readonly UNIT_ZERO_ONLY = ["storm_control", "mac_limit", "ethertypes", "ingress_acl"] as const;

    private readonly qinqVlans: Set<string>;

    constructor(
        private readonly out: JunosStatements,
        private readonly device: Device,
        private readonly names: JunosNames
    ) {
        this.qinqVlans = JunosSwitching.qinqVlansOf(device);
    }

    private static qinqVlansOf(device: Device): Set<string> {
        return new Set(Derive.switchedHolders(device).flatMap(({ settings }) => (settings.qinq_vlan ? [settings.qinq_vlan] : [])));
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const qinq = JunosSwitching.qinqVlansOf(device);

        const { tpid, innerVlans } = Derive.stackedTags(device);
        for (const where of tpid)
            found.push(`${where} 0x88a8: Junos 21.4 cannot set this on a QFX5100. Juniper gives it from 22.4R1. Remove it.`);
        for (const where of innerVlans)
            found.push(`${where}: A QFX5100 does not route it. Juniper gives two tags with family inet to no QFX5000 switch. Remove it.`);

        for (const { where, settings } of Derive.switchedHolders(device)) {
            const translations = settings.vlan_translation ?? [];
            if (translations.length && settings.native_vlan)
                found.push(
                    `${where}.vlan_translation: The trunk also has native_vlan, and the switch gives a warning for the two together. Remove one of them.`
                );
            for (const { to } of translations)
                if (qinq.has(to))
                    found.push(
                        `${where}.vlan_translation to ${to}: This is a QinQ VLAN, and a trunk joins it with a different unit. Write a different VLAN.`
                    );
        }
        if (!qinq.size) return found;

        for (const { where, settings } of Derive.switchedHolders(device)) {
            for (const field of ["access_vlan", "native_vlan"] as const) {
                const vlan = settings[field];
                if (vlan && qinq.has(vlan))
                    found.push(
                        `${where}.${field} ${vlan}: This is a QinQ VLAN. On Junos, only QinQ ports and trunks can join it. Write a different VLAN.`
                    );
            }

            if (!settings.qinq_vlan && !settings.trunk_vlans?.some((vlan) => qinq.has(vlan))) continue;
            for (const field of JunosSwitching.UNIT_ZERO_ONLY)
                if ((settings as Port)[field] !== undefined)
                    found.push(
                        `${where}.${field}: The port or LAG also has a QinQ VLAN. This setting does not apply to the unit of that VLAN. Remove one of them.`
                    );
        }

        return found;
    }

    vlans(): void {
        for (const [name, vlan] of Object.entries(this.device.switching?.vlans ?? {})) {
            if (!vlan) continue;

            if (!this.qinqVlans.has(name)) this.out.set(`vlans ${name} vlan-id`, vlan.id);
            if (vlan.description) this.out.set(`vlans ${name} description`, JunosStatements.quote(vlan.description));

            const secondary = vlan.private_vlan;
            if (!secondary) continue;
            this.out.set(`vlans ${name} private-vlan`, secondary.type);
            this.out.set(`vlans ${secondary.primary}`, secondary.type === "isolated" ? "isolated-vlan" : "community-vlans", name);
        }

        for (const [name, iface] of Object.entries(this.device.interfaces?.vlan_interface ?? {})) {
            if (iface) this.out.set(`vlans ${iface.vlan} l3-interface`, this.names.unit(name));
        }
    }

    qinq(physical: string, settings: Switched): readonly string[] {
        const trunk = settings.trunk_vlans ?? [];
        const tunneled = settings.qinq_vlan ? [settings.qinq_vlan] : trunk.filter((vlan) => this.qinqVlans.has(vlan));
        if (!tunneled.length) return trunk;

        this.out.set(`interfaces ${physical} flexible-vlan-tagging`);
        this.out.set(`interfaces ${physical} encapsulation`, settings.qinq_vlan ? "extended-vlan-bridge" : "flexible-ethernet-services");

        for (const vlan of tunneled) {
            const id = this.device.switching!.vlans![vlan]!.id;
            const unit = `interfaces ${physical} unit ${id}`;

            if (settings.qinq_vlan) {
                this.out.set(unit, "vlan-id-list", JunosSwitching.ANY_VLAN);
                this.out.set(unit, "input-vlan-map push");
                this.out.set(unit, "output-vlan-map pop");
            } else {
                this.out.set(unit, "encapsulation vlan-bridge");
                this.out.set(unit, "vlan-id", id);
            }
            this.out.set(`vlans ${vlan} interface`, `${physical}.${id}`);
        }

        return trunk.filter((vlan) => !this.qinqVlans.has(vlan));
    }

    spanningTree(): void {
        const stp = this.device.switching?.stp;
        if (!stp) return;

        const protocol = `protocols ${stp.mode === "mstp" ? "mstp" : "rstp"}`;
        if (stp.mode === "stp") this.out.set(protocol, "force-version stp");
        if (stp.priority !== undefined) this.out.set(protocol, "bridge-priority", stp.priority === 0 ? "0" : `${stp.priority / 1024}k`);

        for (const [name, settings] of this.bridged()) {
            const statement = `${protocol} interface ${name}`;
            this.out.set(statement);

            if (settings.stp === false) this.out.set(statement, "disable");
            else if (typeof settings.stp === "object") {
                if (settings.stp.edge) this.out.set(statement, "edge");
                if (settings.stp.cost !== undefined) this.out.set(statement, "cost", settings.stp.cost);
                if (settings.stp.priority !== undefined) this.out.set(statement, "priority", settings.stp.priority);
                if (settings.stp.guard === "root") this.out.set(statement, "no-root-port");
                if (settings.stp.bpdu_guard) this.out.set("protocols layer2-control bpdu-block interface", name);
            }
        }
    }

    dhcpSnooping(): void {
        if (!this.device.switching?.dhcp_snooping) return;

        for (const vlan of this.vlanNames()) {
            const security = `vlans ${vlan} forwarding-options dhcp-security`;
            this.out.set(security);
            if (this.device.switching.arp_inspection) this.out.set(security, "arp-inspection");

            for (const [name, settings] of this.inVlan(vlan)) {
                const group = settings.dhcp_trusted ? JunosSwitching.DHCP_TRUSTED : JunosSwitching.DHCP_UNTRUSTED;
                this.out.set(`${security} group ${group} overrides`, settings.dhcp_trusted ? "trusted" : "untrusted");
                this.out.set(`${security} group ${group} interface`, `${name}.0`);
            }
        }
    }

    raGuard(): void {
        if (!this.device.switching?.ra_guard) return;

        const guard = "forwarding-options access-security router-advertisement-guard";
        for (const vlan of this.vlanNames()) this.out.set(`${guard} vlans`, vlan);
        for (const [name, settings] of this.switched())
            this.out.set(`${guard} interface ${name}.0 mark-interface`, settings.ra_trusted ? "trusted" : "block");
    }

    private bridged(): [string, Switched][] {
        const ports = Derive.ports(this.device).filter(
            ([, port]) => !port.in_lag && (port.access_vlan || port.trunk_vlans || port.qinq_vlan)
        );
        const lags = Object.entries(this.device.interfaces?.lag ?? {}).filter(
            ([, lag]) => lag && (lag.access_vlan || lag.trunk_vlans || lag.qinq_vlan)
        );
        return [
            ...ports.map(([port, settings]): [string, Switched] => [this.names.port(port), settings]),
            ...lags.map(([name, lag]): [string, Switched] => [this.names.physical(name), lag!]),
        ];
    }

    private switched(): [string, Switched][] {
        return this.bridged().filter(
            ([, settings]) =>
                settings.access_vlan || settings.native_vlan || settings.trunk_vlans?.some((vlan) => !this.qinqVlans.has(vlan))
        );
    }

    private vlanNames(): string[] {
        return Object.entries(this.device.switching?.vlans ?? {}).flatMap(([name, vlan]) =>
            vlan && !this.qinqVlans.has(name) ? [name] : []
        );
    }

    private inVlan(vlan: string): [string, Switched][] {
        return this.switched().filter(([, settings]) =>
            [settings.access_vlan, settings.native_vlan, ...(settings.trunk_vlans ?? [])].includes(vlan)
        );
    }
}
