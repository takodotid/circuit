import { Derive } from "../../core/derive";
import type { Device, Lag, Port } from "../../model";
import { EosNames } from "./names";

type Carrier = Port | Lag;

/**
 * QinQ, VLAN translation, private VLANs, and the VLANs EOS keeps for routed ports, on a DCS-7060CX-32S with EOS 4.29. The manual's 4.37 pages show each form below, and the switch must prove it.
 * Circuit's DHCP snooping, ARP inspection, RA guard, bound hosts, 802.1ad TPID, inner VLAN, and proxy ARP for an address are refused: EOS has no command with their meaning.
 */
export class EosSwitching {
    /** The VLANs EOS gives routed ports when no range is set, which `show running-config` doesn't print. */
    private static readonly DEFAULT_INTERNAL = { min: 1006, max: 4094 };

    /** The only TPID an EOS port tags with on this switch. `switchport dot1q ethertype` is for 7280E and 7500E. */
    private static readonly TPID = "0x8100";

    /** Keys the adapter reads, and keys it refuses with a reason of their own, which the allowlist must let through. */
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

    /** The VLAN range for routed ports, the only top-level line. It comes before any VLAN and any routed port, so neither takes an ID from it. */
    static lines(device: Device): string[] {
        const range = device.switching?.reserved_vlans;
        const own = EosSwitching.DEFAULT_INTERNAL;
        if (!range || (range.min === own.min && range.max === own.max)) return [];

        return [`vlan internal order ascending range ${range.min} ${range.max}`];
    }

    /** What a VLAN's block holds besides its name: a secondary VLAN of a private VLAN names its primary VLAN. */
    static vlanLines(device: Device, vlan: string): string[] {
        const secondary = device.switching?.vlans?.[vlan]?.private_vlan;
        if (!secondary) return [];

        return [`private-vlan ${secondary.type} primary vlan ${EosSwitching.idOf(device, secondary.primary)}`];
    }

