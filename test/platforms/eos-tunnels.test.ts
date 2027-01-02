import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosBgp } from "../../src/platforms/eos/bgp";
import { EosNames } from "../../src/platforms/eos/names";
import { EosTunnels } from "../../src/platforms/eos/tunnels";

const terramix = {
    vni: 10100,
    local_address: "192.0.2.1",
    access_vlan: "terramix",
    evpn: { route_distinguisher: "192.0.2.1:10100", route_targets: { import: ["64500:10100"], export: ["64500:10100"] } },
} as const;

const novaram = {
    vni: 10200,
    local_address: "192.0.2.1/32",
    access_vlan: "novaram",
    evpn: { route_distinguisher: "192.0.2.1:10200", route_targets: { import: ["64500:10200", "64500:99"], export: ["64500:10200"] } },
} as const;

function leaf(interfaces: object, rest: object = {}): Device {
    return {
        name: "leaf-01",
        site: "lab",
        platform: "eos",
        model: "DCS-7060CX-32S",
        connection: { user: "admin" },
        switching: { vlans: { terramix: { id: 200 }, novaram: { id: 100 } } },
        interfaces: {
            ethernet: { "qsfp-1": { addresses: ["198.51.100.1/31"] } },
            loopback: { vtep: { addresses: ["192.0.2.1/32", "192.0.2.5/32"] } },
            ...interfaces,
        },
        ...rest,
    } as Device;
}

const segments = leaf({ vxlan: { "terramix-segment": terramix, "novaram-segment": novaram } });

test("each segment is a VLAN and a VNI of Vxlan1, and the source is the loopback with the VTEP address", () => {
    expect(EosTunnels.lines(segments)).toEqual([
        "interface Vxlan1",
        "   vxlan source-interface Loopback0",
        "   vxlan udp-port 4789",
        "   vxlan vlan 100 vni 10200",
        "   vxlan vlan 200 vni 10100",
    ]);
    expect(EosTunnels.refused(segments)).toEqual([]);
});

test("the UDP port is in the render, because EOS prints 4789 too", () => {
    const device = leaf({ vxlan: { "terramix-segment": { ...terramix, port: 4790 } } });

    expect(EosTunnels.lines(device)).toContain("   vxlan udp-port 4790");
    expect(EosTunnels.refused(device)).toEqual([]);
});

test("the MAC settings and the distinguisher of a segment are in a VLAN block of BGP, with one line for a shared target", () => {
    expect(EosTunnels.bgpLines(segments)).toEqual([
        "vlan 100",
        "   rd 192.0.2.1:10200",
        "   route-target both 64500:10200",
        "   route-target import 64500:99",
        "   redistribute learned",
        "vlan 200",
        "   rd 192.0.2.1:10100",
        "   route-target both 64500:10100",
        "   redistribute learned",
    ]);
});

test("EVPN segments are VLAN blocks in BGP, and an EVPN neighbor is active only in EVPN", () => {
    const device = leaf(
        { vxlan: { "terramix-segment": terramix, "novaram-segment": novaram } },
        {
            routing: {
                bgp: {
                    asn: 64500,
                    neighbors: {
                        "novaram-rr": {
                            address: "192.0.2.2",
                            remote_as: 64500,
                            address_families: ["l2vpn-evpn"],
                            import_policy: "spine-in",
                            export_policy: "spine-out",
                        },
                    },
                },
            },
        }
    );

    expect(EosBgp.lines(device)).toEqual([
        "router bgp 64500",
        "   neighbor 192.0.2.2 remote-as 64500",
        "   neighbor 192.0.2.2 maximum-routes 0",
        "   neighbor 192.0.2.2 route-map spine-in in",
        "   neighbor 192.0.2.2 route-map spine-out out",
        "   neighbor 192.0.2.2 send-community",
        "   vlan 100",
        "      rd 192.0.2.1:10200",
        "      route-target both 64500:10200",
        "      route-target import 64500:99",
        "      redistribute learned",
        "   vlan 200",
        "      rd 192.0.2.1:10100",
        "      route-target both 64500:10100",
        "      redistribute learned",
        "   address-family evpn",
        "      neighbor 192.0.2.2 activate",
        "   address-family ipv4",
        "      no neighbor 192.0.2.2 activate",
    ]);
});

test("a GRE tunnel is a numbered interface, in the sequence of the config, with its VRF before its address", () => {
    const device = leaf({
        gre: {
            "terramix-office": {
                description: "Terramix office",
                mtu: 1476,
                vrf: "terramix",
                addresses: ["198.51.100.9/30"],
                local_address: "198.51.100.1",
                remote_address: "203.0.113.10",
            },
            "novaram-office": { local_address: "198.51.100.1/31", remote_address: "203.0.113.20" },
        },
    });

    expect(EosTunnels.lines(device)).toEqual([
        "interface Tunnel1",
        "   description Terramix office",
        "   mtu 1476",
        "   vrf terramix",
        "   ip address 198.51.100.9/30",
        "   tunnel mode gre",
        "   tunnel source 198.51.100.1",
        "   tunnel destination 203.0.113.10",
        "interface Tunnel2",
        "   tunnel mode gre",
        "   tunnel source 198.51.100.1",
        "   tunnel destination 203.0.113.20",
    ]);
    expect(EosNames.gre(device, "novaram-office")).toBe("Tunnel2");
    expect(EosTunnels.interfaceLines(device, "qsfp-1")).toEqual([]);
    expect(EosTunnels.refused(device)).toEqual([]);
});

