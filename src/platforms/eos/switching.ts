import { Derive } from "../../core/derive";
import type { Device, Lag, Port } from "../../model";
import { EosNames } from "./names";

type Carrier = Port | Lag;

export class EosSwitching {
    private static readonly DEFAULT_ROUTED_PORT_VLANS = { min: 1006, max: 4094 };

    private static readonly TPID = "0x8100";

    static readonly RENDERED: readonly string[] = [
        "switching.reserved_vlans",
        ...["primary", "type"].map((key) => `switching.vlans.*.private_vlan.${key}`),
        ...["dhcp_snooping", "arp_inspection", "ra_guard"].map((key) => `switching.${key}`),
        ...["interfaces.vlan_interface.*.inner_vlan_id", "interfaces.vlan_interface.*.proxy_arp"],
        ...["ethernet", "lag"].flatMap((kind) =>
            ["qinq_vlan", "tpid", "dhcp_trusted", "ra_trusted", "bound_to", "vlan_translation[].from", "vlan_translation[].to"].map(
                (key) => `interfaces.${kind}.*.${key}`
            )
        ),
    ];

    static lines(device: Device): string[] {
        const range = device.switching?.reserved_vlans;
        const own = EosSwitching.DEFAULT_ROUTED_PORT_VLANS;
        if (!range || (range.min === own.min && range.max === own.max)) return [];

        return [`vlan internal order ascending range ${range.min} ${range.max}`];
    }

    static vlanLines(device: Device, vlan: string): string[] {
        const secondary = device.switching?.vlans?.[vlan]?.private_vlan;
        if (!secondary) return [];

        return [`private-vlan ${secondary.type} primary vlan ${EosSwitching.idOf(device, secondary.primary)}`];
    }

