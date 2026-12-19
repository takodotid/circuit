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

/** A leaf of the network: VLANs for two customers, a loopback that holds the VTEP's address, and its other interfaces from `interfaces`. */
function leaf(interfaces: object, rest: object = {}): Device {
    return {
        name: "leaf-01",
        site: "lab",
        platform: "eos",
        model: "DCS-7060CX-32S",
        connection: { user: "admin" },
        switching: { vlans: { terramix: { id: 200 }, novaram: { id: 100 } } },
        interfaces: {
            ethernet: { "100g-1": { addresses: ["198.51.100.1/31"] } },
            loopback: { vtep: { addresses: ["192.0.2.1/32", "192.0.2.5/32"] } },
            ...interfaces,
        },
        ...rest,
    } as Device;
}

const segments = leaf({ vxlan: { "terramix-segment": terramix, "novaram-segment": novaram } });

test("every segment is a VLAN and a VNI of Vxlan1, whose source is the loopback that holds the VTEP's address", () => {
    expect(EosTunnels.lines(segments)).toEqual([
        "interface Vxlan1",
        "   vxlan source-interface Loopback0",
        "   vxlan udp-port 4789",
        "   vxlan vlan 100 vni 10200",
        "   vxlan vlan 200 vni 10100",
    ]);
    expect(EosTunnels.refused(segments)).toEqual([]);
});

test("a UDP port is written, and EOS prints 4789 too", () => {
    const device = leaf({ vxlan: { "terramix-segment": { ...terramix, port: 4790 } } });

    expect(EosTunnels.lines(device)).toContain("   vxlan udp-port 4790");
    expect(EosTunnels.refused(device)).toEqual([]);
});

test("a segment's MAC learning and distinguisher go in a vlan block of router bgp, with a target in both lists as one line", () => {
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

test("EVPN segments are vlan blocks in router bgp, and an EVPN neighbor is activated in EVPN alone", () => {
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

test("a GRE tunnel is an interface of its own, numbered in the order the config lists them, with its VRF before its address", () => {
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
    expect(EosTunnels.interfaceLines(device, "100g-1")).toEqual([]);
    expect(EosTunnels.refused(device)).toEqual([]);
});

test("a point-to-point VXLAN is refused, since EOS's VXLAN bridges a VLAN and takes no address", () => {
    const device = leaf({
        vxlan: { "aluxis-link": { vni: 7, local_address: "192.0.2.1", remote_address: "203.0.113.30", addresses: ["198.51.100.17/30"] } },
    });

    expect(EosTunnels.lines(device)).toEqual([]);
    expect(EosTunnels.refused(device)).toEqual([
        "interfaces.vxlan.aluxis-link, a point-to-point VXLAN tunnel: EOS's VXLAN bridges the frames of a VLAN and takes no address. Write a segment in EVPN with an access_vlan, or remove it",
    ]);
});

test("what one Vxlan1 can't hold is refused: other source addresses and other UDP ports", () => {
    const device = leaf({
        loopback: { vtep: { addresses: ["192.0.2.1/32"] }, spare: { addresses: ["192.0.2.5/32"] } },
        vxlan: {
            "terramix-segment": terramix,
            "novaram-segment": { ...novaram, local_address: "192.0.2.5", port: 4790 },
        },
    });

    expect(EosTunnels.refused(device)).toEqual([
        "interfaces.vxlan, segments from 192.0.2.1 and 192.0.2.5: EOS has one Vxlan1, which has one source interface. Write the same local_address on every segment",
        "interfaces.vxlan, segments on UDP ports 4789 and 4790: EOS has one Vxlan1, which has one UDP port. Write the same port on every segment",
    ]);
});

test("a VTEP address that no loopback holds first is refused, in either family", () => {
    const notFirst = leaf({ vxlan: { "terramix-segment": { ...terramix, local_address: "192.0.2.5" } } });
    const none = leaf({ vxlan: { "terramix-segment": { ...terramix, local_address: "198.51.100.1" } } });
    const ipv6 = leaf({ vxlan: { "terramix-segment": { ...terramix, local_address: "2001:db8::1" } } });

    expect(EosTunnels.refused(notFirst)).toEqual([
        "interfaces.vxlan.terramix-segment.local_address 192.0.2.5, not the first IPv4 address of loopback vtep: EOS uses the loopback's primary address as the VTEP. Write it first",
    ]);
    expect(EosTunnels.refused(none)).toEqual([
        "interfaces.vxlan.terramix-segment.local_address 198.51.100.1, no loopback holds it: EOS takes the loopback as the source of the VTEP's address, so write an address of one",
    ]);
    expect(EosTunnels.refused(ipv6)).toEqual([
        "interfaces.vxlan.terramix-segment.local_address 2001:db8::1, IPv6: EOS carries VXLAN over an IPv6 underlay only with its own TCAM profile and `vxlan encapsulation ipv6`, which Circuit doesn't build yet. Write an IPv4 address of a loopback",
    ]);
});

test("a GRE tunnel is refused in IPv6, from an address no port holds, and beside a VXLAN segment", () => {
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
        "interfaces.gre.terramix-office.local_address 198.51.100.77, no port or interface holds it: EOS takes a local address of the switch as the source",
        "interfaces.gre.terramix-office.addresses, IPv6: Arista's manual describes IPv4 over IPv4 GRE tunnels, and Circuit doesn't build IPv6 over them yet",
        "interfaces.gre.novaram-office.local_address 2001:db8::2, IPv6: Arista's manual says EOS has no IPv6 GRE tunnels. Write an IPv4 address",
        "interfaces.gre.novaram-office.remote_address 2001:db8::3, IPv6: Arista's manual says EOS has no IPv6 GRE tunnels. Write an IPv4 address",
        "interfaces.gre, beside a VXLAN segment: Arista's manual says GRE tunnel interfaces and VXLAN can't coexist. Remove one of them",
    ]);
});

test("a device with no tunnels has no block", () => {
    const device = leaf({});

    expect(EosTunnels.lines(device)).toEqual([]);
    expect(EosTunnels.bgpLines(device)).toEqual([]);
    expect(EosTunnels.refused(device)).toEqual([]);
});

/** Follows a key pattern through the shape of a device's keys: a name is `*`, and a list's item is `[]`. */
function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

// A pattern with a typo would leave its key refused as not built, and nothing renders it.
test("every key EosTunnels renders is a key of the language", () => {
    const unknown = EosTunnels.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
