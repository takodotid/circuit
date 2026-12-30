import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, EvpnVxlan, Gre } from "../../model";
import { EosIgp } from "./igp";
import { EosNames } from "./names";

type Segment = { id: number; vxlan: EvpnVxlan };

type Targets = { import?: readonly string[]; export?: readonly string[] };

export class EosTunnels {
    private static readonly VXLAN = "Vxlan1";

    private static readonly VXLAN_PORT = 4789;

    private static readonly GRE_MOST = 256;
    private static readonly GRE_SOURCES = 16;

    static readonly RENDERED: readonly string[] = [
        ...["description", "local_address", "remote_address", "addresses", "vrf", "mtu", "exchange"].map(
            (key) => `interfaces.gre.*.${key}`
        ),
        ...["vni", "local_address", "port", "access_vlan"].map((key) => `interfaces.vxlan.*.${key}`),
        ...["route_distinguisher", "route_targets.import", "route_targets.export"].map((key) => `interfaces.vxlan.*.evpn.${key}`),
    ];

    static lines(device: Device): string[] {
        const gre = Object.keys(device.interfaces?.gre ?? {}).flatMap((name) => [
            `interface ${EosNames.gre(device, name)}`,
            ...EosTunnels.indented(EosTunnels.interfaceLines(device, name)),
        ]);

        return [...gre, ...EosTunnels.vxlan(device)];
    }

    static interfaceLines(device: Device, name: string): string[] {
        const gre = device.interfaces?.gre?.[name];
        if (!gre) return [];

        const plain = (gre.addresses ?? []).flatMap((entry) => (typeof entry === "string" ? [entry] : []));
        const ipv4 = plain.filter((address) => Address.family(address) === "ipv4");

        return [
            ...(gre.description === undefined ? [] : [`description ${gre.description}`]),
            ...(gre.mtu === undefined ? [] : [`mtu ${gre.mtu}`]),
            ...(gre.vrf === undefined ? [] : [`vrf ${gre.vrf}`]),
            ...ipv4.map((address, index) => `ip address ${address}${index ? " secondary" : ""}`),
            ...EosIgp.interfaceLines(device, name),
            "tunnel mode gre",
            `tunnel source ${Address.canonical(Address.host(gre.local_address))}`,
            `tunnel destination ${Address.canonical(gre.remote_address)}`,
        ];
    }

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

    static refused(device: Device): string[] {
        return [...EosTunnels.vxlanGaps(device), ...EosTunnels.greGaps(device)];
    }

    private static indented(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    private static segments(device: Device): Segment[] {
        return Derive.evpnVxlans(device)
            .map(([, vxlan]) => ({ id: device.switching!.vlans![vxlan.access_vlan]!.id, vxlan }))
            .sort((a, b) => a.id - b.id);
    }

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

    private static vxlanGaps(device: Device): string[] {
        const found: string[] = [];

        for (const [name, vxlan] of Object.entries(device.interfaces?.vxlan ?? {})) {
            if (vxlan && !vxlan.evpn)
                found.push(
                    `interfaces.vxlan.${name}: This is a point-to-point VXLAN tunnel. VXLAN on EOS bridges the frames of a VLAN and has no address. Write a segment in EVPN with an access_vlan, or remove it.`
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
                    `${where}.local_address ${local}: The address is IPv6. For IPv6, EOS needs a special TCAM profile and \`vxlan encapsulation ipv6\`, and Circuit does not build them at this time. Write an IPv4 address of a loopback.`
                );
            else {
                const loopback = EosTunnels.loopback(device, local);
                if (!loopback)
                    found.push(
                        `${where}.local_address ${local}: No loopback has this address. EOS uses a loopback as the source of the VTEP address. Write the address of a loopback.`
                    );
                else if (!loopback.primary)
                    found.push(
                        `${where}.local_address ${local}: This is not the first IPv4 address of loopback ${loopback.name}. EOS uses the primary address of the loopback as the VTEP. Write this address first.`
                    );
            }
        }

        if (locals.size > 1)
            found.push(
                `interfaces.vxlan: The segments have the local addresses ${[...locals].join(" and ")}. EOS has one Vxlan1, with one source interface. Write the same local_address on each segment.`
            );
        if (ports.size > 1)
            found.push(
                `interfaces.vxlan: The segments have the UDP ports ${[...ports].join(" and ")}. EOS has one Vxlan1, with one UDP port. Write the same port on each segment.`
            );

        return found;
    }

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
                    found.push(
                        `${where}.${key} ${address}: The address is IPv6, and the Arista manual shows no IPv6 GRE tunnels on EOS. Write an IPv4 address.`
                    );

            if (Address.family(local) === "ipv4" && !held.has(Address.canonical(local)))
                found.push(
                    `${where}.local_address ${local}: No port or interface has this address. EOS uses a local address of the switch as the source.`
                );

            if ((gre.addresses ?? []).some((entry) => typeof entry === "string" && Address.family(entry) === "ipv6"))
                found.push(
                    `${where}.addresses: The address is IPv6. The Arista manual shows GRE tunnels with IPv4 in IPv4, and Circuit does not build IPv6 in them at this time.`
                );
        }

        if (tunnels.length > EosTunnels.GRE_MOST)
            found.push(`interfaces.gre: The config has ${tunnels.length} tunnels. EOS accepts a maximum of ${EosTunnels.GRE_MOST}.`);

        const sources = new Set(tunnels.map(([, gre]) => Address.canonical(Address.host(gre.local_address))));
        if (sources.size > EosTunnels.GRE_SOURCES)
            found.push(
                `interfaces.gre: The tunnels have ${sources.size} different local addresses. EOS accepts a maximum of ${EosTunnels.GRE_SOURCES}.`
            );

        if (tunnels.length && Derive.evpnVxlans(device).length)
            found.push(
                "interfaces.gre together with a VXLAN segment: The Arista manual does not permit GRE tunnel interfaces together with VXLAN. Remove one of them."
            );

        return found;
    }
}
