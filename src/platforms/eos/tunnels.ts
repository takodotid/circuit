import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, EvpnVxlan, Gre } from "../../model";
import { EosNames } from "./names";

/** One VXLAN segment in EVPN, with the ID of its VLAN. */
type Segment = { id: number; vxlan: EvpnVxlan };

/** The route targets of a segment or a VRF. */
type Targets = { import?: readonly string[]; export?: readonly string[] };

/** VXLAN segments in EVPN and GRE tunnels, under EOS's multi-agent routing model. A VRF's distinguisher and targets mean an L3VPN over vpnv4 and vpnv6, which is not built. */
export class EosTunnels {
    /** EOS has one VXLAN interface, which holds every segment. */
    private static readonly VXLAN = "Vxlan1";

    /** EOS prints a UDP port for VXLAN whatever it is, and its own is IANA's (RFC 7348). */
    private static readonly VXLAN_PORT = 4789;

    /** What EOS takes across all GRE interfaces: their number, and their different source addresses (Arista's IPv4 manual). */
    private static readonly GRE_MOST = 256;
    private static readonly GRE_SOURCES = 16;

    /** Key patterns this file renders, as `EosUnsupported.RENDERED` takes them. A segment's description and MAC address are not: Vxlan1 holds every segment. */
    static readonly RENDERED: readonly string[] = [
        ...["description", "local_address", "remote_address", "addresses", "vrf", "mtu", "exchange"].map(
            (key) => `interfaces.gre.*.${key}`
        ),
        ...["vni", "local_address", "port", "access_vlan"].map((key) => `interfaces.vxlan.*.${key}`),
        ...["route_distinguisher", "route_targets.import", "route_targets.export"].map((key) => `interfaces.vxlan.*.evpn.${key}`),
    ];

    /** The VXLAN interface, then the GRE interfaces: each a block at the top level. */
    static lines(device: Device): string[] {
        const gre = Object.keys(device.interfaces?.gre ?? {}).flatMap((name) => [
            `interface ${EosNames.gre(device, name)}`,
            ...EosTunnels.indented(EosTunnels.interfaceLines(device, name)),
        ]);

        return [...gre, ...EosTunnels.vxlan(device)];
    }

    /** The lines inside the block of the GRE interface `name`. A VXLAN segment has none of its own: `Vxlan1` holds every segment. */
    static interfaceLines(device: Device, name: string): string[] {
        const gre = device.interfaces?.gre?.[name];
        if (!gre) return [];

        const plain = (gre.addresses ?? []).flatMap((entry) => (typeof entry === "string" ? [entry] : []));
        const ipv4 = plain.filter((address) => Address.family(address) === "ipv4");

        return [
            ...(gre.description === undefined ? [] : [`description ${gre.description}`]),
            ...(gre.mtu === undefined ? [] : [`mtu ${gre.mtu}`]),
            // An interface prints its VRF before its addresses.
            ...(gre.vrf === undefined ? [] : [`vrf ${gre.vrf}`]),
            ...ipv4.map((address, index) => `ip address ${address}${index ? " secondary" : ""}`),
            "tunnel mode gre",
            `tunnel source ${Address.canonical(Address.host(gre.local_address))}`,
            `tunnel destination ${Address.canonical(gre.remote_address)}`,
        ];
    }

    /** The `vlan` block of each EVPN segment, in the order of the VLAN IDs, for `router bgp`: its distinguisher, its targets, and the MAC addresses it learns. */
    static bgpLines(device: Device): string[] {
        return EosTunnels.segments(device).flatMap(({ id, vxlan: { evpn } }) => [
            `vlan ${id}`,
            ...EosTunnels.indented([
                `rd ${evpn.route_distinguisher}`,
                ...EosTunnels.vlanTargets(evpn.route_targets),
                "redistribute learned",
            ]),
        ]);
    }

    /** Values of keys in `RENDERED` that EOS can't take, and the tunnels that are not built. */
    static refused(device: Device): string[] {
        return [...EosTunnels.vxlanGaps(device), ...EosTunnels.greGaps(device)];
    }

