import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Utils } from "../../core/utils";
import type { Device, Family, RoutingRule } from "../../model";
import { JunosBgp } from "./bgp";
import type { JunosNames } from "./names";
import { JunosStatements } from "./statements";

type Arrival = { name: string; unit: string };

export class JunosPolicyRouting {
    private static readonly FILTER = { ipv4: "circuit-policy-routing", ipv6: "circuit-policy-routing-v6" } as const;

    private static readonly RIB_GROUP = { ipv4: "circuit-tables", ipv6: "circuit-tables-v6" } as const;

    private static readonly FAMILY = { ipv4: "inet", ipv6: "inet6" } as const;

    private static readonly MAIN_TABLE = { ipv4: "inet.0", ipv6: "inet6.0" } as const;

    private static readonly DEFAULT_ROUTE = { ipv4: "0.0.0.0/0", ipv6: "::/0" } as const;

    private static readonly FAMILIES = ["ipv4", "ipv6"] as const;

    private static readonly ROUTED_KINDS = new Set(["ethernet", "lag", "vlan_interface", "gre"]);

    static render(out: JunosStatements, device: Device, names: JunosNames): void {
        const tables = Object.entries(device.routing?.tables ?? {});

        for (const [name, table] of tables) {
            out.set(`routing-instances ${name} instance-type virtual-router`);
            if (table?.description) out.set(`routing-instances ${name} description`, JunosStatements.quote(table.description));
        }

        for (const family of JunosPolicyRouting.FAMILIES) {
            if (!tables.length) break;

            const group = `routing-options rib-groups ${JunosPolicyRouting.RIB_GROUP[family]} import-rib`;
            out.set(group, JunosPolicyRouting.MAIN_TABLE[family]);
            for (const [name] of tables) out.set(group, `${name}.${JunosPolicyRouting.MAIN_TABLE[family]}`);
            out.set(
                `routing-options interface-routes rib-group ${JunosPolicyRouting.FAMILY[family]}`,
                JunosPolicyRouting.RIB_GROUP[family]
            );

            for (const table of JunosPolicyRouting.fallingBack(device, family))
                out.set(
                    `${JunosBgp.options(family, table)} static route ${JunosPolicyRouting.DEFAULT_ROUTE[family]} next-table`,
                    JunosPolicyRouting.MAIN_TABLE[family]
                );
        }

        for (const family of JunosPolicyRouting.FAMILIES) JunosPolicyRouting.filters(out, device, names, family);
    }

    private static filters(out: JunosStatements, device: Device, names: JunosNames, family: Family): void {
        const rules = device.routing?.policy_routing ?? [];
        if (!rules.length) return;

        for (const { name, unit } of JunosPolicyRouting.arrivals(device, names, family)) {
            const own = rules.some((rule) => rule.match?.in_interface === name);
            const filterName = own
                ? `${JunosPolicyRouting.FILTER[family]}-${unit.replace(/[/.]/g, "-")}`
                : JunosPolicyRouting.FILTER[family];
            const filter = `firewall family ${JunosPolicyRouting.FAMILY[family]} filter ${filterName}`;

            const written = rules
                .map((rule, index) => {
                    const at = rule.match?.in_interface;
                    if (at !== undefined && at !== name) return false;
                    return JunosPolicyRouting.term(out, filter, family, rule, index);
                })
                .some(Boolean);
            if (!written) continue;

            out.set(filter, "term circuit-default then accept");
            out.set(`interfaces ${unit.replace(".", " unit ")} family ${JunosPolicyRouting.FAMILY[family]} filter input`, filterName);
        }
    }

    private static term(out: JunosStatements, filter: string, family: Family, rule: RoutingRule, index: number): boolean {
        const match = rule.match ?? {};
        if (!JunosPolicyRouting.ofFamily(rule, family)) return false;

        const label = `${index + 1}`;
        const term = `${filter} term ${JunosStatements.quote(rule.description ? `${label} ${rule.description}` : label)}`;

        if (match.src) out.set(term, "from source-address", Address.canonical(match.src));
        if (match.dst) out.set(term, "from destination-address", Address.canonical(match.dst));

        const table = Utils.otherTable(rule.routing_table);
        if (table) out.set(term, "then routing-instance", table);
        else out.set(term, "then accept");
        return true;
    }

