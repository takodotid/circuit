import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import type { Device, Neighbor, NeighborSettings, RouteRule } from "../../model";
import type { Group } from "../line-diff";
import { RaisecomRosIsis } from "./isis";
import { RaisecomRosPolicies } from "./policies";

export class RaisecomRosBgp {
    private static readonly MAX_HOPS = 255;

    static readonly KEEPALIVE_MAX = 21845;
    static readonly HOLD_MAX = 65535;

    private static readonly NEIGHBOR = /^neighbor (\S+) /;

    static readonly HEADER = /^router bgp \d+$/;

    private static readonly ROUTE_MAP = /^route-map (\S+) (?:permit|deny) (\d+)$/;

    private static readonly LIST = /^(ip prefix-list \S+|ip community-list standard \S+|ip as-path access-list \d+) /;

    static lines(device: Device): string[] {
        const bgp = device.routing?.bgp;
        const lists = RaisecomRosPolicies.lines(device, RaisecomRosBgp.policies(device));
        return bgp?.asn === undefined ? lists : [...lists, ...RaisecomRosBgp.block(device, RaisecomRosBgp.neighbors(device))];
    }

    static policies(device: Device): string[] {
        const used = new Set(RaisecomRosIsis.policies(device));
        for (const neighbor of RaisecomRosBgp.neighbors(device)) {
            const settings = RaisecomRosBgp.settingsOf(device, neighbor);
            used.add(settings.import_policy ?? RaisecomRosPolicies.REJECT_ALL);
            used.add(settings.export_policy ?? RaisecomRosPolicies.REJECT_ALL);
        }
        return [...used].sort();
    }

    private static neighbors(device: Device): Neighbor[] {
        return Object.values(device.routing?.bgp?.neighbors ?? {}).flatMap((neighbor) => (neighbor ? [neighbor] : []));
    }

    static experimental(device: Device): string[] {
        const found = device.routing?.bgp ? ["routing.bgp"] : [];
        for (const name of Object.keys(device.routing?.policies ?? {})) found.push(`routing.policies.${name}`);
        return found;
    }

    static settingsOf(device: Device, neighbor: Neighbor): NeighborSettings {
        const group = neighbor.neighbor_group ? device.routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
        return { ...group, ...neighbor };
    }

    private static block(device: Device, neighbors: Neighbor[]): string[] {
        const bgp = device.routing!.bgp!;
        const routerId = device.routing?.router_id;
        const lines = [`router bgp ${bgp.asn}`];

        if (routerId) lines.push(` bgp router-id ${routerId}`);
        if (bgp.cluster_id) lines.push(` bgp cluster-id ${bgp.cluster_id}`);

        for (const prefix of bgp.originated_prefixes ?? []) {
            const { addr, len } = Address.split(prefix);
            lines.push(` network ${addr} ${Address.netmask(len)}`);
        }
        for (const aggregate of bgp.aggregates ?? []) {
            const { addr, len } = Address.split(aggregate.prefix);
            lines.push(` aggregate-address ${addr} ${Address.netmask(len)}${aggregate.summary_only ? " summary-only" : ""}`);
        }

        for (const neighbor of neighbors) lines.push(...RaisecomRosBgp.session(device, neighbor).map((line) => ` ${line}`));
        return [...lines, "!"];
    }

    private static session(device: Device, neighbor: Neighbor): string[] {
        const settings = RaisecomRosBgp.settingsOf(device, neighbor);
        const peer = `neighbor ${neighbor.address}`;
        const lines = [`${peer} remote-as ${settings.remote_as}`];

        if (settings.description) lines.push(`${peer} description ${settings.description}`);
        if (settings.password) lines.push(`${peer} password ${Secrets.marker(settings.password)}`);
        if (settings.multihop && settings.remote_as !== device.routing?.bgp?.asn)
            lines.push(`${peer} ebgp-multihop ${RaisecomRosBgp.MAX_HOPS}`);
        if (settings.local_address) lines.push(`${peer} update-source ${Address.host(settings.local_address)}`);
        if (settings.keepalive !== undefined && settings.hold_time !== undefined)
            lines.push(`${peer} timers ${settings.keepalive} ${settings.hold_time}`);
        if (settings.bfd) lines.push(`${peer} fall-over bfd`);
        if (settings.send_default_route) lines.push(`${peer} default-originate`);
        if (settings.route_reflector_client) lines.push(`${peer} route-reflector-client`);

        lines.push(
            `${peer} send-community standard`,
            `${peer} route-map ${settings.import_policy ?? RaisecomRosPolicies.REJECT_ALL} in`,
            `${peer} route-map ${settings.export_policy ?? RaisecomRosPolicies.REJECT_ALL} out`
        );
        return lines;
    }

