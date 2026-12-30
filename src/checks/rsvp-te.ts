import { Address } from "../core/address";
import { Derive } from "../core/derive";
import type { Device, RsvpTe, RsvpTeTunnel, TunnelPath } from "../model";
import { RateLimitChecks } from "./rate-limit";

type Report = (message: string) => void;

export class RsvpTeChecks {
    private static readonly ADMIN_GROUP_BITS = 32;

    private static readonly LOWEST_PRIORITY = 7;

    static check(device: Device, report: Report): void {
        RsvpTeChecks.ospf(device, report);

        const rsvpTe = device.routing?.mpls?.rsvp_te;
        if (!rsvpTe) return;

        RsvpTeChecks.adminGroups(rsvpTe, report);
        RsvpTeChecks.interfaces(device, rsvpTe, report);
        const tunnels = Object.entries(rsvpTe.tunnels ?? {});
        for (const [name, tunnel] of tunnels) RsvpTeChecks.tunnel(device, `routing.mpls.rsvp_te.tunnels.${name}`, tunnel, report);
        RsvpTeChecks.pathNames(tunnels, report);
    }

    static teAreas(device: Device): string[] {
        return Object.entries(device.routing?.ospf?.areas ?? {}).flatMap(([id, area]) => (area.traffic_engineering ? [id] : []));
    }

    private static ospf(device: Device, report: Report): void {
        const ospf = device.routing?.ospf;
        for (const id of RsvpTeChecks.teAreas(device)) {
            const at = `routing.ospf.areas.${id}.traffic_engineering`;
            if (!(ospf?.address_families ?? ["ipv4"]).includes("ipv4"))
                report(
                    `${at} is a function of OSPFv2 (RFC 3630), but routing.ospf.address_families has no ipv4. Add ipv4 there, or remove traffic_engineering.`
                );
            if (ospf?.vrf) report(`${at} is in VRF ${ospf.vrf}, but MPLS runs in the main routing table. Remove it.`);
        }
    }

    private static adminGroups(rsvpTe: RsvpTe, report: Report): void {
        const byBit = new Map<number, string>();
        for (const [name, bit] of Object.entries(rsvpTe.admin_groups ?? {})) {
            const at = `routing.mpls.rsvp_te.admin_groups.${name}`;
            const value: unknown = bit;
            if (!(typeof value === "number" && Number.isInteger(value) && value >= 0 && value < RsvpTeChecks.ADMIN_GROUP_BITS)) {
                report(`${at} ${JSON.stringify(value)} is not a bit from 0 to 31 (RFC 3630). Write one of these numbers.`);
                continue;
            }
            const other = byBit.get(value);
            if (other) report(`${at} is bit ${value}, and admin group ${other} has the same bit. Give each group a different bit.`);
            else byBit.set(value, name);
        }
    }

    private static interfaces(device: Device, rsvpTe: RsvpTe, report: Report): void {
        const names = Object.keys(rsvpTe.interfaces);
        if (!names.length) report("routing.mpls.rsvp_te.interfaces is empty. Write the links to other routers.");

        for (const name of names) {
            const at = `routing.mpls.rsvp_te.interfaces.${name}`;
            const bandwidth: unknown = rsvpTe.interfaces[name]?.bandwidth;
            RateLimitChecks.rate(`${at}.bandwidth`, bandwidth, report);

            const settings = Derive.settings(device, name);
            if (!settings) continue;
            if (device.interfaces?.loopback?.[name]) report(`${at} is a loopback, but RSVP-TE runs on links to other routers. Remove it.`);
            else if (!Derive.hasFamily(settings, "ipv4"))
                report(`${at} has no IPv4 address, but RSVP-TE must have one. Give the interface an IPv4 address, or remove it.`);
            const vrf = "vrf" in settings ? settings.vrf : undefined;
            if (vrf) report(`${at} is in VRF ${vrf}, but MPLS runs in the main routing table. Remove it.`);
        }
    }