test("Circuit rejects a point-to-point VXLAN, because VXLAN on EOS bridges a VLAN and has no address", () => {
    const device = leaf({
        vxlan: { "aluxis-link": { vni: 7, local_address: "192.0.2.1", remote_address: "203.0.113.30", addresses: ["198.51.100.17/30"] } },
    });

    expect(EosTunnels.lines(device)).toEqual([]);
    expect(EosTunnels.refused(device)).toEqual([
        "interfaces.vxlan.aluxis-link: This is a point-to-point VXLAN tunnel. VXLAN on EOS bridges the frames of a VLAN and has no address. Write a segment in EVPN with an access_vlan, or remove it.",
    ]);
});

test("Circuit rejects different source addresses and different UDP ports, because there is one Vxlan1", () => {
    const device = leaf({
        loopback: { vtep: { addresses: ["192.0.2.1/32"] }, spare: { addresses: ["192.0.2.5/32"] } },
        vxlan: {
            "terramix-segment": terramix,
            "novaram-segment": { ...novaram, local_address: "192.0.2.5", port: 4790 },
        },
    });

    expect(EosTunnels.refused(device)).toEqual([
        "interfaces.vxlan: The segments have the local addresses 192.0.2.1 and 192.0.2.5. EOS has one Vxlan1, with one source interface. Write the same local_address on each segment.",
        "interfaces.vxlan: The segments have the UDP ports 4789 and 4790. EOS has one Vxlan1, with one UDP port. Write the same port on each segment.",
    ]);
});

test("Circuit rejects a VTEP address that is not the first address of a loopback, in the two families", () => {
    const notFirst = leaf({ vxlan: { "terramix-segment": { ...terramix, local_address: "192.0.2.5" } } });
    const none = leaf({ vxlan: { "terramix-segment": { ...terramix, local_address: "198.51.100.1" } } });
    const ipv6 = leaf({ vxlan: { "terramix-segment": { ...terramix, local_address: "2001:db8::1" } } });

    expect(EosTunnels.refused(notFirst)).toEqual([
        "interfaces.vxlan.terramix-segment.local_address 192.0.2.5: This is not the first IPv4 address of loopback vtep. EOS uses the primary address of the loopback as the VTEP. Write this address first.",
    ]);
    expect(EosTunnels.refused(none)).toEqual([
        "interfaces.vxlan.terramix-segment.local_address 198.51.100.1: No loopback has this address. EOS uses a loopback as the source of the VTEP address. Write the address of a loopback.",
    ]);
    expect(EosTunnels.refused(ipv6)).toEqual([
        "interfaces.vxlan.terramix-segment.local_address 2001:db8::1: The address is IPv6. For IPv6, EOS needs a special TCAM profile and `vxlan encapsulation ipv6`, and Circuit does not build them at this time. Write an IPv4 address of a loopback.",
    ]);
});

test("Circuit rejects a GRE tunnel with IPv6, with an unknown local address, or together with a VXLAN segment", () => {
    const device = leaf({
        gre: {
            "terramix-office": {
                addresses: ["2001:db8:1::1/64"],
                local_address: "198.51.100.77",
                remote_address: "203.0.113.10",
            },
            "novaram-office": { local_address: "2001:db8::2", remote_address: "2001:db8::3" },
        },
        vxlan: { "terramix-segment": terramix },
    });

    expect(EosTunnels.refused(device)).toEqual([
        "interfaces.gre.terramix-office.local_address 198.51.100.77: No port or interface has this address. EOS uses a local address of the switch as the source.",
        "interfaces.gre.terramix-office.addresses: The address is IPv6. The Arista manual shows GRE tunnels with IPv4 in IPv4, and Circuit does not build IPv6 in them at this time.",
        "interfaces.gre.novaram-office.local_address 2001:db8::2: The address is IPv6, and the Arista manual shows no IPv6 GRE tunnels on EOS. Write an IPv4 address.",
        "interfaces.gre.novaram-office.remote_address 2001:db8::3: The address is IPv6, and the Arista manual shows no IPv6 GRE tunnels on EOS. Write an IPv4 address.",
        "interfaces.gre together with a VXLAN segment: The Arista manual does not permit GRE tunnel interfaces together with VXLAN. Remove one of them.",
    ]);
});

test("Circuit rejects more tunnels, or more source addresses, than the switch accepts", () => {
    const tunnels = Array.from({ length: 257 }, (_, index) => {
        const local_address = `192.0.2.${100 + (index % 17)}`;
        return [`site-${index}`, { local_address, remote_address: "203.0.113.10" }] as const;
    });
    const addresses = Array.from({ length: 17 }, (_, index) => `192.0.2.${100 + index}/32`);
    const device = leaf({ gre: Object.fromEntries(tunnels), loopback: { sources: { addresses } } });

    expect(EosTunnels.refused(device)).toEqual([
        "interfaces.gre: The config has 257 tunnels. EOS accepts a maximum of 256.",
        "interfaces.gre: The tunnels have 17 different local addresses. EOS accepts a maximum of 16.",
    ]);
});

test("a device without tunnels has no block", () => {
    const device = leaf({});

    expect(EosTunnels.lines(device)).toEqual([]);
    expect(EosTunnels.bgpLines(device)).toEqual([]);
    expect(EosTunnels.refused(device)).toEqual([]);
});

function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

test("each key that EosTunnels renders is a key of the language", () => {
    const unknown = EosTunnels.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
