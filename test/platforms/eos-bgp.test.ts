import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { EosBgp } from "../../src/platforms/eos/bgp";

function switchWith(bgp: object, routing: object = {}): Device {
    return {
        name: "edge-7060",
        site: "lab",
        platform: "eos",
        model: "DCS-7060CX-32S",
        connection: { user: "admin" },
        interfaces: {
            ethernet: { "100g-1": { addresses: ["192.0.2.0/31", "2001:db8::/127"] } },
            loopback: { core: { addresses: ["192.0.2.1/32"] } },
        },
        routing: { bgp, ...routing },
    } as Device;
}

const REJECT = "route-map circuit-reject-all deny 10";

test("a transit session has all its lines in the format of EOS, with the prefixes that the device originates", () => {
    const device = switchWith(
        {
            asn: 64500,
            originated_prefixes: ["198.51.100.0/24"],
            aggregates: [{ prefix: "198.51.100.0/24", summary_only: true }],
            neighbors: {
                "novaram-transit": {
                    address: "192.0.2.0",
                    remote_as: 64496,
                    description: "Novaram transit",
                    password: { secret: "NOVARAM_BGP" },
                    ttl_security: true,
                    bfd: true,
                    graceful_restart: true,
                    max_prefixes: { limit: 1000, warn_only: true },
                    hold_time: 90,
                    keepalive: 30,
                    import_policy: "novaram-in",
                    export_policy: "novaram-out",
                },
            },
        },
        { router_id: "192.0.2.1" }
    );

    expect(EosBgp.lines(device)).toEqual([
        "router bgp 64500",
        "   router-id 192.0.2.1",
        "   graceful-restart restart-time 300",
        "   neighbor 192.0.2.0 remote-as 64496",
        "   neighbor 192.0.2.0 description Novaram transit",
        "   neighbor 192.0.2.0 password 0 <secret:NOVARAM_BGP>",
        "   neighbor 192.0.2.0 ttl maximum-hops 0",
        "   neighbor 192.0.2.0 timers 30 90",
        "   neighbor 192.0.2.0 bfd",
        "   neighbor 192.0.2.0 graceful-restart",
        "   neighbor 192.0.2.0 maximum-routes 1000 warning-only",
        "   neighbor 192.0.2.0 route-map novaram-in in",
        "   neighbor 192.0.2.0 route-map novaram-out out",
        "   neighbor 192.0.2.0 send-community",
        "   network 198.51.100.0/24",
        "   aggregate-address 198.51.100.0/24 summary-only",
    ]);
    expect(EosBgp.refused(device)).toEqual([]);
});

test("a session without a policy denies all routes and has no route limit, because EOS stops a session at 256000 routes", () => {
    const device = switchWith({ asn: 64500, neighbors: { terramix: { address: "192.0.2.0", remote_as: 64497 } } });

    expect(EosBgp.lines(device)).toEqual([
        REJECT,
        "router bgp 64500",
        "   neighbor 192.0.2.0 remote-as 64497",
        "   neighbor 192.0.2.0 maximum-routes 0",
        "   neighbor 192.0.2.0 route-map circuit-reject-all in",
        "   neighbor 192.0.2.0 route-map circuit-reject-all out",
        "   neighbor 192.0.2.0 send-community",
    ]);
});

test("a neighbor group is a peer group, and a member has only the settings that are different", () => {
    const device = switchWith({
        asn: 64500,
        neighbor_groups: {
            transit: { remote_as: 64496, import_policy: "transit-in", export_policy: "transit-out", keepalive: 30 },
        },
        neighbors: {
            "hurricane-electric": { address: "192.0.2.0", neighbor_group: "transit", remote_as: 64496 },
            "hurricane-electric-backup": {
                address: "192.0.2.2",
                neighbor_group: "transit",
                export_policy: "backup-out",
                hold_time: 90,
                description: "Backup",
            },
        },
    });

    expect(EosBgp.lines(device)).toEqual([
        "router bgp 64500",
        "   neighbor transit peer group",
        "   neighbor transit remote-as 64496",
        "   neighbor transit maximum-routes 0",
        "   neighbor transit route-map transit-in in",
        "   neighbor transit route-map transit-out out",
        "   neighbor transit send-community",
        "   neighbor 192.0.2.0 peer group transit",
        "   neighbor 192.0.2.2 peer group transit",
        "   neighbor 192.0.2.2 description Backup",
        "   neighbor 192.0.2.2 timers 30 90",
        "   neighbor 192.0.2.2 route-map backup-out out",
    ]);
});

