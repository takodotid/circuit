import { Derive } from "../core/derive";
import type { Device } from "../model";
import { L3vpnChecks } from "./l3vpn";

type Report = (message: string) => void;

export class VplsChecks {
    private static readonly MAX_SITE_ID = 65_535;

    static check(device: Device, report: Report): void {
        const routing = device.routing;
        const example = `${routing?.bgp?.asn ?? routing?.router_id ?? "192.0.2.1"}:300`;
        const carried = Object.values(routing?.bgp?.neighbors ?? {}).some((neighbor) => {
            const group = neighbor.neighbor_group ? routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            return (neighbor.address_families ?? group?.address_families)?.includes(Derive.VPLS_FAMILY);
        });

        const distinguishers = new Map<string, string>();
        for (const [name, vrf] of Object.entries(routing?.vrfs ?? {}))
            if (vrf?.route_distinguisher !== undefined) distinguishers.set(vrf.route_distinguisher, `VRF ${name}`);

        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {})) {
            const vpls = vlan?.vpls;
            if (!vpls) continue;
            const at = `switching.vlans.${name}.vpls`;
            const { route_distinguisher: distinguisher, route_targets: targets } = vpls;

            const problem = L3vpnChecks.valueProblem(distinguisher);
            if (problem) report(`${at}.route_distinguisher ${distinguisher} ${problem}`);
            const other = distinguishers.get(distinguisher);
            if (other)
                report(
                    `${at}.route_distinguisher ${distinguisher} is also the route distinguisher of ${other}. BGP uses this value to identify their routes. Give each a different value.`
                );
            else distinguishers.set(distinguisher, `VLAN ${name}`);

            if (!targets.import?.length && !targets.export?.length)
                report(
                    `${at}.route_targets has no target. Write one or more of import and export, such as { import: ["${example}"], export: ["${example}"] }.`
                );
            for (const way of ["import", "export"] as const) {
                const seen = new Set<string>();
                for (const target of targets[way] ?? []) {
                    const wrong = L3vpnChecks.valueProblem(target);
                    if (wrong) report(`${at}.route_targets.${way} ${target} ${wrong}`);
                    if (seen.has(target)) report(`${at}.route_targets.${way} has ${target} two times. Remove one of them.`);
                    seen.add(target);
                }
            }

            VplsChecks.signaling(at, vpls, report);

            if (!routing?.mpls?.ldp?.lsr_id)
                report(`${at} is set without routing.mpls, but the core forwards the frames of the VPLS by label. Write routing.mpls.ldp.`);
            if (!carried)
                report(
                    `${at}: BGP finds the other PEs of the VPLS, but no BGP neighbor has ${Derive.VPLS_FAMILY}. Write a neighbor in routing.bgp, with ${Derive.VPLS_FAMILY} in its address_families.`
                );
        }
    }

    private static signaling(at: string, vpls: { site_id?: number; vpls_id?: string }, report: Report): void {
        const { site_id: site, vpls_id: id } = vpls;
        if (site === undefined && id === undefined)
            report(
                `${at} has no site_id and no vpls_id. If BGP makes the pseudowires, write site_id, which is the number of this PE. If LDP makes them, write vpls_id, which is the ID of the VPLS.`
            );
        if (site !== undefined && id !== undefined)
            report(
                `${at} has site_id and vpls_id. If BGP makes the pseudowires, keep site_id. If LDP makes them, keep vpls_id. Use the same key at each PE of the VPLS.`
            );

        if (site !== undefined && (!Number.isInteger(site) || site < 1 || site > VplsChecks.MAX_SITE_ID))
            report(
                `${at}.site_id ${site} is not an integer from 1 to ${VplsChecks.MAX_SITE_ID}. Write a number that no other PE of the VPLS has.`
            );
        const problem = id === undefined ? undefined : L3vpnChecks.valueProblem(id);
        if (problem) report(`${at}.vpls_id ${id} ${problem}`);
    }
}