    /** The VLANs in the order a session takes them: a primary VLAN exists before its secondary VLANs name it. */
    static vlanOrder(device: Device): string[] {
        const vlans = Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) => (vlan ? [[name, vlan] as const] : []));
        return [...vlans.filter(([, vlan]) => !vlan.private_vlan), ...vlans.filter(([, vlan]) => vlan.private_vlan)].map(([name]) => name);
    }

    /**
     * What a port, a LAG, or a VLAN interface holds for these keys. A QinQ port is a dot1q-tunnel port in its VLAN. Translations go after the trunk's own lines. A VLAN interface on a primary VLAN maps its secondary VLANs.
     */
    static interfaceLines(device: Device, name: string): string[] {
        const interfaces = device.interfaces;
        const carrier: Carrier | undefined = interfaces?.ethernet?.[name] ?? interfaces?.lag?.[name];
        if (carrier) return [...EosSwitching.tunnel(device, carrier), ...EosSwitching.translations(device, carrier)];

        const vlanInterface = interfaces?.vlan_interface?.[name];
        return vlanInterface ? EosSwitching.mapping(device, vlanInterface.vlan) : [];
    }

    /** What EOS can't take on this switch, each with what to write instead. */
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

    /** QinQ: the port takes the customer's frames, tagged or not, into one VLAN, and puts the tag back off as they leave. */
    private static tunnel(device: Device, carrier: Carrier): string[] {
        if (!carrier.qinq_vlan) return [];

        // VLAN 1 is every port's own access VLAN, which EOS doesn't print.
        const id = EosSwitching.idOf(device, carrier.qinq_vlan);
        return [...(id === 1 ? [] : [`switchport access vlan ${id}`]), "switchport mode dot1q-tunnel"];
    }

    /** Each translation maps the ID on the cable to the VLAN's own, both ways. */
    private static translations(device: Device, carrier: Carrier): string[] {
        return (carrier.vlan_translation ?? []).map(
            ({ from, to }) => `switchport vlan translation ${from} ${EosSwitching.idOf(device, to)}`
        );
    }

    /** A VLAN interface on a primary VLAN reaches the hosts of every secondary VLAN. */
    private static mapping(device: Device, vlan: string): string[] {
        const secondaries = EosSwitching.secondariesOf(device, vlan);
        return secondaries.length ? [`pvlan mapping ${EosSwitching.list(secondaries.map((name) => EosSwitching.idOf(device, name)))}`] : [];
    }

    private static secondariesOf(device: Device, primary: string): string[] {
        return Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) =>
            vlan?.private_vlan?.primary === primary ? [name] : []
        );
    }

    /** IDs as `pvlan mapping` prints them: in order, a run of two or more as a range. */
    private static list(ids: readonly number[]): string {
        const sorted = [...new Set(ids)].sort((a, b) => a - b);
        const parts: string[] = [];

        for (let i = 0; i < sorted.length;) {
            let end = i;
            while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end++;
            const first = sorted[i]!;
            const last = sorted[end]!;
            if (last > first) parts.push(`${first}-${last}`);
            else parts.push(...sorted.slice(i, end + 1).map(String));
            i = end + 1;
        }

        return parts.join(",");
    }

    /** What guards a port by what it hears or has bound, which EOS has no command for. */
    private static untrusted(device: Device): string[] {
        const found: string[] = [];
        const switching = device.switching;

        if (switching?.dhcp_snooping)
            found.push(
                "switching.dhcp_snooping, EOS's DHCP snooping adds Option 82 for a relay and has no trusted port, so a rogue DHCP server still answers: remove it"
            );
        if (switching?.arp_inspection)
            found.push(
                "switching.arp_inspection, EOS checks ARP against static source bindings, and Circuit's check also needs DHCP snooping, which EOS has no form of: remove it"
            );
        if (switching?.ra_guard) found.push("switching.ra_guard, EOS has no RA guard: remove it");

        for (const { where, settings } of Derive.switchedHolders(device)) {
            if (settings.dhcp_trusted) found.push(`${where}.dhcp_trusted, EOS's DHCP snooping has no trusted port: remove it`);
            if (settings.ra_trusted) found.push(`${where}.ra_trusted, EOS has no RA guard to trust a port against: remove it`);
            if (settings.bound_to)
                found.push(
                    `${where}.bound_to, EOS's IP source guard binds one IP address to a MAC address and checks IP packets only: it takes no prefix and holds no other frame back, so remove it`
                );
        }

        return found;
    }

    /** What EOS can't tag, and the interfaces it can't build on a VLAN's inner tag or for one address. */
    private static tagging(device: Device): string[] {
        const found: string[] = [];

        for (const { where, settings } of Derive.switchedHolders(device)) {
            if (settings.tpid && settings.tpid !== EosSwitching.TPID)
                found.push(
                    `${where}.tpid ${settings.tpid}, EOS sets a TPID with switchport dot1q ethertype on a 7280E or 7500E only: remove it, and the port tags with ${EosSwitching.TPID}`
                );
        }

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            if (iface?.inner_vlan_id !== undefined)
                found.push(
                    `interfaces.vlan_interface.${name}.inner_vlan_id, an EOS VLAN interface belongs to one VLAN ID, and its manual has no inner tag for it: remove it`
                );
            if (iface?.proxy_arp?.length)
                found.push(
                    `interfaces.vlan_interface.${name}.proxy_arp, EOS answers ARP for every address that has a route (ip proxy-arp) and for no single address: remove it`
                );
        }

        return found;
    }

    /** EOS's manual: VLAN translation and uRPF don't work beside a private VLAN, except on a few other platforms. */
    private static privateVlans(device: Device): string[] {
        const vlans = Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) => (vlan ? [[name, vlan] as const] : []));
        const privateNames = new Set(vlans.flatMap(([name, vlan]) => (vlan.private_vlan ? [name, vlan.private_vlan.primary] : [])));
        if (!privateNames.size) return [];

        const found: string[] = [];
        for (const { where, settings } of Derive.switchedHolders(device)) {
            for (const [index, { to }] of (settings.vlan_translation ?? []).entries())
                if (privateNames.has(to))
                    found.push(`${where}.vlan_translation[${index}].to ${to}, EOS has no VLAN translation on a private VLAN: remove it`);
        }

        for (const { where, settings } of Derive.holders(device)) {
            if (settings.urpf?.ipv4 || settings.urpf?.ipv6)
                found.push(`${where}.urpf, EOS keeps uRPF and private VLANs apart on a 7060X: remove urpf, or the private VLANs`);
        }

        return found;
    }

    /** Each routed port and LAG takes one VLAN from the range, so a range with fewer VLANs than there are of them leaves some without. */
    private static internalRange(device: Device): string[] {
        const range = device.switching?.reserved_vlans;
        if (!range) return [];

        const routed = (carrier: Carrier) => !carrier.access_vlan && !carrier.trunk_vlans && !carrier.qinq_vlan;
        const ports = Derive.ports(device).filter(([name, port]) => !EosNames.isManagement(name) && !port.in_lag && routed(port));
        const lags = Object.values(device.interfaces?.lag ?? {}).filter((lag) => lag && routed(lag));

        const count = ports.length + lags.length;
        const size = range.max - range.min + 1;
        if (count <= size) return [];

        return [
            `switching.reserved_vlans, EOS takes one VLAN of the range for each routed port and LAG, ${count} here, and the range holds ${size}: widen it`,
        ];
    }
}