test("an IPv6 session is active in the IPv6 address family, and the networks of each family are in its block", () => {
    const device = switchWith({
        asn: 64500,
        originated_prefixes: ["198.51.100.0/24", "2001:db8:100::/48"],
        neighbors: {
            "terramix-v6": {
                address: "2001:DB8::1",
                remote_as: 64497,
                import_policy: "in",
                export_policy: "out",
                local_address: "2001:db8::/127",
            },
        },
    });
    const lines = EosBgp.lines(device);

    expect(lines).toContain("   neighbor 2001:db8::1 update-source Ethernet1/1");
    expect(lines.slice(lines.indexOf("   address-family ipv4"))).toEqual([
        "   address-family ipv4",
        "      network 198.51.100.0/24",
        "   address-family ipv6",
        "      neighbor 2001:db8::1 activate",
        "      network 2001:db8:100::/48",
    ]);
});

test("a session with only EVPN opens the IPv4 block, thus the IPv4 networks print there", () => {
    const device = switchWith({
        asn: 64500,
        originated_prefixes: ["198.51.100.0/24"],
        neighbors: { "novaram-rr": { address: "192.0.2.2", remote_as: 64500, address_families: ["l2vpn-evpn"] } },
    });
    const lines = EosBgp.lines(device);

    expect(lines.slice(lines.indexOf("   address-family evpn"))).toEqual([
        "   address-family evpn",
        "      neighbor 192.0.2.2 activate",
        "   address-family ipv4",
        "      no neighbor 192.0.2.2 activate",
        "      network 198.51.100.0/24",
    ]);
    expect(lines).not.toContain("   network 198.51.100.0/24");
});

test("a session with IPv4 and EVPN also moves the networks into the block of their family", () => {
    const lines = EosBgp.lines(
        switchWith({
            asn: 64500,
            originated_prefixes: ["198.51.100.0/24", "2001:db8:77::/48"],
            neighbors: { "novaram-rr": { address: "192.0.2.2", remote_as: 64500, address_families: ["ipv4", "l2vpn-evpn"] } },
        })
    );

    expect(lines.slice(lines.indexOf("   address-family evpn"))).toEqual([
        "   address-family evpn",
        "      neighbor 192.0.2.2 activate",
        "   address-family ipv4",
        "      network 198.51.100.0/24",
        "   address-family ipv6",
        "      network 2001:db8:77::/48",
    ]);
    expect(lines.filter((line) => line.startsWith("   network "))).toEqual([]);
});

test("a session in a VRF has all its lines in the block of the VRF, and its group is not a peer group", () => {
    const device = switchWith(
        {
            asn: 64500,
            neighbor_groups: {
                customers: { remote_as: 64498, import_policy: "customer-in", export_policy: "customer-out", vrf: "aluxis" },
            },
            neighbors: {
                "novaram-edge": { address: "192.0.2.10", neighbor_group: "customers", description: "Novaram" },
                "novaram-edge-v6": { address: "2001:db8:a::1", neighbor_group: "customers" },
            },
        },
        { router_id: "192.0.2.1", vrfs: { aluxis: {} } }
    );

    expect(EosBgp.lines(device)).toEqual([
        "router bgp 64500",
        "   router-id 192.0.2.1",
        "   vrf aluxis",
        "      router-id 192.0.2.1",
        "      neighbor 192.0.2.10 remote-as 64498",
        "      neighbor 192.0.2.10 description Novaram",
        "      neighbor 192.0.2.10 maximum-routes 0",
        "      neighbor 192.0.2.10 route-map customer-in in",
        "      neighbor 192.0.2.10 route-map customer-out out",
        "      neighbor 192.0.2.10 send-community",
        "      neighbor 2001:db8:a::1 remote-as 64498",
        "      neighbor 2001:db8:a::1 maximum-routes 0",
        "      neighbor 2001:db8:a::1 route-map customer-in in",
        "      neighbor 2001:db8:a::1 route-map customer-out out",
        "      neighbor 2001:db8:a::1 send-community",
        "      address-family ipv6",
        "         neighbor 2001:db8:a::1 activate",
    ]);
});