    private static indented(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    /** Each segment in EVPN, by the ID of its VLAN. */
    private static segments(device: Device): Segment[] {
        return Derive.evpnVxlans(device)
            .map(([, vxlan]) => ({ id: device.switching!.vlans![vxlan.access_vlan]!.id, vxlan }))
            .sort((a, b) => a.id - b.id);
    }

    /** The targets of a segment: one `both` for a target in both lists, then the others as they go. */
    private static vlanTargets(targets: Targets): string[] {
        const imported = [...new Set(targets.import ?? [])];
        const exported = [...new Set(targets.export ?? [])];
        const both = imported.filter((target) => exported.includes(target));

        return [
            ...both.map((target) => `route-target both ${target}`),
            ...imported.filter((target) => !both.includes(target)).map((target) => `route-target import ${target}`),
            ...exported.filter((target) => !both.includes(target)).map((target) => `route-target export ${target}`),
        ];
    }

    /** `interface Vxlan1`: the loopback the VTEP takes its address from, the UDP port, and each segment's VLAN and VNI. Nothing without a segment. */
    private static vxlan(device: Device): string[] {
        const found = Derive.evpnVxlans(device);
        if (!found.length) return [];

        const [, first] = found[0]!;
        const loopback = EosTunnels.loopback(device, first.local_address);
        return [
            `interface ${EosTunnels.VXLAN}`,
            ...EosTunnels.indented([
                ...(loopback ? [`vxlan source-interface ${EosNames.loopback(device, loopback.name)}`] : []),
                `vxlan udp-port ${first.port ?? EosTunnels.VXLAN_PORT}`,
                ...EosTunnels.segments(device).map(({ id, vxlan }) => `vxlan vlan ${id} vni ${vxlan.vni}`),
            ]),
        ];
    }

    /** The loopback that holds an address, and whether it is the first IPv4 address of the loopback, which EOS takes as its own. */
    private static loopback(device: Device, local: string): { name: string; primary: boolean } | undefined {
        const wanted = Address.canonical(Address.host(local));

        for (const [name, loopback] of Object.entries(device.interfaces?.loopback ?? {})) {
            const held = (loopback?.addresses ?? []).flatMap((entry) =>
                typeof entry === "string" ? [Address.canonical(Address.host(entry))] : []
            );
            if (!held.includes(wanted)) continue;

            const [primary] = held.filter((address) => Address.family(address) === "ipv4");
            return { name, primary: primary === wanted };
        }
        return undefined;
    }

    /** What one `Vxlan1` can't hold, and the VXLANs that are not segments: a point-to-point VXLAN routes, and EOS's VXLAN bridges a VLAN. */
    private static vxlanGaps(device: Device): string[] {
        const found: string[] = [];

        for (const [name, vxlan] of Object.entries(device.interfaces?.vxlan ?? {})) {
            if (vxlan && !vxlan.evpn)
                found.push(
                    `interfaces.vxlan.${name}, a point-to-point VXLAN tunnel: EOS's VXLAN bridges the frames of a VLAN and takes no address. Write a segment in EVPN with an access_vlan, or remove it`
                );
        }

        const segments = Derive.evpnVxlans(device);
        const locals = new Set(segments.map(([, vxlan]) => Address.canonical(Address.host(vxlan.local_address))));
        const ports = new Set(segments.map(([, vxlan]) => vxlan.port ?? EosTunnels.VXLAN_PORT));

        for (const [name, vxlan] of segments) {
            const where = `interfaces.vxlan.${name}`;
            const local = Address.host(vxlan.local_address);

            if (Address.family(local) === "ipv6")
                found.push(
                    `${where}.local_address ${local}, IPv6: EOS carries VXLAN over an IPv6 underlay only with its own TCAM profile and \`vxlan encapsulation ipv6\`, which Circuit doesn't build yet. Write an IPv4 address of a loopback`
                );
            else {
                const loopback = EosTunnels.loopback(device, local);
                if (!loopback)
                    found.push(
                        `${where}.local_address ${local}, no loopback holds it: EOS takes the loopback as the source of the VTEP's address, so write an address of one`
                    );
                else if (!loopback.primary)
                    found.push(
                        `${where}.local_address ${local}, not the first IPv4 address of loopback ${loopback.name}: EOS uses the loopback's primary address as the VTEP. Write it first`
                    );
            }
        }

        if (locals.size > 1)
            found.push(
                `interfaces.vxlan, segments from ${[...locals].join(" and ")}: EOS has one Vxlan1, which has one source interface. Write the same local_address on every segment`
            );
        if (ports.size > 1)
            found.push(
                `interfaces.vxlan, segments on UDP ports ${[...ports].join(" and ")}: EOS has one Vxlan1, which has one UDP port. Write the same port on every segment`
            );

        return found;
    }

    /** What a GRE interface can't be on EOS: IPv6, an address no port holds, and beside VXLAN or past the hardware's limits. */
    private static greGaps(device: Device): string[] {
        const found: string[] = [];
        const tunnels = Object.entries(device.interfaces?.gre ?? {}).flatMap(([name, gre]) => (gre ? [[name, gre] as [string, Gre]] : []));
        const held = new Set(
            Derive.holders(device)
                .filter(({ kind }) => kind !== "gre")
                .flatMap(({ settings }) =>
                    (settings.addresses ?? []).flatMap((entry) =>
                        typeof entry === "string" ? [Address.canonical(Address.host(entry))] : []
                    )
                )
        );

        for (const [name, gre] of tunnels) {
            const where = `interfaces.gre.${name}`;
            const local = Address.host(gre.local_address);

            for (const [key, address] of [
                ["local_address", local],
                ["remote_address", gre.remote_address],
            ] as const)
                if (Address.family(address) === "ipv6")
                    found.push(`${where}.${key} ${address}, IPv6: Arista's manual says EOS has no IPv6 GRE tunnels. Write an IPv4 address`);

            if (Address.family(local) === "ipv4" && !held.has(Address.canonical(local)))
                found.push(
                    `${where}.local_address ${local}, no port or interface holds it: EOS takes a local address of the switch as the source`
                );

            if ((gre.addresses ?? []).some((entry) => typeof entry === "string" && Address.family(entry) === "ipv6"))
                found.push(
                    `${where}.addresses, IPv6: Arista's manual describes IPv4 over IPv4 GRE tunnels, and Circuit doesn't build IPv6 over them yet`
                );
        }

        if (tunnels.length > EosTunnels.GRE_MOST)
            found.push(`interfaces.gre, ${tunnels.length} tunnels: EOS takes ${EosTunnels.GRE_MOST} at most`);

        const sources = new Set(tunnels.map(([, gre]) => Address.canonical(Address.host(gre.local_address))));
        if (sources.size > EosTunnels.GRE_SOURCES)
            found.push(`interfaces.gre, ${sources.size} local addresses: EOS takes ${EosTunnels.GRE_SOURCES} different ones at most`);

        if (tunnels.length && Derive.evpnVxlans(device).length)
            found.push(
                "interfaces.gre, beside a VXLAN segment: Arista's manual says GRE tunnel interfaces and VXLAN can't coexist. Remove one of them"
            );

        return found;
    }
}
