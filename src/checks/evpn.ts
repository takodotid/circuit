import { Address } from "../core/address";
import { Derive } from "../core/derive";
import { Utils } from "../core/utils";
import type { Device, EvpnVxlan, Vxlan } from "../model";
import { L3vpnChecks } from "./l3vpn";

type Report = (message: string) => void;

export class EvpnChecks {
    private static readonly MAX_VNI = 16_777_215;

    private static readonly ROUTED = [
        "remote_address",
        "addresses",
        "urpf",
        "ipv6_ra",
        "hardware_offload",
        "vrrp",
        "vrf",
        "exchange",
        "mtu",
        "shaping",
    ] as const satisfies readonly (keyof Vxlan)[];

    static check(device: Device, report: Report): void {
        const segments = Derive.evpnVxlans(device);
        EvpnChecks.shapes(device, report);
        EvpnChecks.segments(device, segments, report);
        EvpnChecks.sessions(device, segments, report);
    }

    private static shapes(device: Device, report: Report): void {
        for (const [name, vxlan] of Object.entries(device.interfaces?.vxlan ?? {})) {
            if (!vxlan) continue;
            const at = `interfaces.vxlan.${name}`;

            if (!vxlan.evpn) {
                if (vxlan.access_vlan !== undefined)
                    report(
                        `${at}.access_vlan is set without evpn, but a tunnel to one far end has no VLAN. Write evpn, or remove access_vlan.`
                    );
                continue;
            }
            if (vxlan.access_vlan === undefined)
                report(
                    `${at}.evpn is set without access_vlan, but an EVPN segment is a port of a VLAN. Write access_vlan, with a VLAN from switching.vlans.`
                );
            for (const key of EvpnChecks.ROUTED) {
                if ((vxlan as Record<string, unknown>)[key] === undefined) continue;
                const fix =
                    key === "remote_address"
                        ? "Remove it, because BGP finds the far VTEPs."
                        : "Write it on a VLAN interface of access_vlan, or remove it.";
                report(`${at}.${key} is set with evpn, but an EVPN segment is only a port of its VLAN. ${fix}`);
            }
        }
    }