test("a route reflector, a confederation, and multihop give the lines that EOS prints for them", () => {
    const device = switchWith({
        asn: 65001,
        cluster_id: "192.0.2.100",
        confederation: { identifier: 64500, member_as: [65005, 65003, 65002] },
        neighbors: {
            "core-02": { address: "192.0.2.2", remote_as: 65001, route_reflector_client: true, send_default_route: true, passive: true },
            "terramix-rs": { address: "203.0.113.9", remote_as: 64497, multihop: true, local_address: "192.0.2.1" },
        },
    });
    const lines = EosBgp.lines(device);

    expect(lines).toContain("   bgp confederation identifier 64500");
    expect(lines).toContain("   bgp confederation peers 65002-65003 65005");
    expect(lines).toContain("   bgp cluster-id 192.0.2.100");
    expect(lines).toContain("   neighbor 192.0.2.2 route-reflector-client");
    expect(lines).toContain("   neighbor 192.0.2.2 default-originate");
    expect(lines).toContain("   neighbor 192.0.2.2 passive");
    expect(lines).toContain("   neighbor 203.0.113.9 ebgp-multihop");
    expect(lines).toContain("   neighbor 203.0.113.9 update-source Loopback0");
});

test("without BGP, or without an AS number for it, the render is empty", () => {
    expect(EosBgp.lines({ ...switchWith({}), routing: {} } as Device)).toEqual([]);

    const noAs = switchWith({ neighbors: { terramix: { address: "192.0.2.0", remote_as: 64497 } } });
    expect(EosBgp.lines(noAs)).toEqual([]);
    expect(EosBgp.refused(noAs)).toEqual(["routing.bgp.asn: The AS number is missing. Write it here or in circuit.ts."]);
});

test("Circuit rejects the settings that EOS cannot accept, and tells the user the correction", () => {
    const device = switchWith(
        {
            asn: 64500,
            originated_prefixes: ["198.51.100.0/24"],
            neighbor_groups: { transit: { remote_as: 64496, passive: true, address_families: ["ipv4", "vpnv4"] } },
            neighbors: {
                provider: { address: "192.0.2.0", neighbor_group: "transit", role: "provider", passive: false },
                "stub-v6": { address: "2001:db8::1", remote_as: 64497, address_families: ["ipv4"], local_address: "203.0.113.77" },
                limited: {
                    address: "192.0.2.4",
                    remote_as: 64497,
                    max_prefixes: { limit: 10, restart_after: 600 },
                    bfd: true,
                    multihop: true,
                },
                table: { address: "192.0.2.6", remote_as: 64497, routing_table: "transit-only", keepalive: 30, hold_time: 90 },
                aluxis: { address: "192.0.2.10", remote_as: 64498, vrf: "aluxis" },
            },
        },
        { router_id: "2001:db8::1" }
    );

    expect(EosBgp.refused(device)).toEqual([
        "routing.bgp.neighbor_groups.transit.address_families vpnv4: Circuit does not build VPN routes on EOS at this time. Remove vpnv4.",
        "routing.bgp.neighbors.provider.role provider: EOS has no BGP roles (RFC 9234). Remove role, and prevent route leaks with import_policy and export_policy.",
        "routing.bgp.neighbors.provider.passive false: The group transit has true. EOS keeps the setting of a group, and Circuit does not build an override at this time. Remove passive from the group, and write it on the neighbors that need it.",
        "routing.bgp.neighbors.stub-v6.local_address 203.0.113.77: No port or interface of this device has this address. EOS uses an interface as the source of a session. Write the address of an interface.",
        "routing.bgp.neighbors.stub-v6.address_families ipv4: A session to an ipv6 address needs an ipv4 next hop for ipv4 routes. Circuit has no key for this. Write a session for each family.",
        "routing.bgp.neighbors.limited.max_prefixes: At its route limit, EOS keeps a session closed until `clear ip bgp`. Arista does not tell if a restart timer opens it again. Write a number, or `warn_only: true`.",
        "routing.bgp.neighbors.limited.bfd: Circuit does not build BFD on a multihop session on EOS at this time. Remove bfd, or remove multihop.",
        "routing.bgp.neighbors.table.routing_table transit-only: EOS routes in VRFs, not in tables. Write vrf with a VRF of routing.vrfs.",
        "routing.bgp.originated_prefixes: A neighbor is in VRF aluxis. EOS accepts this key only for BGP in the default table, and Circuit does not build it for a VRF at this time.",
    ]);
});

