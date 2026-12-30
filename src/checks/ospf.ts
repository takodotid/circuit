import { Address } from "../core/address";
import { Derive } from "../core/derive";
import type { Device, Finding, Ospf, OspfArea, OspfInterface } from "../model";

type Report = (message: string) => void;

type Network = NonNullable<OspfInterface["network"]>;

export class OspfChecks {
    private static readonly BACKBONE = "0.0.0.0";
    private static readonly MAX_SUMMARY_COST = 16_777_214;
    private static readonly MAX_INTERVAL = 65_535;
    private static readonly HELLO_INTERVAL = 10;
    private static readonly DEAD_HELLOS = 4;
    private static readonly MAX_OCTET = 255;
    private static readonly DEFAULT_NETWORK: Network = "broadcast";
    private static readonly ELECTING: readonly Network[] = ["broadcast", "non-broadcast"];
    private static readonly UNICAST: readonly Network[] = ["non-broadcast", "point-to-multipoint"];

    static check(device: Device, report: Report): void {
        const ospf = device.routing?.ospf;
        if (!ospf) return;

        for (const [areaId, area] of Object.entries(ospf.areas)) {
            const where = `routing.ospf.areas.${areaId}`;
            if (!/^\d+\.\d+\.\d+\.\d+$/.test(areaId)) report(`routing.ospf.areas '${areaId}' is not a dotted area ID, such as 0.0.0.1.`);

            if (area.type && areaId === OspfChecks.BACKBONE)
                report(
                    `${where} has type ${area.type}, but the backbone cannot be a stub area or an NSSA (RFC 2328, RFC 3101). Remove type.`
                );
            for (const key of ["no_summaries", "stub_default_cost"] as const) {
                if (area[key] !== undefined && !area.type)
                    report(`${where} has ${key} without type, but only a stub area or an NSSA can have it. Write type, or remove ${key}.`);
            }
            if (area.stub_default_cost !== undefined && !OspfChecks.within(area.stub_default_cost, 1, OspfChecks.MAX_SUMMARY_COST))
                report(`${where}.stub_default_cost ${area.stub_default_cost} is not an integer from 1 to ${OspfChecks.MAX_SUMMARY_COST}.`);

            OspfChecks.ranges(device, ospf, areaId, area, report);
            OspfChecks.virtualLinks(device, ospf, areaId, area, report);
            for (const [name, settings] of Object.entries(area.interfaces))
                if (settings) OspfChecks.iface(device, ospf, `${where}.interfaces.${name}`, name, settings, report);
        }
    }

    static warnings(device: Device): Finding[] {
        const areas = device.routing?.ospf?.areas ?? {};
        const backbone =
            Object.values(areas[OspfChecks.BACKBONE]?.interfaces ?? {}).some(Boolean) ||
            Boolean(areas[OspfChecks.BACKBONE]?.virtual_links?.length);
        const warn = (message: string): Finding => ({ level: "warning", device: device.name, message });
        const found: Finding[] = [];

        for (const [areaId, area] of Object.entries(areas)) {
            const where = `routing.ospf.areas.${areaId}`;
            if (backbone && area.type && area.stub_default_cost === undefined && areaId !== OspfChecks.BACKBONE)
                found.push(
                    warn(
                        `${where} is ${area.type === "stub" ? "a stub area" : "an NSSA"} without stub_default_cost, and this device is its border router. RouterOS and Junos then announce no default route into the area. Other platforms announce one, with different costs. Write stub_default_cost, such as 10.`
                    )
                );

            for (const [name, settings] of Object.entries(area.interfaces)) {
                const hello = settings?.hello_interval;
                if (hello !== undefined && OspfChecks.isInterval(hello) && settings?.dead_interval === undefined)
                    found.push(
                        warn(
                            `${where}.interfaces.${name} has hello_interval without dead_interval. The default dead interval is different on each platform, and OSPF does not start between neighbors with different dead intervals. Write dead_interval, such as ${hello * OspfChecks.DEAD_HELLOS}.`
                        )
                    );
            }
        }

        return found;
    }

    private static within(value: number, min: number, max: number): boolean {
        return Number.isInteger(value) && value >= min && value <= max;
    }

    private static isInterval(seconds: number): boolean {
        return OspfChecks.within(seconds, 1, OspfChecks.MAX_INTERVAL);
    }

