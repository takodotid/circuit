import { Address } from "../core/address";
import { Derive } from "../core/derive";
import { Utils } from "../core/utils";
import type { Device } from "../model";

type Report = (message: string) => void;

export class L3vpnChecks {
    private static readonly MAX_TWO_BYTES = 65_535;

    private static readonly MAX_FOUR_BYTES = 4_294_967_295;

    private static readonly WHOLE = /^(0|[1-9]\d*)$/;

    static check(device: Device, report: Report): void {
        L3vpnChecks.vrfs(device, report);
        L3vpnChecks.sessions(device, report);
    }

    static valueProblem(value: string): string | undefined {
        const colon = value.lastIndexOf(":");
        const administrator = value.slice(0, colon);
        const assigned = value.slice(colon + 1);
        const shape = "Write an AS number or an IPv4 address, a colon, and a number, such as 64500:101.";
        if (colon === -1 || !L3vpnChecks.WHOLE.test(assigned)) return `has no number after a colon. ${shape}`;

        const number = Number(assigned);
        if (administrator.includes(".")) {
            if (!Address.isValid(administrator) || Address.family(administrator) !== "ipv4")
                return `starts with ${administrator}, which is not an IPv4 address. ${shape}`;
            return number > L3vpnChecks.MAX_TWO_BYTES
                ? `has ${number} after an IPv4 address, but this number has a maximum of 2 bytes. Write a number from 0 to ${L3vpnChecks.MAX_TWO_BYTES}.`
                : undefined;
        }

        const asn = Number(administrator);
        if (!L3vpnChecks.WHOLE.test(administrator) || asn < 1 || asn > L3vpnChecks.MAX_FOUR_BYTES)
            return `starts with ${administrator}, which is not an AS number from 1 to ${L3vpnChecks.MAX_FOUR_BYTES}. ${shape}`;
        if (asn > L3vpnChecks.MAX_TWO_BYTES && number > L3vpnChecks.MAX_TWO_BYTES)
            return `has ${number} after AS${asn}, a 4-byte AS, but this number has a maximum of 2 bytes. Write a number from 0 to ${L3vpnChecks.MAX_TWO_BYTES}.`;
        return number > L3vpnChecks.MAX_FOUR_BYTES
            ? `has the number ${number}, which is too large. Write a number from 0 to ${L3vpnChecks.MAX_FOUR_BYTES}.`
            : undefined;
    }

    private static vrfs(device: Device, report: Report): void {
        const routing = device.routing;
        const example = `${routing?.bgp?.asn ?? routing?.router_id ?? "192.0.2.1"}:101`;
        const distinguishers = new Map<string, string>();

        for (const [name, vrf] of Object.entries(routing?.vrfs ?? {})) {
            const at = `routing.vrfs.${name}`;
            const distinguisher = vrf?.route_distinguisher;
            const targets = vrf?.route_targets;

            if (distinguisher !== undefined) {
                const problem = L3vpnChecks.valueProblem(distinguisher);
                if (problem) report(`${at}.route_distinguisher ${distinguisher} ${problem}`);

                const other = distinguishers.get(distinguisher);
                if (other)
                    report(
                        `${at}.route_distinguisher ${distinguisher} is also the route distinguisher of VRF ${other}. BGP uses this value to identify their routes. Give each VRF a different value.`
                    );
                else distinguishers.set(distinguisher, name);
            }

            if (targets && distinguisher === undefined)
                report(
                    `${at} has route_targets without route_distinguisher, but each VPN route must have one. Write route_distinguisher, such as ${example}.`
                );
            if (distinguisher !== undefined && !targets)
                report(
                    `${at} has route_distinguisher without route_targets, thus it does not import or export VPN routes. Write route_targets: { import: ["${distinguisher}"], export: ["${distinguisher}"] }, or remove route_distinguisher.`
                );
            if (targets && !targets.import?.length && !targets.export?.length)
                report(
                    `${at}.route_targets has no target. Write one or more of import and export, such as { import: ["${example}"], export: ["${example}"] }.`
                );

            for (const way of ["import", "export"] as const) {
                const policy = vrf?.[`${way}_policy`];
                const picks = way === "import" ? "the VPN routes that the VRF imports" : "the routes that the VRF exports";
                if (policy !== undefined && !targets?.[way]?.length)
                    report(
                        `${at}.${way}_policy ${policy} selects ${picks}, but the VRF has no ${way} targets. Write route_targets.${way}, or remove ${way}_policy.`
                    );

                const seen = new Set<string>();
                for (const target of targets?.[way] ?? []) {
                    const problem = L3vpnChecks.valueProblem(target);
                    if (problem) report(`${at}.route_targets.${way} ${target} ${problem}`);
                    if (seen.has(target)) report(`${at}.route_targets.${way} has ${target} two times. Remove one of them.`);
                    seen.add(target);
                }
            }

            if ((targets || distinguisher !== undefined) && !routing?.bgp)
                report(
                    `${at} is in an L3VPN, but the device does not run BGP. Write routing.bgp, with a neighbor that has vpnv4 or vpnv6 in its address_families.`
                );
        }
    }

    private static sessions(device: Device, report: Report): void {
        const routing = device.routing;
        const bgp = routing?.bgp;
        const ldp = routing?.mpls?.ldp;

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const settings = { ...group, ...neighbor };
            const families = Derive.vpnFamilies(settings);
            if (!families.length) continue;

            const at = `routing.bgp.neighbors.${name}`;
            const carries = `${at} has ${families.join(" and ")}`;

            if (settings.remote_as !== undefined && settings.remote_as !== bgp?.asn)
                report(
                    `${carries}, but its remote_as is ${settings.remote_as}. Circuit sends VPN routes only between the PEs of one AS. Write the VPN families on an iBGP neighbor, with remote_as ${bgp?.asn}.`
                );
            if (settings.vrf || Utils.otherTable(settings.routing_table))
                report(
                    `${carries}, but it is in ${settings.vrf ? `VRF ${settings.vrf}` : `table ${settings.routing_table}`}. PEs exchange VPN routes in the main routing table. Remove ${settings.vrf ? "vrf" : "routing_table"}.`
                );
            if (settings.send_default_route && !Derive.unicastFamilies(settings, neighbor.address).length)
                report(`${carries} only, but send_default_route sends an ipv4 or ipv6 default route. Remove send_default_route.`);
            const overIpv6 = Address.isValid(neighbor.address) && Address.family(neighbor.address) === "ipv6";
            if (!ldp) {
                report(
                    `${carries}, but the device has no routing.mpls. The core forwards VPN traffic by its label. Write routing.mpls.ldp.`
                );
                continue;
            }
            if (overIpv6 && !(ldp.address_families ?? ["ipv4"]).includes("ipv6")) {
                report(
                    `${carries} and the address ${neighbor.address}, but LDP on this device gives labels only to IPv4 routes. Write the LSR ID of the far PE, or add ipv6 to routing.mpls.ldp.address_families.`
                );
                continue;
            }

            const own = overIpv6 ? ldp.ipv6_transport_address : ldp.lsr_id;
            const ownName = overIpv6 ? "IPv6 transport address" : "LSR ID";
            const local = settings.local_address && Address.host(settings.local_address);
            if (own && local !== own)
                report(
                    `${carries}, but ${local ? `its local_address is ${local}` : "it has no local_address"}. The far PE sends the VPN traffic to that address, and LDP has a label only for the ${ownName} of this router. Write local_address: "${own}".`
                );
        }
    }
}
