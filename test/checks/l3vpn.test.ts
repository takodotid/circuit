import { beforeAll, expect, test } from "bun:test";
import { DeviceChecks } from "../../src/checks/device";
import { L3vpnChecks } from "../../src/checks/l3vpn";
import type { Device, Neighbor } from "../../src/model";
import type { Vrf } from "../../src/config/routing";
import { Fixtures } from "../fixtures";

let pe01: Device;

beforeAll(async () => {
    pe01 = (await Fixtures.example("mpls-core"))["pe-01"]!;
});

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

const withVrfs = (vrfs: Record<string, Vrf>): Device => ({ ...pe01, routing: { ...pe01.routing, vrfs } });

function withSession(settings: Partial<Neighbor>): Device {
    const bgp = pe01.routing!.bgp!;
    const neighbors = { "pe-03": bgp.neighbors!["pe-03"]!, "pe-02": { ...bgp.neighbors!["pe-02"]!, ...settings } };
    return { ...pe01, routing: { ...pe01.routing, bgp: { ...bgp, neighbors } } };
}

test("a route distinguisher or a route target is an AS number or an IPv4 address with a number, in 6 bytes", () => {
    for (const fine of ["64500:101", "64500:4294967295", "4200000000:65535", "192.0.2.1:65535", "64500:0"])
        expect(L3vpnChecks.valueProblem(fine)).toBeUndefined();

    expect(L3vpnChecks.valueProblem("64500")).toBe(
        "has no number after a colon. Write an AS number or an IPv4 address, a colon, and a number, such as 64500:101."
    );
    expect(L3vpnChecks.valueProblem("4200000000:65536")).toBe(
        "has 65536 after AS4200000000, a 4-byte AS, but this number has a maximum of 2 bytes. Write a number from 0 to 65535."
    );
    expect(L3vpnChecks.valueProblem("192.0.2.1:70000")).toBe(
        "has 70000 after an IPv4 address, but this number has a maximum of 2 bytes. Write a number from 0 to 65535."
    );
    expect(L3vpnChecks.valueProblem("192.0.2.300:1")).toBe(
        "starts with 192.0.2.300, which is not an IPv4 address. Write an AS number or an IPv4 address, a colon, and a number, such as 64500:101."
    );
    expect(L3vpnChecks.valueProblem("0:1")).toBe(
        "starts with 0, which is not an AS number from 1 to 4294967295. Write an AS number or an IPv4 address, a colon, and a number, such as 64500:101."
    );
    expect(L3vpnChecks.valueProblem("64500:4294967296")).toBe(
        "has the number 4294967296, which is too large. Write a number from 0 to 4294967295."
    );
});

test("each VRF in an L3VPN has a different route distinguisher, and has each route target one time", () => {
    expect(errors(pe01)).toEqual([]);

    expect(
        errors(
            withVrfs({
                bank: { route_targets: { import: ["64500:101"], export: ["64500:101"] } },
                school: { route_distinguisher: "64500:102" },
                guest: { route_distinguisher: "64500:102", route_targets: {} },
                shop: { route_distinguisher: "64500:103", route_targets: { import: ["64500:103", "64500:103"] } },
            })
        )
    ).toEqual([
        "routing.vrfs.bank has route_targets without route_distinguisher, but each VPN route must have one. Write route_distinguisher, such as 64500:101.",
        'routing.vrfs.school has route_distinguisher without route_targets, thus it does not import or export VPN routes. Write route_targets: { import: ["64500:102"], export: ["64500:102"] }, or remove route_distinguisher.',
        "routing.vrfs.guest.route_distinguisher 64500:102 is also the route distinguisher of VRF school. BGP uses this value to identify their routes. Give each VRF a different value.",
        'routing.vrfs.guest.route_targets has no target. Write one or more of import and export, such as { import: ["64500:101"], export: ["64500:101"] }.',
        "routing.vrfs.shop.route_targets.import has 64500:103 two times. Remove one of them.",
    ]);

    const withoutBgp: Device = { ...pe01, routing: { ...pe01.routing, bgp: undefined } };
    expect(errors(withoutBgp)).toEqual([
        "routing.vrfs.bank is in an L3VPN, but the device does not run BGP. Write routing.bgp, with a neighbor that has vpnv4 or vpnv6 in its address_families.",
        "switching.vlans.museum.vpls: BGP finds the other PEs of the VPLS, but no BGP neighbor has l2vpn-vpls. Write a neighbor in routing.bgp, with l2vpn-vpls in its address_families.",
        "switching.vlans.library.vpls: BGP finds the other PEs of the VPLS, but no BGP neighbor has l2vpn-vpls. Write a neighbor in routing.bgp, with l2vpn-vpls in its address_families.",
    ]);
});

