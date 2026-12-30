import { Derive } from "../../core/derive";
import type { Device, Port, VlanInterface } from "../../model";
import { VrpPolicies } from "./policies";

export class VrpRouterAdvertisement {
    private static readonly DEFAULT_MAX_INTERVAL_S = 600;

    private static readonly UNDONE_BY_KEYWORD = /^(ipv6 nd ra (?:Max-interval|router-lifetime)|ipv6 nd ra prefix [0-9A-F:]+\/\d+) /;

    static lines(settings: VlanInterface | Port): string[] {
        const ra = Derive.routerAdvertisement(settings);
        if (!ra) return [];

        const lines = ra.prefixes ? ["ipv6 nd ra prefix default no-advertise"] : [];
        for (const prefix of ra.prefixes ?? []) {
            const autoconfig = prefix.disable_autoconfiguration ? " no-autoconfig" : "";
            lines.push(
                `ipv6 nd ra prefix ${VrpPolicies.spell(prefix.prefix)} ${prefix.valid_lifetime} ${prefix.preferred_lifetime}${autoconfig}`
            );
        }

        if (ra.interval !== undefined && ra.interval !== VrpRouterAdvertisement.DEFAULT_MAX_INTERVAL_S)
            lines.push(`ipv6 nd ra Max-interval ${ra.interval}`);
        if (ra.lifetime !== undefined) lines.push(`ipv6 nd ra router-lifetime ${ra.lifetime}`);
        lines.push("ipv6 nd ra halt disable");
        if (ra.managed) lines.push("ipv6 nd autoconfig managed-address-flag");
        if (ra.other_config) lines.push("ipv6 nd autoconfig other-flag");

        return lines;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const { where: holder, kind, settings } of Derive.holders(device)) {
            const ra = Derive.routerAdvertisement(settings);
            if (!ra) continue;

            const where = `${holder}.ipv6_ra`;
            if (kind !== "vlan_interface" && kind !== "ethernet") {
                found.push(
                    `${where}: On VRP, Circuit writes router advertisements only on a VLAN interface or a routed port. Remove ipv6_ra.`
                );
                continue;
            }

            if (ra.dns_servers) found.push(`${where}.dns_servers: V200R005 announces no DNS servers (RDNSS). Remove dns_servers.`);
            if (ra.dns_search_list)
                found.push(`${where}.dns_search_list: V200R005 announces no search domains (DNSSL). Remove dns_search_list.`);
            (ra.prefixes ?? []).forEach((prefix, index) => {
                if (prefix.valid_lifetime === undefined || prefix.preferred_lifetime === undefined)
                    found.push(
                        `${where}.prefixes[${index}]: The switch announces a prefix with its two lifetimes. Write valid_lifetime and preferred_lifetime.`
                    );
            });
        }

        return found;
    }

    static undo(line: string): string | undefined {
        const keyword = VrpRouterAdvertisement.UNDONE_BY_KEYWORD.exec(line);
        return keyword ? `undo ${keyword[1]}` : undefined;
    }
}