    private static arrivals(device: Device, names: JunosNames, family: Family): Arrival[] {
        return Derive.holders(device).flatMap(({ kind, name, settings }) => {
            if (!JunosPolicyRouting.ROUTED_KINDS.has(kind) || settings.vrf) return [];
            if (kind === "ethernet" && names.port(name).startsWith("em")) return [];

            const addresses = (settings.addresses ?? []).map((entry) => (typeof entry === "string" ? entry : entry.address));
            return addresses.some((address) => Address.family(address) === family) ? [{ name, unit: names.unit(name) }] : [];
        });
    }

    private static ofFamily(rule: RoutingRule, family: Family): boolean {
        const prefixes = [rule.match?.src, rule.match?.dst].filter((prefix) => prefix !== undefined);
        return prefixes.every((prefix) => Address.family(Address.host(prefix)) === family);
    }

    private static fallingBack(device: Device, family: Family): Set<string> {
        const rules = (device.routing?.policy_routing ?? []).filter(
            (rule) => rule.fallback === "main" && JunosPolicyRouting.ofFamily(rule, family)
        );
        return new Set(rules.flatMap((rule) => Utils.otherTable(rule.routing_table) ?? []));
    }

    static unsupported(device: Device, names: JunosNames): string[] {
        const found: string[] = [];
        const routing = device.routing;
        const bgp = routing?.bgp;
        const notBuilt =
            "Circuit does not build this on Junos. A session of the main routing instance puts its routes in a different table only through a RIB group, and this was not tested.";

        for (const [name, group] of Object.entries(bgp?.neighbor_groups ?? {}))
            if (Utils.otherTable(group?.routing_table)) found.push(`routing.bgp.neighbor_groups.${name}.routing_table: ${notBuilt}`);
        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {}))
            if (Utils.otherTable(neighbor?.routing_table)) found.push(`routing.bgp.neighbors.${name}.routing_table: ${notBuilt}`);

        const rules = routing?.policy_routing ?? [];
        const arriving = new Set(
            JunosPolicyRouting.FAMILIES.flatMap((family) => JunosPolicyRouting.arrivals(device, names, family).map(({ name }) => name))
        );
        const fallbacks = new Map<string, { fallback: string; index: number }>();

        rules.forEach((rule, index) => {
            const where = `routing.policy_routing[${index}]`;
            const at = rule.match?.in_interface;
            if (at !== undefined && !arriving.has(at))
                found.push(
                    `${where}.match.in_interface ${at}: This interface gets no routed packets of the main routing table. Write a VLAN interface, a tunnel, or a port or LAG that routes. It must have an address and be in the main routing table.`
                );

            const table = Utils.otherTable(rule.routing_table);
            if (!table) return;
            const fallback = rule.fallback ?? "none";
            const first = fallbacks.get(table);
            if (first && first.fallback !== fallback)
                found.push(
                    `${where}.fallback ${fallback}: The rule routing.policy_routing[${first.index}] to table ${table} has a different fallback. Junos has one fallback for each table. Write the same fallback in each rule to that table.`
                );
            if (!first) fallbacks.set(table, { fallback, index });
        });

        for (const family of JunosPolicyRouting.FAMILIES)
            for (const route of routing?.static_routes ?? [])
                if (
                    JunosPolicyRouting.fallingBack(device, family).has(route.routing_table ?? "main") &&
                    Address.split(route.prefix).len === 0 &&
                    Address.family(Address.split(route.prefix).addr) === family
                )
                    found.push(
                        `routing.static_routes ${route.prefix} in table ${route.routing_table}: The rules of the table fall back to \`main\`, and Junos uses the default route of the table for this. Remove the route or the fallback.`
                    );

        if (rules.length && device.qos?.marking?.length)
            found.push(
                "routing.policy_routing together with qos.marking: An interface accepts one input filter of each family, and each of the two uses it. Write only one of them."
            );
        if (rules.length)
            for (const [name, port] of Derive.ports(device))
                if (port.ingress_acl && arriving.has(name))
                    found.push(
                        `interfaces.ethernet.${name}.ingress_acl: The device also has routing.policy_routing, and a port that routes accepts one filter of each family. Write only one of them.`
                    );

        return found;
    }

    static experimental(device: Device): string[] {
        const routing = device.routing;
        const found = Object.keys(routing?.tables ?? {}).map((name) => `routing.tables.${name}`);
        if (routing?.policy_routing?.length) found.push("routing.policy_routing");
        for (const route of routing?.static_routes ?? [])
            if (Utils.otherTable(route.routing_table)) found.push(`routing.static_routes ${route.prefix} routing_table`);
        return found;
    }
}
