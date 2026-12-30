import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, EvpnVxlan } from "../../model";
import { JunosBgp } from "./bgp";
import type { JunosStatements } from "./statements";

export class JunosEvpn {
    private static readonly PORT = 4789;

    private static readonly MAX_TWO_BYTE_AS = 65_535;

    private static readonly VTEP_SOURCE = "lo0.0";

    static render(out: JunosStatements, device: Device): void {
        const [segment] = Derive.evpnVxlans(device);
        if (!segment) return;

        const [, vxlan] = segment;
        out.set("protocols evpn encapsulation vxlan");
        out.set("protocols evpn multicast-mode ingress-replication");
        out.set("protocols evpn extended-vni-list", vxlan.vni);
        out.set("switch-options vtep-source-interface", JunosEvpn.VTEP_SOURCE);
        out.set("switch-options route-distinguisher", JunosEvpn.value(vxlan.evpn.route_distinguisher));
        JunosEvpn.targets(out, vxlan);
        out.set(`vlans ${vxlan.access_vlan} vxlan vni`, vxlan.vni);
    }

    private static targets(out: JunosStatements, vxlan: EvpnVxlan): void {
        const [imported] = vxlan.evpn.route_targets.import ?? [];
        const [exported] = vxlan.evpn.route_targets.export ?? [];

        if (imported && imported === exported) {
            out.set("switch-options vrf-target", `target:${JunosEvpn.value(imported)}`);
            return;
        }

        if (imported) out.set("switch-options vrf-target import", `target:${JunosEvpn.value(imported)}`);
        if (exported) out.set("switch-options vrf-target export", `target:${JunosEvpn.value(exported)}`);
    }

    private static value(text: string): string {
        const [administrator, number] = text.split(":");
        const large = /^\d+$/.test(administrator!) && Number(administrator) > JunosEvpn.MAX_TWO_BYTE_AS;
        return large ? `${administrator}L:${number}` : text;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const segments = Derive.evpnVxlans(device);

        for (const [name] of segments.slice(1))
            found.push(
                `interfaces.vxlan.${name}: This is a second segment. A QFX5100 has one EVPN instance with one route distinguisher. Write one segment.`
            );

        const loopback = Object.values(device.interfaces?.loopback ?? {}).find((settings) => settings && !settings.vrf);
        const ipv4 = (loopback?.addresses ?? [])
            .map((entry) => Address.host(typeof entry === "string" ? entry : entry.address))
            .filter((address) => Address.family(address) === "ipv4");

        for (const [name, vxlan] of segments) {
            const at = `interfaces.vxlan.${name}`;
            const local = Address.host(vxlan.local_address);
            if (ipv4.length !== 1 || ipv4[0] !== local)
                found.push(
                    `${at}.local_address ${local}: Junos sends VXLAN from its main loopback, ${JunosEvpn.VTEP_SOURCE}. Write the address of that loopback, and give it only one IPv4 address.`
                );
            if (vxlan.port !== undefined && vxlan.port !== JunosEvpn.PORT)
                found.push(
                    `${at}.port ${vxlan.port}: A Junos VLAN accepts no UDP port for VXLAN. Write ${JunosEvpn.PORT}, or remove port.`
                );
            if (vxlan.mac) found.push(`${at}.mac: At this time, Circuit builds this only on RouterOS. Remove it.`);
            if (vxlan.description)
                found.push(`${at}.description: Junos has no description for a segment. Write a description on its VLAN.`);

            for (const way of ["import", "export"] as const) {
                const count = vxlan.evpn.route_targets[way]?.length ?? 0;
                if (count > 1)
                    found.push(
                        `${at}.evpn.route_targets.${way}: The segment has more than one ${way} target, and Junos accepts one. Remove the other targets.`
                    );
                if (!count) found.push(`${at}.evpn.route_targets.${way}: The segment has no ${way} target, and Junos needs one. Write it.`);
            }

            const vlan = vxlan.access_vlan;
            for (const [iface, settings] of Object.entries(device.interfaces?.vlan_interface ?? {}))
                if (settings?.vlan === vlan)
                    found.push(
                        `interfaces.vlan_interface.${iface}: The interface is on the VLAN of the segment ${name}. In the Juniper documents, a QFX5100 bridges a VXLAN and does not route it. Remove the interface.`
                    );
            if (device.switching?.vlans?.[vlan]?.private_vlan)
                found.push(`${at}.access_vlan ${vlan}: This is a private VLAN, which was not tested with EVPN on Junos.`);
            if (Derive.switchedHolders(device).some(({ settings }) => settings.qinq_vlan === vlan))
                found.push(`${at}.access_vlan ${vlan}: This is a QinQ VLAN, which was not tested with EVPN on Junos.`);
        }

        for (const [name, neighbor] of Object.entries(device.routing?.bgp?.neighbors ?? {})) {
            if (!neighbor) continue;
            const settings = JunosBgp.settingsOf(device, neighbor);
            if (Derive.carriesEvpn(settings) && settings.max_prefixes !== undefined)
                found.push(
                    `routing.bgp.neighbors.${name}.max_prefixes: The session has EVPN routes, and Circuit does not build a limit for them on Junos at this time. Remove it.`
                );
        }

        return found;
    }
}