    static head(line: string): string | undefined {
        const routeMap = /^neighbor \S+ route-map \S+ (in|out)$/.exec(line);
        if (routeMap) return line.replace(/ route-map \S+ /, " route-map ");

        const setting = /^neighbor \S+ (?:description|password|timers) /.exec(line);
        if (setting) return setting[0].trimEnd();

        const aggregate = /^aggregate-address \S+ \S+/.exec(line);
        if (aggregate) return aggregate[0];

        const prefixEntry = /^ip prefix-list \S+ seq \d+/.exec(line);
        if (prefixEntry) return prefixEntry[0];
        if (/^(ip community-list|ip as-path access-list|network|neighbor \S+ remote-as) /.test(line)) return line;

        return /^(match community|set community|set comm-list|set as-path prepend) /.exec(line)?.[1];
    }

    static undo(line: string, path: readonly string[]): string | undefined {
        const neighbor = /^neighbor (\S+) remote-as /.exec(line);
        if (neighbor) return `no neighbor ${neighbor[1]}`;

        const keyword = /^(neighbor \S+ (?:description|password|ebgp-multihop|update-source|timers)|bgp router-id|bgp cluster-id) /.exec(
            line
        );
        if (keyword) return `no ${keyword[1]}`;

        const routeMap = /^(neighbor \S+ route-map) \S+ (in|out)$/.exec(line);
        if (routeMap) return `no ${routeMap[1]} ${routeMap[2]}`;

        const aggregate = /^aggregate-address \S+ \S+/.exec(line);
        if (aggregate) return `no ${aggregate[0]}`;

        if (path[0]?.startsWith("route-map ")) {
            const kind =
                /^(description|call|match (?:ip address prefix-list|community|as-path)|set (?:local-preference|metric|ip next-hop|as-path prepend|comm-list|community))\b/.exec(
                    line
                );
            if (kind) return `no ${kind[1]}`;
        }

        return undefined;
    }

    static order(groups: Group[], desired: string): string[] {
        RaisecomRosBgp.renewNeighbors(groups, desired);

        const top = groups.find((group) => group.path.length === 0);
        if (!top) return [];

        const unfetched = desired
            .split("\n")
            .filter((line) => line.startsWith(RaisecomRosPolicies.UNFETCHED))
            .map((line) => `ip prefix-list ${line.slice(RaisecomRosPolicies.UNFETCHED.length)} `);
        top.remove = top.remove.filter((line) => !unfetched.some((prefix) => line.startsWith(prefix)));

        const entries = new Set(desired.split("\n").flatMap((line) => RaisecomRosBgp.entryKey(line) ?? []));
        const lists = new Set(desired.split("\n").flatMap((line) => RaisecomRosBgp.LIST.exec(line)?.[1] ?? []));

        const processes = top.remove.filter((line) => RaisecomRosBgp.HEADER.test(line));
        const routeMaps = top.remove.filter((line) => RaisecomRosBgp.ROUTE_MAP.test(line) && !entries.has(RaisecomRosBgp.entryKey(line)!));
        const goneLists = top.remove.filter((line) => {
            const list = RaisecomRosBgp.LIST.exec(line)?.[1];
            return list !== undefined && !lists.has(list);
        });
        const late = [...processes, ...routeMaps, ...goneLists];
        top.remove = top.remove.filter((line) => !late.includes(line));

        const listNames = [...new Set(goneLists.map((line) => RaisecomRosBgp.LIST.exec(line)![1]!))];
        return [...processes, ...routeMaps, ...listNames];
    }

    private static entryKey(line: string): string | undefined {
        const entry = RaisecomRosBgp.ROUTE_MAP.exec(line);
        return entry ? `${entry[1]} ${entry[2]}` : undefined;
    }

    private static renewNeighbors(groups: Group[], desired: string): void {
        const block = groups.find((group) => group.path.length === 1 && RaisecomRosBgp.HEADER.test(group.path[0]!));
        if (!block) return;

        const gone = new Set(block.remove.flatMap((line) => /^neighbor (\S+) remote-as /.exec(line)?.[1] ?? []));
        if (!gone.size) return;

        const ofGone = (line: string) => gone.has(RaisecomRosBgp.NEIGHBOR.exec(line)?.[1] ?? "");
        const renewed = desired
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => ofGone(line));