    private static ranges(device: Device, ospf: Ospf, areaId: string, area: OspfArea, report: Report): void {
        const ranges = area.ranges ?? [];
        if (!ranges.length) return;

        const where = `routing.ospf.areas.${areaId}`;
        const families = ospf.address_families ?? ["ipv4"];
        const seen = new Set<string>();
        ranges.forEach(({ prefix, advertise, cost }, index) => {
            if (cost !== undefined && !OspfChecks.within(cost, 0, OspfChecks.MAX_SUMMARY_COST))
                report(`${where}.ranges[${index}].cost ${cost} is not an integer from 0 to ${OspfChecks.MAX_SUMMARY_COST}.`);
            if (cost !== undefined && !advertise)
                report(`${where}.ranges[${index}].cost has no effect, because advertise is false. Remove cost.`);

            const at = `${where}.ranges[${index}].prefix`;
            if (!Address.isCidr(prefix)) {
                report(`${at}: '${prefix}' is not an address with a length, such as 10.1.0.0/16.`);
                return;
            }
            if (Address.prefixOf(prefix) !== Address.canonical(prefix))
                report(`${at} ${prefix} has bits after its length. Write ${Address.prefixOf(prefix)}.`);

            const family = Address.family(prefix);
            if (!families.includes(family))
                report(
                    `${at} ${prefix} is ${family}, but OSPF does not route this family. Add ${family} to routing.ospf.address_families, or remove the range.`
                );

            const network = Address.prefixOf(prefix);
            if (seen.has(network)) report(`${at}: ${prefix} is in ${where}.ranges two times. Remove one of them.`);
            seen.add(network);
        });

        if (OspfChecks.inAreas(ospf).length < 2)
            report(
                `${where}.ranges: ${device.name} is in only one area, thus it is not a border router and announces no summary. Remove ranges, or write them on the border router.`
            );
    }

    private static inAreas(ospf: Ospf): string[] {
        return Object.entries(ospf.areas)
            .filter(([, area]) => Object.values(area.interfaces).some(Boolean))
            .map(([areaId]) => areaId);
    }

    private static virtualLinks(device: Device, ospf: Ospf, areaId: string, area: OspfArea, report: Report): void {
        const links = area.virtual_links ?? [];
        if (!links.length) return;

        const where = `routing.ospf.areas.${areaId}.virtual_links`;
        if (areaId !== OspfChecks.BACKBONE) {
            report(`${where}: a virtual link is part of the backbone. Move it to routing.ospf.areas.${OspfChecks.BACKBONE}.`);
            return;
        }
        const inAreas = OspfChecks.inAreas(ospf);
        if (inAreas.length < 2)
            report(
                `${where}: ${device.name} is in only one area, thus it is not a border router. A virtual link connects two border routers. Remove virtual_links, or write them on a border router.`
            );
        const own = device.routing?.router_id;
        if (!own)
            report(
                `${where}: the far end must know the router ID of this device. Write routing.router_id, such as the address of the loopback.`
            );

        const seen = new Set<string>();
        links.forEach(({ transit_area_id: transit, router_id: far }, index) => {
            const at = `${where}[${index}]`;
            const transitArea = ospf.areas[transit];
            if (transit === OspfChecks.BACKBONE)
                report(
                    `${at}.transit_area_id: a virtual link cannot go through the backbone. Write the area that the two border routers are in.`
                );
            else if (!transitArea || !inAreas.includes(transit))
                report(
                    `${at}.transit_area_id ${transit}: ${device.name} has no interface in that area. Write an area of routing.ospf.areas in which the two border routers have interfaces.`
                );
            else if (transitArea.type)
                report(
                    `${at}.transit_area_id ${transit} is ${transitArea.type === "stub" ? "a stub area" : "an NSSA"}, but this type of area cannot have a virtual link (RFC 2328, RFC 3101). Write an area that has no type.`
                );

            if (!Address.isValid(far) || Address.family(far) !== "ipv4")
                report(`${at}.router_id: '${far}' is not an IPv4 address. Write the router ID of the far border router.`);
            else if (far === own)
                report(`${at}.router_id ${far} is the router ID of ${device.name}. Write the router ID of the far border router.`);

            const link = `${transit} ${far}`;
            if (seen.has(link))
                report(`${at}: the virtual link through ${transit} to ${far} is in ${where} two times. Remove one of them.`);
            seen.add(link);
        });
    }