    static vlanOrder(device: Device): string[] {
        const vlans = Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) => (vlan ? [[name, vlan] as const] : []));
        return [...vlans.filter(([, vlan]) => !vlan.private_vlan), ...vlans.filter(([, vlan]) => vlan.private_vlan)].map(([name]) => name);
    }

    static interfaceLines(device: Device, name: string): string[] {
        const interfaces = device.interfaces;
        const carrier: Carrier | undefined = interfaces?.ethernet?.[name] ?? interfaces?.lag?.[name];
        if (carrier) return [...EosSwitching.tunnel(device, carrier), ...EosSwitching.translations(device, carrier)];

        const vlanInterface = interfaces?.vlan_interface?.[name];
        return vlanInterface ? EosSwitching.mapping(device, vlanInterface.vlan) : [];
    }

    static refused(device: Device): string[] {
        return [
            ...EosSwitching.untrusted(device),
            ...EosSwitching.tagging(device),
            ...EosSwitching.privateVlans(device),
            ...EosSwitching.internalRange(device),
        ];
    }

    private static idOf(device: Device, vlan: string): number {
        return device.switching!.vlans![vlan]!.id;
    }

    private static tunnel(device: Device, carrier: Carrier): string[] {
        if (!carrier.qinq_vlan) return [];

        const id = EosSwitching.idOf(device, carrier.qinq_vlan);
        return [...(id === 1 ? [] : [`switchport access vlan ${id}`]), "switchport mode dot1q-tunnel"];
    }

    private static translations(device: Device, carrier: Carrier): string[] {
        return (carrier.vlan_translation ?? []).map(
            ({ from, to }) => `switchport vlan translation ${from} ${EosSwitching.idOf(device, to)}`
        );
    }

    private static mapping(device: Device, vlan: string): string[] {
        const secondaries = EosSwitching.secondariesOf(device, vlan);
        const ids = secondaries.map((name) => EosSwitching.idOf(device, name));
        return ids.length ? [`pvlan mapping ${EosNames.runs(ids).join(",")}`] : [];
    }

    private static secondariesOf(device: Device, primary: string): string[] {
        return Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) =>
            vlan?.private_vlan?.primary === primary ? [name] : []
        );
    }

    private static untrusted(device: Device): string[] {
        const found: string[] = [];
        const switching = device.switching;

        if (switching?.dhcp_snooping)
            found.push(
                "switching.dhcp_snooping: On EOS, DHCP snooping adds Option 82 for a relay and has no trusted port. Thus an unauthorized DHCP server can answer. Remove it."
            );
        if (switching?.arp_inspection)
            found.push(
                "switching.arp_inspection: EOS compares ARP with static source bindings. In Circuit this also uses DHCP snooping, which EOS does not have in that form. Remove it."
            );
        if (switching?.ra_guard) found.push("switching.ra_guard: EOS has no RA guard. Remove it.");

        for (const { where, settings } of Derive.switchedHolders(device)) {
            if (settings.dhcp_trusted) found.push(`${where}.dhcp_trusted: DHCP snooping on EOS has no trusted port. Remove it.`);
            if (settings.ra_trusted) found.push(`${where}.ra_trusted: EOS has no RA guard, thus it has no trusted port for it. Remove it.`);
            if (settings.bound_to)
                found.push(
                    `${where}.bound_to: IP source guard on EOS binds one IP address to a MAC address, and examines only IP packets. It accepts no prefix, and does not stop other frames. Remove it.`
                );
        }

        return found;
    }

    private static tagging(device: Device): string[] {
        const found: string[] = [];

        for (const { where, settings } of Derive.switchedHolders(device)) {
            if (settings.tpid && settings.tpid !== EosSwitching.TPID)
                found.push(
                    `${where}.tpid ${settings.tpid}: EOS sets a TPID with \`switchport dot1q ethertype\` only on a 7280E or 7500E. Remove it, and the port uses the tag ${EosSwitching.TPID}.`
                );
        }

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            if (iface?.inner_vlan_id !== undefined)
                found.push(
                    `interfaces.vlan_interface.${name}.inner_vlan_id: A VLAN interface of EOS is for one VLAN ID, and the manual has no inner tag for it. Remove it.`
                );
            if (iface?.proxy_arp?.length)
                found.push(
                    `interfaces.vlan_interface.${name}.proxy_arp: EOS answers ARP for all addresses that have a route (ip proxy-arp), but not for only one address. Remove it.`
                );
        }

        return found;
    }

    private static privateVlans(device: Device): string[] {
        const vlans = Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) => (vlan ? [[name, vlan] as const] : []));
        const privateNames = new Set(vlans.flatMap(([name, vlan]) => (vlan.private_vlan ? [name, vlan.private_vlan.primary] : [])));
        if (!privateNames.size) return [];

        const found: string[] = [];
        for (const { where, settings } of Derive.switchedHolders(device)) {
            for (const [index, { to }] of (settings.vlan_translation ?? []).entries())
                if (privateNames.has(to))
                    found.push(`${where}.vlan_translation[${index}].to ${to}: EOS has no VLAN translation on a private VLAN. Remove it.`);
        }

        for (const { where, settings } of Derive.holders(device)) {
            if (settings.urpf?.ipv4 || settings.urpf?.ipv6)
                found.push(
                    `${where}.urpf: On a 7060X, EOS cannot use uRPF together with private VLANs. Remove urpf, or remove the private VLANs.`
                );
        }

        return found;
    }

    private static internalRange(device: Device): string[] {
        const range = device.switching?.reserved_vlans;
        if (!range) return [];

        const routed = (carrier: Carrier) => !carrier.access_vlan && !carrier.trunk_vlans && !carrier.qinq_vlan;
        const ports = Derive.ports(device).filter(([name, port]) => !EosNames.isManagement(device, name) && !port.in_lag && routed(port));
        const lags = Object.values(device.interfaces?.lag ?? {}).filter((lag) => lag && routed(lag));

        const count = ports.length + lags.length;
        const size = range.max - range.min + 1;
        if (count <= size) return [];

        return [
            `switching.reserved_vlans: EOS uses one VLAN of the range for each LAG and each port that routes. The device has ${count}, and the range has ${size}. Write a larger range.`,
        ];
    }
}