test("a session between IPv6 loopbacks sends VPN routes from the IPv6 transport address, with LDP for IPv6", () => {
    const overIpv6: Partial<Neighbor> = { address: "2001:db8:100:ffff::2", address_families: ["vpnv6"] };
    expect(errors(withSession({ ...overIpv6, local_address: "2001:db8:100:ffff::1" }))).toEqual([]);
    expect(errors(withSession({ ...overIpv6, local_address: "2001:db8:100:ffff::3" }))).toEqual([
        'routing.bgp.neighbors.pe-02 has vpnv6, but its local_address is 2001:db8:100:ffff::3. The far PE sends the VPN traffic to that address, and LDP has a label only for the IPv6 transport address of this router. Write local_address: "2001:db8:100:ffff::1".',
    ]);

    const session = withSession({ ...overIpv6, local_address: "2001:db8:100:ffff::1" });
    const ldp = {
        ...pe01.routing!.mpls!.ldp,
        address_families: ["ipv4"] as const,
        ipv6_transport_address: undefined,
        prefer_ipv4_transport: undefined,
    };
    const ipv4Only: Device = { ...session, routing: { ...session.routing, mpls: { ldp } } };
    expect(errors(ipv4Only)).toContain(
        "routing.bgp.neighbors.pe-02 has vpnv6 and the address 2001:db8:100:ffff::2, but LDP on this device gives labels only to IPv4 routes. Write the LSR ID of the far PE, or add ipv6 to routing.mpls.ldp.address_families."
    );
});

test("a session for VPN routes is iBGP, in the main routing table, from the LSR ID, through MPLS", () => {
    expect(errors(withSession({ remote_as: 64501 }))).toContain(
        "routing.bgp.neighbors.pe-02 has vpnv4 and l2vpn-vpls, but its remote_as is 64501. Circuit sends VPN routes only between the PEs of one AS. Write the VPN families on an iBGP neighbor, with remote_as 64500."
    );
    expect(errors(withSession({ local_address: "10.0.12.1" }))).toEqual([
        'routing.bgp.neighbors.pe-02 has vpnv4 and l2vpn-vpls, but its local_address is 10.0.12.1. The far PE sends the VPN traffic to that address, and LDP has a label only for the LSR ID of this router. Write local_address: "10.255.0.1".',
    ]);
    expect(errors(withSession({ local_address: undefined }))).toEqual([
        'routing.bgp.neighbors.pe-02 has vpnv4 and l2vpn-vpls, but it has no local_address. The far PE sends the VPN traffic to that address, and LDP has a label only for the LSR ID of this router. Write local_address: "10.255.0.1".',
    ]);
    expect(errors(withSession({ send_default_route: true }))).toEqual([
        "routing.bgp.neighbors.pe-02 has vpnv4 and l2vpn-vpls only, but send_default_route sends an ipv4 or ipv6 default route. Remove send_default_route.",
    ]);

    const withoutMpls: Device = { ...pe01, routing: { ...pe01.routing, mpls: undefined } };
    expect(errors(withoutMpls)).toContain(
        "routing.bgp.neighbors.pe-02 has vpnv4 and l2vpn-vpls, but the device has no routing.mpls. The core forwards VPN traffic by its label. Write routing.mpls.ldp."
    );
});
