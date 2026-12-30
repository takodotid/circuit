import { Address } from "../core/address";
import { Derive } from "../core/derive";
import type { Device, Family, Mpls } from "../model";
import { PrefixPolicyChecks } from "./prefix-policy";

type Report = (message: string) => void;

export class MplsChecks {
    private static readonly LABEL = { match: "an LDP label has only a prefix", set: "an LDP label has no attributes" };

    private static readonly SAMPLE: Record<Family, string> = { ipv4: "192.0.2.1", ipv6: "2001:db8::1" };

    static check(device: Device, report: Report): void {
        const ldp = device.routing?.mpls?.ldp;
        if (!ldp) return;

        MplsChecks.lsrId(device, ldp, report);
        MplsChecks.families(device, ldp, report);
        MplsChecks.targets(ldp, report);
        MplsChecks.neighbors(ldp, report);
        const policies = [
            ...(["import_policy", "export_policy"] as const).map((way) => ({ at: `routing.mpls.ldp.${way}`, policy: ldp[way] })),
            ...Object.entries(ldp.neighbors ?? {}).flatMap(([lsrId, neighbor]) =>
                (["import_policy", "export_policy"] as const).map((way) => ({
                    at: `routing.mpls.ldp.neighbors.${lsrId}.${way}`,
                    policy: neighbor?.[way],
                }))
            ),
        ];
        for (const { at, policy } of policies)
            if (policy) PrefixPolicyChecks.check(device, `${at} ${policy}`, policy, MplsChecks.LABEL, report);

        const seen = new Set<string>();
        for (const name of ldp.interfaces) {
            const at = `routing.mpls.ldp.interfaces ${name}`;
            if (seen.has(name)) report(`${at} is in the list two times. Remove one of them.`);
            seen.add(name);

            const settings = Derive.settings(device, name);
            if (!settings) continue;
            if (device.interfaces?.loopback?.[name]) report(`${at} is a loopback, but LDP runs on links to other routers. Remove it.`);
            else if (!Derive.hasFamily(settings, "ipv4"))
                report(`${at} has no IPv4 address, thus LDP cannot find its neighbors. Give the interface an IPv4 address, or remove it.`);
            const vrf = "vrf" in settings ? settings.vrf : undefined;
            if (vrf) report(`${at} is in VRF ${vrf}, but MPLS runs in the main routing table. Remove it.`);
        }
    }

    private static targets(ldp: Mpls["ldp"], report: Report): void {
        const seen = new Set<string>();
        for (const target of ldp.targets ?? []) {
            const at = `routing.mpls.ldp.targets ${target}`;
            if (seen.has(target)) report(`${at} is in the list two times. Remove one of them.`);
            seen.add(target);

            if (!Address.isValid(target) || Address.family(target) !== "ipv4")
                report(`${at} is not an IPv4 address. Write the LSR ID of the far router, such as 192.0.2.2.`);
            else if (target === ldp.lsr_id) report(`${at} is the LSR ID of this router. Write the LSR ID of the far router.`);
        }
    }

    private static neighbors(ldp: Mpls["ldp"], report: Report): void {
        for (const [lsrId, neighbor] of Object.entries(ldp.neighbors ?? {})) {
            const at = `routing.mpls.ldp.neighbors.${lsrId}`;
            if (!Address.isValid(lsrId) || Address.family(lsrId) !== "ipv4")
                report(`${at}: ${lsrId} is not an IPv4 address. Write the LSR ID of the neighbor, such as 192.0.2.2.`);
            else if (lsrId === ldp.lsr_id) report(`${at}: ${lsrId} is the LSR ID of this router. Write the LSR ID of a neighbor.`);
            if (!neighbor?.import_policy && !neighbor?.export_policy)
                report(`${at} has no policy. Write import_policy or export_policy, or remove the neighbor.`);
        }
    }