    private static segments(device: Device, segments: readonly [string, EvpnVxlan][], report: Report): void {
        if (!segments.length) return;

        const vnis = new Map<number, string>();
        const vlans = new Map<string, string>();
        const distinguishers = new Map<string, string>(
            Object.entries(device.routing?.vrfs ?? {}).flatMap(([name, vrf]) =>
                vrf?.route_distinguisher ? [[vrf.route_distinguisher, `routing.vrfs.${name}`] as const] : []
            )
        );
        const own = new Set(
            Derive.holders(device).flatMap(({ settings }) =>
                (settings.addresses ?? []).map((entry) => Address.host(typeof entry === "string" ? entry : entry.address))
            )
        );

        for (const [name, vxlan] of segments) {
            const at = `interfaces.vxlan.${name}`;
            const { vni, access_vlan: vlan, evpn } = vxlan;
            const local = Address.host(vxlan.local_address);

            if (!Number.isInteger(vni) || vni < 1 || vni > EvpnChecks.MAX_VNI)
                report(
                    `${at}.vni ${vni} is not an integer from 1 to ${EvpnChecks.MAX_VNI}. Write the same VNI on each VTEP of the segment.`
                );
            const sameVni = vnis.get(vni);
            if (sameVni)
                report(`${at}.vni ${vni} is also the VNI of interfaces.vxlan.${sameVni}. Give each VXLAN segment a different VNI.`);
            else vnis.set(vni, name);

            const sameVlan = vlans.get(vlan);
            if (sameVlan)
                report(
                    `${at}.access_vlan ${vlan} is also the VLAN of interfaces.vxlan.${sameVlan}, thus it connects the two segments. Give each segment a different VLAN.`
                );
            else vlans.set(vlan, name);

            if (Address.isValid(local) && !own.has(local))
                report(`${at}.local_address ${local} is not an address of this device. Write the address of its loopback.`);

            const distinguisher = evpn.route_distinguisher;
            const problem = L3vpnChecks.valueProblem(distinguisher);
            if (problem) report(`${at}.evpn.route_distinguisher ${distinguisher} ${problem}`);
            const other = distinguishers.get(distinguisher);
            if (other)
                report(
                    `${at}.evpn.route_distinguisher ${distinguisher} is also the route distinguisher of ${other}. BGP uses this value to identify their routes. Give each a different value, such as ${local}:${vni}.`
                );
            else distinguishers.set(distinguisher, at);

            const targets = evpn.route_targets;
            const example = `${device.routing?.bgp?.asn ?? local}:${vni}`;
            if (!targets.import?.length && !targets.export?.length)
                report(
                    `${at}.evpn.route_targets has no target. Write the same targets on each VTEP of the segment, such as { import: ["${example}"], export: ["${example}"] }.`
                );
            for (const way of ["import", "export"] as const) {
                const seen = new Set<string>();
                for (const target of targets[way] ?? []) {
                    const wrong = L3vpnChecks.valueProblem(target);
                    if (wrong) report(`${at}.evpn.route_targets.${way} ${target} ${wrong}`);
                    if (seen.has(target)) report(`${at}.evpn.route_targets.${way} has ${target} two times. Remove one of them.`);
                    seen.add(target);
                }
            }
        }

        const locals = [...new Set(segments.map(([, vxlan]) => Address.host(vxlan.local_address)))];
        if (locals.length > 1)
            report(
                `interfaces.vxlan: the EVPN segments have different values of local_address, ${locals.join(" and ")}. The far VTEPs send all frames to the address of the BGP session of this device. Write the same local_address on each segment.`
            );

        const bgp = device.routing?.bgp;
        const carried = [...Object.values(bgp?.neighbor_groups ?? {}), ...Object.values(bgp?.neighbors ?? {})].some((settings) =>
            Derive.carriesEvpn(settings ?? {})
        );
        if (!carried)
            report(
                `interfaces.vxlan.${segments[0]![0]} is in EVPN, but no BGP neighbor gets its routes. Write a neighbor in routing.bgp, with l2vpn-evpn in its address_families.`
            );
    }

    private static sessions(device: Device, segments: readonly [string, EvpnVxlan][], report: Report): void {
        const bgp = device.routing?.bgp;
        const vtep = segments.length ? Address.host(segments[0]![1].local_address) : undefined;

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const settings = { ...group, ...neighbor };
            if (!Derive.carriesEvpn(settings)) continue;

            const at = `routing.bgp.neighbors.${name}`;
            const carries = `${at} has l2vpn-evpn`;

            if (settings.remote_as !== undefined && settings.remote_as !== bgp?.asn)
                report(
                    `${carries}, but its remote_as is ${settings.remote_as}. Circuit sends EVPN routes only between the VTEPs of one AS. Write l2vpn-evpn on an iBGP neighbor, with remote_as ${bgp?.asn}.`
                );
            if (settings.vrf || Utils.otherTable(settings.routing_table))
                report(
                    `${carries}, but it is in ${settings.vrf ? `VRF ${settings.vrf}` : `table ${settings.routing_table}`}. VTEPs exchange EVPN routes in the main routing table. Remove ${settings.vrf ? "vrf" : "routing_table"}.`
                );
            const only = !Derive.unicastFamilies(settings, neighbor.address).length;
            if (settings.send_default_route && only)
                report(`${carries} only, but send_default_route sends an ipv4 or ipv6 default route. Remove send_default_route.`);
            for (const way of ["import_policy", "export_policy"] as const)
                if (settings[way] && only && !Derive.vpnFamilies(settings).length)
                    report(
                        `${carries} only, but ${way} ${settings[way]} selects ipv4 and ipv6 routes. Route targets select the EVPN routes. Remove ${way}.`
                    );

            const local = settings.local_address && Address.host(settings.local_address);
            if (vtep && local !== vtep)
                report(
                    `${carries}, but ${local ? `its local_address is ${local}` : "it has no local_address"}. The far VTEPs send the frames of the segments to that address. Write local_address: "${vtep}", which is the address of the segments.`
                );
        }
    }
}