test("Circuit rejects timers above the maximum of EOS, and a link-local address with its interface", () => {
    const timers = { keepalive: 3601, hold_time: 7201 };
    const device = switchWith({ asn: 64500, neighbors: { terramix: { address: "fe80::1%100g-1", remote_as: 64497, ...timers } } });

    expect(EosBgp.refused(device)).toEqual([
        "routing.bgp.neighbors.terramix.keepalive 3601: EOS accepts 0 to 3600 seconds.",
        "routing.bgp.neighbors.terramix.hold_time 7201: EOS accepts 0, or 3 to 7200 seconds.",
        "routing.bgp.neighbors.terramix.address fe80::1%100g-1: The address has a scope. EOS writes the interface differently, and Circuit does not build that at this time.",
    ]);
});

test("Circuit rejects one timer without the other, because EOS sets the keepalive and the hold time in one line", () => {
    const device = switchWith({ asn: 64500, neighbors: { terramix: { address: "192.0.2.0", remote_as: 64497, hold_time: 90 } } });

    expect(EosBgp.refused(device)).toEqual([
        "routing.bgp.neighbors.terramix.hold_time: EOS sets the two timers in one line. Write keepalive and hold_time.",
    ]);
});

test("an EVPN session is active in the EVPN family, and is not in the IPv4 family when it has no IPv4 routes", () => {
    const device = switchWith({
        asn: 64500,
        neighbors: {
            "novaram-rr": {
                address: "192.0.2.2",
                remote_as: 64500,
                address_families: ["l2vpn-evpn"],
                import_policy: "in",
                export_policy: "out",
            },
            "novaram-both": {
                address: "192.0.2.3",
                remote_as: 64500,
                address_families: ["ipv4", "l2vpn-evpn"],
                import_policy: "in",
                export_policy: "out",
            },
            "novaram-v6": {
                address: "2001:db8::1",
                remote_as: 64500,
                address_families: ["l2vpn-evpn"],
                import_policy: "in",
                export_policy: "out",
            },
        },
    });
    const lines = EosBgp.lines(device);

    expect(lines.slice(lines.indexOf("   address-family evpn"))).toEqual([
        "   address-family evpn",
        "      neighbor 192.0.2.2 activate",
        "      neighbor 192.0.2.3 activate",
        "      neighbor 2001:db8::1 activate",
        "   address-family ipv4",
        "      no neighbor 192.0.2.2 activate",
    ]);
    expect(EosBgp.refused(device)).toEqual([]);
});

test("a session with only EVPN has no route map that denies all, because it also denies the EVPN routes", () => {
    const device = switchWith({
        asn: 64500,
        neighbors: {
            "novaram-rr": { address: "192.0.2.2", remote_as: 64500, address_families: ["l2vpn-evpn"] },
            "novaram-both": { address: "192.0.2.3", remote_as: 64500, address_families: ["ipv4", "l2vpn-evpn"] },
        },
    });
    const maps = EosBgp.lines(device).filter((line) => line.includes(" route-map "));

    expect(maps).toEqual([
        "   neighbor 192.0.2.3 route-map circuit-reject-all in",
        "   neighbor 192.0.2.3 route-map circuit-reject-all out",
    ]);
});

test("Circuit rejects EVPN routes in a session of a VRF, because EOS sends them only in the default table", () => {
    const device = switchWith({
        asn: 64500,
        neighbors: { aluxis: { address: "192.0.2.10", remote_as: 64498, vrf: "aluxis", address_families: ["l2vpn-evpn"] } },
    });

    expect(EosBgp.refused(device)).toEqual([
        "routing.bgp.neighbors.aluxis.address_families l2vpn-evpn: The session is in VRF aluxis. EOS sends EVPN routes only in the default table. Remove l2vpn-evpn, or remove vrf.",
    ]);
});