    private static families(device: Device, ldp: Mpls["ldp"], report: Report): void {
        const at = "routing.mpls.ldp.address_families";
        const families = ldp.address_families ?? ["ipv4"];
        const seen = new Set<string>();
        for (const family of families) {
            if (seen.has(family)) report(`${at} has ${family} two times. Remove one of them.`);
            seen.add(family);
        }
        if (!families.includes("ipv4"))
            report(`${at} has no ipv4, but the LSR ID, the targets, and the pseudowires of LDP are IPv4. Write ["ipv4", "ipv6"].`);

        const transport = ldp.ipv6_transport_address;
        if (!families.includes("ipv6")) {
            if (transport !== undefined)
                report(
                    `routing.mpls.ldp.ipv6_transport_address ${transport} is only for the IPv6 sessions of LDP, but ${at} has no ipv6. Add ipv6 there, or remove ipv6_transport_address.`
                );
            if (ldp.prefer_ipv4_transport)
                report(
                    `routing.mpls.ldp.prefer_ipv4_transport is only for neighbors that run LDP for the two families, but ${at} has no ipv6. Remove prefer_ipv4_transport.`
                );
            return;
        }
        if (transport === undefined) {
            const example = MplsChecks.loopbackHosts(device, "ipv6")[0]?.host ?? MplsChecks.SAMPLE.ipv6;
            report(
                `${at} has ipv6, but the device has no ipv6_transport_address for the IPv6 sessions of LDP. Write ipv6_transport_address, with the IPv6 address of a loopback, such as ${example}.`
            );
            return;
        }
        MplsChecks.onLoopback(device, `routing.mpls.ldp.ipv6_transport_address ${transport}`, transport, "ipv6", report);
    }

    private static lsrId(device: Device, ldp: Mpls["ldp"], report: Report): void {
        MplsChecks.onLoopback(device, `routing.mpls.ldp.lsr_id ${ldp.lsr_id}`, ldp.lsr_id, "ipv4", report);
    }

    private static loopbackHosts(device: Device, family: Family): { name: string; host: string; vrf: string | undefined }[] {
        return Object.entries(device.interfaces?.loopback ?? {}).flatMap(([name, settings]) =>
            (settings?.addresses ?? [])
                .map((entry) => Address.host(typeof entry === "string" ? entry : entry.address))
                .filter((host) => Address.isValid(host) && Address.family(host) === family)
                .map((host) => ({ name, host, vrf: settings?.vrf }))
        );
    }

    private static onLoopback(device: Device, at: string, address: string, family: Family, report: Report): void {
        const ipv4 = family === "ipv4";
        const name4or6 = ipv4 ? "IPv4" : "IPv6";
        if (!Address.isValid(address) || Address.family(address) !== family) {
            report(
                `${at} is not an ${name4or6} address. Write the ${name4or6} address of a loopback, such as ${MplsChecks.SAMPLE[family]}.`
            );
            return;
        }

        const hosts = MplsChecks.loopbackHosts(device, family);
        const loopback = hosts.find(({ host }) => Address.toNumber(host) === Address.toNumber(address));
        if (!loopback) {
            const other = hosts[0]?.host;
            const why = ipv4 ? "LDP uses it for its sessions" : "LDP uses it for its IPv6 sessions";
            report(
                `${at} is not an address of a loopback, but ${why}. ${other ? `Write the address of a loopback, such as ${other}.` : `Add a loopback with ${address}/${Address.bits(family)} to interfaces.loopback.`}`
            );
            return;
        }

        const { name, vrf } = loopback;
        if (vrf) {
            report(
                `${at} is on loopback ${name}, which is in VRF ${vrf}, but MPLS runs in the main routing table. Write the address of a loopback in the main routing table.`
            );
            return;
        }

        const routing = device.routing;
        const ospf = routing?.ospf;
        const byOspf =
            ospf &&
            !ospf.vrf &&
            (ospf.address_families ?? ["ipv4"]).includes(family) &&
            Object.values(ospf.areas).some((area) => Object.hasOwn(area.interfaces, name));
        const isis = routing?.isis;
        const byIsis = isis && isis.address_families.includes(family) && Object.hasOwn(isis.interfaces, name);
        if (byOspf || byIsis) return;
        report(
            ipv4
                ? `${at} is on loopback ${name}, but OSPF and IS-IS do not announce it. Thus other LDP routers cannot connect to it. Add ${name} to routing.isis.interfaces, or to an area of routing.ospf, with passive: true.`
                : `${at} is on loopback ${name}, but OSPF and IS-IS do not announce it for IPv6. Thus other LDP routers cannot connect to it. Add ${name} to routing.isis.interfaces, or to an area of routing.ospf, with passive: true. Add ipv6 to the address_families of that protocol.`
        );
    }
}