    private static iface(device: Device, ospf: Ospf, at: string, name: string, settings: OspfInterface, report: Report): void {
        const vrf = Derive.settings(device, name)?.vrf;
        if (vrf && !ospf.vrf)
            report(`${at}: ${name} is in VRF ${vrf}, but OSPF is in the main routing table. Write vrf: "${vrf}" in routing.ospf.`);
        if (ospf.vrf && vrf !== ospf.vrf)
            report(
                `${at}: ${name} is in ${vrf ? `VRF ${vrf}` : "the main routing table"}, but OSPF is in VRF ${ospf.vrf}. Write vrf: "${ospf.vrf}" on ${name}, or remove ${name} from the area.`
            );

        for (const key of ["hello_interval", "dead_interval"] as const) {
            const seconds = settings[key];
            if (seconds !== undefined && !OspfChecks.isInterval(seconds))
                report(`${at}.${key} ${seconds} is not an integer from 1 to ${OspfChecks.MAX_INTERVAL}, in seconds.`);
        }

        const hello = settings.hello_interval ?? OspfChecks.HELLO_INTERVAL;
        const dead = settings.dead_interval;
        if (dead !== undefined && OspfChecks.isInterval(hello) && dead <= hello)
            report(
                `${at}.dead_interval ${dead} is not more than hello_interval ${hello}, thus the device loses the neighbor between two hellos. Write ${hello * OspfChecks.DEAD_HELLOS}, which is four times hello_interval.`
            );

        const authentication = settings.authentication;
        if (authentication && !OspfChecks.within(authentication.key_id, 0, OspfChecks.MAX_OCTET))
            report(`${at}.authentication.key_id ${authentication.key_id} is not an integer from 0 to ${OspfChecks.MAX_OCTET}.`);
        if (authentication && ospf.address_families?.includes("ipv6"))
            report(
                `${at}.authentication is only for OSPFv2, because each platform signs OSPFv3 differently. Remove authentication, or remove ipv6 from routing.ospf.address_families.`
            );

        const network = settings.network ?? OspfChecks.DEFAULT_NETWORK;
        const priority = settings.priority;
        if (priority !== undefined && !OspfChecks.within(priority, 0, OspfChecks.MAX_OCTET))
            report(`${at}.priority ${priority} is not an integer from 0 to ${OspfChecks.MAX_OCTET}.`);
        if (priority !== undefined && !OspfChecks.ELECTING.includes(network))
            report(`${at}.priority has no effect, because a ${network} link has no designated router. Remove priority.`);

        OspfChecks.neighbors(device, ospf, at, name, settings, report);
    }

    private static neighbors(device: Device, ospf: Ospf, at: string, name: string, settings: OspfInterface, report: Report): void {
        const network = settings.network ?? OspfChecks.DEFAULT_NETWORK;
        const neighbors = settings.neighbors ?? [];
        const unicast = OspfChecks.UNICAST.includes(network);

        if (network === "non-broadcast" && !neighbors.length)
            report(
                `${at}: a non-broadcast link has no multicast, thus the device cannot find its neighbors automatically. Write the address of each neighbor in neighbors.`
            );
        if (!unicast && settings.neighbors)
            report(
                `${at}.neighbors: the device finds the neighbors on a ${network} link by multicast. Remove neighbors, or write network: "non-broadcast" or "point-to-multipoint".`
            );
        if (unicast && ospf.address_families?.includes("ipv6"))
            report(
                `${at}.network ${network} is only for OSPFv2 in Circuit. Write a different network, or remove ipv6 from routing.ospf.address_families.`
            );

        const addresses = (Derive.settings(device, name)?.addresses ?? []).map((entry) =>
            typeof entry === "string" ? entry : entry.address
        );
        const networks = addresses.filter((address) => Address.isCidr(address) && Address.family(address) === "ipv4");
        const seen = new Set<string>();
        neighbors.forEach((neighbor, index) => {
            const where = `${at}.neighbors[${index}]`;
            if (!Address.isValid(neighbor) || Address.family(neighbor) !== "ipv4") {
                report(`${where}: '${neighbor}' is not an IPv4 address.`);
                return;
            }
            if (networks.some((address) => Address.host(address) === neighbor))
                report(`${where} ${neighbor} is the address of ${name}. Write the address of the neighbor.`);
            else if (!networks.some((address) => Address.contains(address, neighbor)))
                report(`${where} ${neighbor} is not in an IPv4 network of ${name}. Write the address of the neighbor on this link.`);
            if (seen.has(neighbor)) report(`${where}: ${neighbor} is in neighbors two times. Remove one of them.`);
            seen.add(neighbor);
        });
    }
}