        block.remove = block.remove.filter((line) => !ofGone(line) || / remote-as /.test(line));
        block.add = [...block.add.filter((line) => !ofGone(line)), ...renewed];
    }

    static unsupported(device: Device): string[] {
        const bgp = device.routing?.bgp;
        const found: string[] = [];
        const none = "ROS 6.5.2 does not have this. Remove it.";

        if (bgp && bgp.asn === undefined)
            found.push("routing.bgp.asn: The AS number of the device is missing. Write it in this file or in circuit.ts.");
        if (bgp?.confederation) found.push(`routing.bgp.confederation: ${none}`);
        const routerId = device.routing?.router_id;
        if (bgp && routerId && Address.family(routerId) === "ipv6")
            found.push("routing.router_id, IPv6: BGP accepts only an IPv4 router ID. Write an IPv4 address.");

        for (const prefix of bgp?.originated_prefixes ?? [])
            if (Address.family(Address.host(prefix)) === "ipv6")
                found.push(`routing.bgp.originated_prefixes ${prefix}: BGP is only for IPv4 on this platform. Remove this prefix.`);
        (bgp?.aggregates ?? []).forEach((aggregate, index) => {
            if (Address.family(Address.host(aggregate.prefix)) === "ipv6")
                found.push(`routing.bgp.aggregates[${index}]: BGP is only for IPv4 on this platform. Remove this aggregate.`);
        });

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {}))
            if (neighbor) found.push(...RaisecomRosBgp.neighborGaps(device, `routing.bgp.neighbors.${name}`, neighbor));

        for (const [name, rules] of Object.entries(device.routing?.policies ?? {})) {
            (rules ?? []).forEach((rule, index) => {
                const where = `routing.policies.${name}[${index}]`;
                if ("communities" in rule && rule.communities !== undefined)
                    found.push(`${where}.communities: Circuit does not build this rule on Raisecom ROS at this time. Remove this rule.`);
                if (RaisecomRosPolicies.isRouteRule(rule)) found.push(...RaisecomRosBgp.ruleGaps(device, where, rule));
            });
        }

        return [...new Set([...found, ...RaisecomRosBgp.nameGaps(device)])];
    }

    private static nameGaps(device: Device): string[] {
        const found: string[] = [];
        const { NAME_MAX, DESCRIPTION_MAX, AS_PATH_LISTS } = RaisecomRosPolicies;
        const policies = RaisecomRosBgp.policies(device);

        for (const name of policies)
            if (name.length > NAME_MAX)
                found.push(
                    `routing.policies.${name}: The switch rejects this name, because a route-map has a maximum of ${NAME_MAX} characters in its name. Write a shorter name.`
                );

        for (const [name, set] of Object.entries(device.routing?.prefix_sets ?? {}))
            if (set && RaisecomRosPolicies.holdsIpv4(set) && name.length > NAME_MAX)
                found.push(
                    `routing.prefix_sets.${name}: The switch rejects this name, because a prefix list has a maximum of ${NAME_MAX} characters in its name. Write a shorter name.`
                );

        for (const [name, rules] of Object.entries(device.routing?.policies ?? {}))
            (rules ?? []).forEach((rule, index) => {
                if ("description" in rule && rule.description && rule.description.length > DESCRIPTION_MAX)
                    found.push(
                        `routing.policies.${name}[${index}].description: The switch accepts a maximum of ${DESCRIPTION_MAX} characters. Write a shorter description.`
                    );
            });

        const lists = RaisecomRosPolicies.asPathLists(device, policies);
        if (lists > AS_PATH_LISTS.max)
            found.push(
                `routing.policies, ${lists} different AS matches: The switch has a maximum of ${AS_PATH_LISTS.max} AS path lists. Remove the others.`
            );

        return found;
    }

    private static neighborGaps(device: Device, where: string, neighbor: Neighbor): string[] {
        const settings = RaisecomRosBgp.settingsOf(device, neighbor);
        const found: string[] = [];
        const none = "ROS 6.5.2 does not have this. Remove it.";

        if (Address.family(neighbor.address) === "ipv6")
            found.push(`${where}.address, IPv6: BGP is only for IPv4 on this platform. Write an IPv4 address.`);
        if ((settings.address_families ?? ["ipv4"]).some((family) => family !== "ipv4"))
            found.push(`${where}.address_families: BGP is only for IPv4 on this platform. Write only ipv4.`);
        if (settings.role) found.push(`${where}.role: ${none}`);
        if (settings.ttl_security) found.push(`${where}.ttl_security: ${none}`);
        if (settings.passive) found.push(`${where}.passive: ${none}`);
        if (settings.max_prefixes !== undefined) found.push(`${where}.max_prefixes: ${none}`);
        if (settings.graceful_restart)
            found.push(
                `${where}.graceful_restart: ROS 6.5.2 sets only the timers of graceful restart, and no command enables it. Remove graceful_restart.`
            );
        if (settings.vrf) found.push(`${where}.vrf: Circuit does not build BGP in a VRF on Raisecom ROS at this time. Remove vrf.`);
        if (settings.routing_table && settings.routing_table !== "main")
            found.push(`${where}.routing_table: BGP runs only in the main routing table on this platform. Remove routing_table.`);
        if (settings.local_address && Address.family(Address.host(settings.local_address)) === "ipv6")
            found.push(`${where}.local_address, IPv6: BGP is only for IPv4 on this platform. Write an IPv4 address.`);
        if (settings.route_reflector_client && settings.remote_as !== device.routing?.bgp?.asn)
            found.push(`${where}.route_reflector_client: This field is only for iBGP neighbors. Remove route_reflector_client.`);

        const { hold_time: hold, keepalive } = settings;
        if ((hold === undefined) !== (keepalive === undefined))
            found.push(
                `${where}.${hold === undefined ? "keepalive" : "hold_time"}: The switch sets hold_time and keepalive together. Write both of them.`
            );
        if (keepalive !== undefined && keepalive > RaisecomRosBgp.KEEPALIVE_MAX)
            found.push(
                `${where}.keepalive ${keepalive}: The switch accepts 0 to ${RaisecomRosBgp.KEEPALIVE_MAX}. Write a value in this range.`
            );
        if (hold !== undefined && hold > RaisecomRosBgp.HOLD_MAX)
            found.push(`${where}.hold_time ${hold}: The switch accepts 0 to ${RaisecomRosBgp.HOLD_MAX}. Write a value in this range.`);

        return found;
    }

    private static ruleGaps(device: Device, where: string, rule: RouteRule): string[] {
        const found: string[] = [];
        const match = rule.if ?? {};
        const set = rule.set ?? {};
        const noLarge = "ROS 6.5.2 has no large communities. Remove this field.";
        const ipv4 = "BGP is only for IPv4 on this platform.";

        if (rule.then === undefined)
            found.push(
                `${where}, a rule without then: A route-map on this platform has no continue, thus a route stops at the first entry that it matches. Write then: "accept" or then: "reject".`
            );

        const prefixes = RaisecomRosPolicies.prefixConditions(match);
        if (prefixes.length > 1)
            found.push(
                `${where}.if.${prefixes[1]} with ${prefixes[0]}: An entry of a route-map matches one prefix list. Write only one of them.`
            );
        if (match.family === "ipv6") found.push(`${where}.if.family ipv6: ${ipv4} Remove this rule.`);
        if (match.prefix && Address.family(Address.host(match.prefix)) === "ipv6")
            found.push(`${where}.if.prefix ${match.prefix}: ${ipv4} Remove this rule.`);
        const prefixSet = match.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
        if (prefixSet && !RaisecomRosPolicies.holdsIpv4(prefixSet))
            found.push(`${where}.if.prefix_set ${match.prefix_set}: The set contains no IPv4 prefix. ${ipv4} Remove this rule.`);

        const fields = RaisecomRosPolicies.AS_FIELDS.filter((field) => match[field] !== undefined);
        if (fields.length > 1)
            found.push(
                `${where}.if.${fields[1]} with ${fields[0]}: An entry of a route-map matches one AS path list. Write each match in a different rule.`
            );
        if (match.as_path_length)
            found.push(`${where}.if.as_path_length: Circuit does not build this on Raisecom ROS at this time. Remove as_path_length.`);
        if (match.rpki) found.push(`${where}.if.rpki: Raisecom ROS does not have routing.rpki. Remove rpki.`);
        if (match.large_community) found.push(`${where}.if.large_community: ${noLarge}`);
        if ([match.standard_community ?? []].flat().some((value) => value.includes("*")))
            found.push(
                `${where}.if.standard_community with *: Circuit accepts only full communities on Raisecom ROS at this time. Write each community in full.`
            );

        for (const key of ["large_communities", "add_large_communities", "remove_large_communities"] as const)
            if (set[key]) found.push(`${where}.set.${key}: ${noLarge}`);
        if (!set.standard_communities && set.remove_standard_communities?.some((value) => value.includes("*")))
            found.push(
                `${where}.set.remove_standard_communities with *: Circuit accepts only full communities on Raisecom ROS at this time. Write each community in full.`
            );
        if (set.preferred_source)
            found.push(
                `${where}.set.preferred_source: BGP on this platform cannot set the source address of a route. Remove preferred_source.`
            );
        if (set.blackhole)
            found.push(`${where}.set.blackhole: Circuit does not build this on Raisecom ROS at this time. Remove blackhole.`);
        if (set.next_hop && Address.family(set.next_hop) === "ipv6")
            found.push(`${where}.set.next_hop, IPv6: ${ipv4} Write an IPv4 address.`);
        if (set.prepend !== undefined && device.routing?.bgp?.asn === undefined)
            found.push(`${where}.set.prepend without routing.bgp.asn: Circuit has no AS number to prepend. Write routing.bgp.asn.`);

        return found;
    }
}
