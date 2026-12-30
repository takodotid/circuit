import { beforeAll, expect, test } from "bun:test";
import { DeviceChecks } from "../../src/checks/device";
import type { Device, EvpnVxlan, Neighbor } from "../../src/model";
import { Fixtures } from "../fixtures";

let pe03: Device;

beforeAll(async () => {
    pe03 = (await Fixtures.example("mpls-core"))["pe-03"]!;
});

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

const school = (): EvpnVxlan => pe03.interfaces!.vxlan!["vxlan-school"] as EvpnVxlan;

const withSegments = (vxlan: Record<string, EvpnVxlan>): Device => ({ ...pe03, interfaces: { ...pe03.interfaces, vxlan } });

function withSession(settings: Partial<Neighbor>): Device {
    const bgp = pe03.routing!.bgp!;
    const neighbors = { "pe-01": bgp.neighbors!["pe-01"]!, "pe-02": { ...bgp.neighbors!["pe-02"]!, ...settings } };
    return { ...pe03, routing: { ...pe03.routing, bgp: { ...bgp, neighbors } } };
}

test("each segment has a different VNI, VLAN, and route distinguisher, an address of the device, and route targets", () => {
    expect(errors(pe03)).toEqual([]);

    const vlans = { ...pe03.switching!.vlans, guests: { id: 304 } };
    const device: Device = {
        ...withSegments({
            "vxlan-school": { ...school(), vni: 16_777_216 },
            "vxlan-guests": {
                ...school(),
                vni: 16_777_216,
                local_address: "10.255.0.30",
                evpn: {
                    route_distinguisher: "10.255.0.3:301",
                    route_targets: { import: ["64500:10302", "64500:10302"], export: ["64500:4294967296"] },
                },
            },
            "vxlan-lab": {
                ...school(),
                vni: 10303,
                access_vlan: "guests",
                evpn: { route_distinguisher: "10.255.0.3:303", route_targets: {} },
            },
        }),
        switching: { vlans },
    };
    expect(errors(device)).toEqual([
        "interfaces.vxlan.vxlan-school.vni 16777216 is not an integer from 1 to 16777215. Write the same VNI on each VTEP of the segment.",
        "interfaces.vxlan.vxlan-guests.vni 16777216 is not an integer from 1 to 16777215. Write the same VNI on each VTEP of the segment.",
        "interfaces.vxlan.vxlan-guests.vni 16777216 is also the VNI of interfaces.vxlan.vxlan-school. Give each VXLAN segment a different VNI.",
        "interfaces.vxlan.vxlan-guests.access_vlan school is also the VLAN of interfaces.vxlan.vxlan-school, thus it connects the two segments. Give each segment a different VLAN.",
        "interfaces.vxlan.vxlan-guests.local_address 10.255.0.30 is not an address of this device. Write the address of its loopback.",
        "interfaces.vxlan.vxlan-guests.evpn.route_distinguisher 10.255.0.3:301 is also the route distinguisher of interfaces.vxlan.vxlan-school. BGP uses this value to identify their routes. Give each a different value, such as 10.255.0.30:16777216.",
        "interfaces.vxlan.vxlan-guests.evpn.route_targets.import has 64500:10302 two times. Remove one of them.",
        "interfaces.vxlan.vxlan-guests.evpn.route_targets.export 64500:4294967296 has the number 4294967296, which is too large. Write a number from 0 to 4294967295.",
        'interfaces.vxlan.vxlan-lab.evpn.route_targets has no target. Write the same targets on each VTEP of the segment, such as { import: ["64500:10303"], export: ["64500:10303"] }.',
        "interfaces.vxlan: the EVPN segments have different values of local_address, 10.255.0.3 and 10.255.0.30. The far VTEPs send all frames to the address of the BGP session of this device. Write the same local_address on each segment.",
    ]);
});

test("a segment needs a BGP session for its routes", () => {
    const { bgp: _bgp, ...routing } = pe03.routing!;
    expect(errors({ ...pe03, routing })).toEqual([
        "interfaces.vxlan.vxlan-school is in EVPN, but no BGP neighbor gets its routes. Write a neighbor in routing.bgp, with l2vpn-evpn in its address_families.",
        "switching.vlans.library.vpls: BGP finds the other PEs of the VPLS, but no BGP neighbor has l2vpn-vpls. Write a neighbor in routing.bgp, with l2vpn-vpls in its address_families.",
    ]);
    expect(errors(withSession({ address_families: ["ipv4"] }))).toContain(
        "interfaces.vxlan.vxlan-school is in EVPN, but no BGP neighbor gets its routes. Write a neighbor in routing.bgp, with l2vpn-evpn in its address_families."
    );
});

test("a session for EVPN routes is iBGP, in the main routing table, from the address of the segments", () => {
    expect(errors(withSession({ remote_as: 64501, multihop: true }))).toEqual([
        "routing.bgp.neighbors.pe-02 has l2vpn-evpn, but its remote_as is 64501. Circuit sends EVPN routes only between the VTEPs of one AS. Write l2vpn-evpn on an iBGP neighbor, with remote_as 64500.",
    ]);
    expect(errors(withSession({ local_address: undefined }))).toEqual([
        'routing.bgp.neighbors.pe-02 has l2vpn-evpn, but it has no local_address. The far VTEPs send the frames of the segments to that address. Write local_address: "10.255.0.3", which is the address of the segments.',
    ]);
    expect(errors(withSession({ send_default_route: true }))).toEqual([
        "routing.bgp.neighbors.pe-02 has l2vpn-evpn only, but send_default_route sends an ipv4 or ipv6 default route. Remove send_default_route.",
    ]);
    const reflector = withSession({ local_address: undefined });
    const { vxlan: _vxlan, ...interfaces } = reflector.interfaces!;
    expect(errors({ ...reflector, interfaces })).toEqual([]);
});

test("a session with only EVPN routes has no policy, because a policy selects ipv4 and ipv6 routes", () => {
    expect(errors(withSession({ import_policy: "loopbacks" }))).toEqual([
        "routing.bgp.neighbors.pe-02 has l2vpn-evpn only, but import_policy loopbacks selects ipv4 and ipv6 routes. Route targets select the EVPN routes. Remove import_policy.",
    ]);
});

test("a VXLAN is a routed tunnel to one far end or an EVPN segment in a VLAN, and it cannot have parts of the two", () => {
    const mixed = { ...school(), remote_address: "10.255.0.2", addresses: ["172.16.9.0/31"] } as unknown as EvpnVxlan;
    const tunnel = { vni: 10302, local_address: "10.255.0.3", remote_address: "10.255.0.2", access_vlan: "school" } as unknown as EvpnVxlan;
    expect(errors(withSegments({ "vxlan-school": mixed, "vxlan-tunnel": tunnel }))).toEqual([
        "interfaces.vxlan.vxlan-school.remote_address is set with evpn, but an EVPN segment is only a port of its VLAN. Remove it, because BGP finds the far VTEPs.",
        "interfaces.vxlan.vxlan-school.addresses is set with evpn, but an EVPN segment is only a port of its VLAN. Write it on a VLAN interface of access_vlan, or remove it.",
        "interfaces.vxlan.vxlan-tunnel.access_vlan is set without evpn, but a tunnel to one far end has no VLAN. Write evpn, or remove access_vlan.",
    ]);
});
