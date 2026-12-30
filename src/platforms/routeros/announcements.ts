import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Utils } from "../../core/utils";
import type { Device, Finding } from "../../model";

export class RouterOsAnnouncements {
    static findings(device: Device): Finding[] {
        const bgp = device.routing?.bgp;
        const statics = device.routing?.static_routes ?? [];
        const findings: Finding[] = [];

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const table = Utils.otherTable(neighbor.routing_table ?? group?.routing_table);
            if (!table) continue;

            const families = neighbor.address_families ?? group?.address_families ?? [Address.family(neighbor.address)];
            const originated = (bgp?.originated_prefixes ?? []).filter((prefix) => families.includes(Address.family(Address.host(prefix))));
            const inTable = (prefix: string) =>
                statics.some((route) => route.routing_table === table && Address.canonical(route.prefix) === Address.canonical(prefix));
            const offered = Derive.offered(device, neighbor.export_policy ?? group?.export_policy);
            const announced = offered.length ? originated.filter((prefix) => Derive.isOffered(offered, prefix)) : originated;

            const missing = announced.filter((prefix) => !inTable(prefix));
            if (!missing.length) continue;

            const where = `routing.bgp.neighbors.${name}`;
            const route = (prefix: string) => `{ prefix: "${prefix}", blackhole: true, routing_table: "${table}" }`;
            const rule = `On RouterOS, a session announces only the routes of its table, and ${table} has no route`;

            if (missing.length === announced.length) {
                findings.push({
                    level: "error",
                    device: device.name,
                    message: `${where}: The session has no prefix to announce. ${rule} for the originated_prefixes. Add its routes to ${table} also, such as ${route(missing[0]!)} in routing.static_routes.`,
                });
                continue;
            }

            for (const prefix of missing) {
                findings.push({
                    level: "warning",
                    device: device.name,
                    message: `${where}: The session does not announce ${prefix}. ${rule} for this prefix. If its export must announce the prefix, add ${route(prefix)} to routing.static_routes.`,
                });
            }
        }

        return findings;
    }
}