    private static tunnel(device: Device, at: string, tunnel: RsvpTeTunnel, report: Report): void {
        const lsrId = device.routing?.mpls?.ldp.lsr_id;
        const { destination, bandwidth } = tunnel;
        if (!Address.isValid(destination) || Address.family(destination) !== "ipv4")
            report(
                `${at}.destination ${destination} is not an IPv4 address. Write the LSR ID of the router at the end of the tunnel, such as 192.0.2.2.`
            );
        else if (destination === lsrId)
            report(`${at}.destination ${destination} is the LSR ID of this router. Write the LSR ID of the far router.`);

        if (bandwidth !== undefined) RateLimitChecks.rate(`${at}.bandwidth`, bandwidth, report);

        RsvpTeChecks.path(device, at, tunnel, report);
        for (const [name, path] of Object.entries(tunnel.secondary_paths ?? {}))
            RsvpTeChecks.path(device, `${at}.secondary_paths.${name}`, path, report);

        RsvpTeChecks.priorities(at, tunnel, report);
    }

    private static path(device: Device, at: string, tunnel: TunnelPath, report: Report): void {
        const path: unknown = tunnel.explicit_path;
        const cspf: unknown = tunnel.cspf;
        if (path !== undefined && cspf !== undefined) report(`${at} has explicit_path and cspf. Remove one of them.`);
        else if (path === undefined && cspf !== true)
            report(
                `${at} has no path. Write explicit_path, which gives each hop, or write cspf: true, and the router calculates the path.`
            );

        if (cspf === true && !RsvpTeChecks.teAreas(device).length)
            report(
                `${at}.cspf calculates the path from the bandwidth of each link, but OSPF does not announce this data. Write traffic_engineering: true on the OSPF area of routing.mpls.rsvp_te.interfaces.`
            );
        const groups: unknown = tunnel.admin_groups;
        if (groups !== undefined && cspf !== true)
            report(`${at}.admin_groups has an effect only when CSPF calculates the path. Write cspf: true, and remove explicit_path.`);

        if (path === undefined) return;
        if (!Array.isArray(path) || !path.length) {
            report(`${at}.explicit_path has no hop. Write each router on the path. The last hop is the router at the end of the tunnel.`);
            return;
        }
        tunnel.explicit_path?.forEach((hop, index) => {
            const where = `${at}.explicit_path[${index}]`;
            if (!Address.isValid(hop.address) || Address.family(hop.address) !== "ipv4")
                report(`${where}.address ${hop.address} is not an IPv4 address. Write an address of the router at this hop.`);
            if (hop.hop_type !== "strict" && hop.hop_type !== "loose")
                report(`${where}.hop_type ${JSON.stringify(hop.hop_type)} is not "strict" or "loose".`);
        });
    }

    private static priorities(at: string, tunnel: RsvpTeTunnel, report: Report): void {
        const setup: unknown = tunnel.setup_priority;
        const hold: unknown = tunnel.hold_priority;
        if (setup === undefined && hold === undefined) return;
        if (setup === undefined || hold === undefined) {
            const missing = setup === undefined ? "setup_priority" : "hold_priority";
            report(
                `${at} has ${missing === "setup_priority" ? "hold_priority" : "setup_priority"} without ${missing}. Write the two priorities.`
            );
            return;
        }
        const valid = (value: unknown): value is number =>
            typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= RsvpTeChecks.LOWEST_PRIORITY;
        for (const [key, value] of [
            ["setup_priority", setup],
            ["hold_priority", hold],
        ] as const)
            if (!valid(value)) report(`${at}.${key} ${JSON.stringify(value)} is not a priority from 0 to 7. The highest priority is 0.`);
        if (valid(setup) && valid(hold) && setup < hold)
            report(
                `${at}.setup_priority ${setup} is a higher priority than hold_priority ${hold}, thus two equal tunnels can continuously remove each other (RFC 3209, section 4.7.3). Write a hold_priority from 0 to ${setup}.`
            );
    }

    private static pathNames(tunnels: [string, RsvpTeTunnel][], report: Report): void {
        const owner = new Map<string, string>(tunnels.map(([name]) => [name, `the primary path of tunnel ${name}`]));
        for (const [name, tunnel] of tunnels)
            for (const path of Object.keys(tunnel.secondary_paths ?? {})) {
                const other = owner.get(path);
                if (other)
                    report(
                        `routing.mpls.rsvp_te.tunnels.${name}.secondary_paths.${path} has the same name as ${other}. Give each path of the device a different name.`
                    );
                else owner.set(path, `the secondary path of tunnel ${name}`);
            }
    }
}
