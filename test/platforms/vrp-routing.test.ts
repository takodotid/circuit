import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const options = { secrets: false, rollback: 10 };
const base = Fixtures.device("single-site--switch");
const plan = (desired: string, current: string) => vrp.plan(desired, current, options);

function routed(routing: Device["routing"], interfaces: Device["interfaces"] = {}): Device {
    return {
        ...base,
        switching: { ...base.switching, vlans: { ...base.switching!.vlans, "ctest-a": { id: 3981 } } },
        interfaces: {
            ...base.interfaces,
            vlan_interface: {
                ...base.interfaces!.vlan_interface,
                "ctest-a": { vlan: "ctest-a", addresses: ["192.0.2.1/28", "2001:db8:3981::1/64"] },
            },
            ...interfaces,
        },
        routing: { ...base.routing, ...routing },
    };
}

test("a static route through an interface gives the interface before its next hop, and VRP writes it after the interfaces", () => {
    const device = routed({
        static_routes: [
            ...base.routing!.static_routes!,
            { prefix: "198.51.100.0/24", next_hop: "192.0.2.2", interface: "ctest-a" },
            { prefix: "2001:db8:1::/48", next_hop: "fe80::2", interface: "ctest-a" },
        ],
    });
    const rendered = vrp.render(device);

    expect(rendered).toContain("ip route-static 198.51.100.0 255.255.255.0 Vlanif3981 192.0.2.2\n");
    expect(rendered).toContain("ipv6 route-static 2001:DB8:1:: 48 Vlanif3981 FE80::2\n");
    expect(vrp.unsupported(device)).toEqual([]);

    const titles = plan(rendered, vrp.render(base)).steps.map((step) => step.title);
    expect(titles.indexOf("Static routes through interfaces")).toBe(titles.indexOf("interface Vlanif3981") + 1);
    expect(plan(vrp.render(base), rendered).steps.slice(0, 2)).toEqual([
        {
            title: "Static routes through interfaces, removed",
            show: [
                "- ipv6 route-static 2001:DB8:1:: 48 Vlanif3981 FE80::2",
                "- ip route-static 198.51.100.0 255.255.255.0 Vlanif3981 192.0.2.2",
            ],
            send: [
                "undo ipv6 route-static 2001:DB8:1:: 48 Vlanif3981 FE80::2",
                "undo ip route-static 198.51.100.0 255.255.255.0 Vlanif3981 192.0.2.2",
            ],
        },
        {
            title: "VLANs no longer used",
            show: ["- interface Vlanif3981", "- vlan 3981", "- vlan batch 3981"],
            send: ["undo interface Vlanif3981", "undo vlan batch 3981"],
        },
    ]);

    const watched = routed({
        bfd: { interval: 300, multiplier: 3 },
        static_routes: [{ prefix: "198.51.100.0/24", next_hop: "192.0.2.2", interface: "ctest-a", bfd: true }],
    });
    expect(vrp.unsupported(watched)).toEqual([
        "routing.static_routes 198.51.100.0/24 bfd with interface: This is not tested on a switch. Remove one of the two.",
    ]);
});

test("loopbacks get numbers from LoopBack0 in the sequence of the configuration, with OSPF, and a BGP session can start from one", () => {
    const device = routed(
        {
            router_id: "192.0.2.250",
            ospf: { areas: { "0.0.0.0": { interfaces: { "ctest-lo": { passive: true, cost: 10 } } } } },
            bgp: { asn: 64500, neighbors: { member: { address: "192.0.2.3", remote_as: 64500, local_address: "192.0.2.250" } } },
        },
        {
            loopback: {
                "ctest-lo": { description: "ctest loopback", addresses: ["192.0.2.250/32", "2001:db8:39::1/128"] },
                second: { addresses: ["192.0.2.251/32"] },
            },
        }
    );
    const rendered = vrp.render(device);

    expect(rendered).toContain(
        "interface LoopBack0\n description ctest loopback\n ipv6 enable\n ip address 192.0.2.250 255.255.255.255\n ipv6 address 2001:DB8:39::1/128\n ospf cost 10\n#"
    );
    expect(rendered).toContain("interface LoopBack1\n ip address 192.0.2.251 255.255.255.255\n#");
    expect(rendered).toContain(" silent-interface LoopBack0\n");
    expect(rendered).toContain(" peer 192.0.2.3 connect-interface LoopBack0 192.0.2.250\n");
    expect(vrp.unsupported(device)).toEqual([]);

    const vrrp = routed({}, { loopback: { "ctest-lo": { addresses: ["192.0.2.250/32"], vrrp: [{ id: 1, address: "192.0.2.249" }] } } });
    expect(vrp.unsupported(vrrp)).toContain(
        "interfaces.loopback.ctest-lo.vrrp: On VRP, Circuit writes VRRP only on VLAN interfaces and routed ports. Remove vrrp."
    );
});

const PRINTED_TUNNEL = [
    "interface Tunnel0",
    " description ctest tunnel",
    " ipv6 enable",
    " ip address 192.0.2.37 255.255.255.252",
    " ipv6 address 2001:DB8:3982::1/64",
    " tunnel-protocol gre",
    " source 192.0.2.250",
    " destination 203.0.113.1",
    "#",
].join("\n");

test("GRE tunnels get numbers from Tunnel0, and send their protocol and their endpoints before their addresses", () => {
    const tunnel = { description: "ctest tunnel", local_address: "192.0.2.250", remote_address: "203.0.113.1" } as const;
    const device = routed(
        {
            static_routes: [
                { prefix: "203.0.113.0/24", blackhole: true },
                { prefix: "198.18.0.0/24", interface: "ctest-gre" },
            ],
        },
        {
            loopback: { "ctest-lo": { addresses: ["192.0.2.250/32"] } },
            gre: { "ctest-gre": { ...tunnel, addresses: ["192.0.2.37/30", "2001:db8:3982::1/64"] } },
        }
    );
    const rendered = vrp.render(device);
    const block = rendered.slice(rendered.indexOf("interface Tunnel0"), rendered.indexOf("#", rendered.indexOf("interface Tunnel0")) + 1);

    expect(block.split("\n")).toEqual([
        "interface Tunnel0",
        " description ctest tunnel",
        " tunnel-protocol gre",
        " source 192.0.2.250",
        " destination 203.0.113.1",
        " ipv6 enable",
        " ip address 192.0.2.37 255.255.255.252",
        " ipv6 address 2001:DB8:3982::1/64",
        "#",
    ]);
    expect(rendered).toContain("ip route-static 198.18.0.0 255.255.255.0 Tunnel0\n");
    expect(plan(rendered, rendered.replace(block, PRINTED_TUNNEL)).steps).toEqual([]);
    expect(vrp.unsupported(device)).toEqual([]);

    const overIpv6 = routed({}, { gre: { "ctest-gre": { local_address: "2001:db8:39::1", remote_address: "2001:db8:ffff::1" } } });
    expect(vrp.unsupported(overIpv6)).toContain(
        "interfaces.gre.ctest-gre, GRE between IPv6 addresses: Circuit cannot do this on VRP at this time. Write IPv4 addresses."
    );
    const inVrf = routed({ vrfs: { ctest: {} } }, { gre: { "ctest-gre": { ...tunnel, vrf: "ctest" } } });
    expect(vrp.unsupported(inVrf)).toContain("interfaces.gre.ctest-gre.vrf: A GRE tunnel in a VRF is not tested on a switch. Remove vrf.");
});

test("VRP rejects a routed port without reserved VLANs, a bridge, and a VLAN interface on an inner VLAN, with the answer of the switch", () => {
    const device = routed(
        {},
        {
            ethernet: { ...base.interfaces!.ethernet, "sfp-48": { addresses: ["192.0.2.33/30"] } },
            vlan_interface: { inner: { vlan: "home", inner_vlan_id: 100, addresses: ["192.0.2.65/28"] } },
            bridge: { both: { member_interfaces: ["inner"] } },
        }
    );

    expect(vrp.unsupported(device)).toEqual(
        expect.arrayContaining([
            "interfaces.bridge.both, a bridge: A bridge domain on a CloudEngine binds one VLAN without a VLAN interface. Remove the bridge.",
            "interfaces.ethernet.sfp-48.addresses, a routed port: The switch must have a range of VLANs that only routed ports use. The range must not contain a VLAN of the switch. Write switching.reserved_vlans, such as { min: 4000, max: 4063 }.",
            "interfaces.vlan_interface.inner.inner_vlan_id: A VLAN interface on V200R005 cannot terminate an inner VLAN, and Circuit cannot write a sub-interface of a routed port at this time. Remove inner_vlan_id.",
        ])
    );
});

const sent = (desired: string, current: string) => plan(desired, current).steps.flatMap((step) => step.send);

function sessions(settings: Record<string, unknown>, bgp: Record<string, unknown> = {}): Device {
    return routed({
        router_id: "192.0.2.250",
        bgp: {
            asn: 65001,
            ...bgp,
            neighbors: {
                transit: { address: "192.0.2.2", remote_as: 64496, ...settings },
                member: { address: "192.0.2.3", remote_as: 65002, ...settings },
            },
        },
    });
}

test("GTSM is valid-ttl-hops 1, and VRP removes it without its value", () => {
    const rendered = vrp.render(sessions({ ttl_security: true }));

    expect(rendered).toContain(" peer 192.0.2.2 valid-ttl-hops 1\n");
    expect(sent(vrp.render(sessions({})), rendered)).toEqual([
        "bgp 65001",
        "undo peer 192.0.2.3 valid-ttl-hops",
        "undo peer 192.0.2.2 valid-ttl-hops",
        "quit",
    ]);
});

test("a default route to a neighbor is default-route-advertise in its family, and the switch prints it with a space after it", () => {
    const rendered = vrp.render(sessions({ send_default_route: true }));

    expect(rendered).toContain("  peer 192.0.2.2 default-route-advertise\n");
    expect(plan(rendered, rendered.replace(/default-route-advertise\n/g, "default-route-advertise \n")).steps).toEqual([]);
    expect(sent(vrp.render(sessions({})), rendered)).toEqual([
        "bgp 65001",
        "ipv4-family unicast",
        "undo peer 192.0.2.3 default-route-advertise",
        "undo peer 192.0.2.2 default-route-advertise",
        "quit",
        "quit",
    ]);
});

test("graceful restart is one setting for all sessions, and thus VRP rejects it on only some neighbors", () => {
    expect(vrp.render(sessions({ graceful_restart: true }))).toContain("bgp 65001\n router-id 192.0.2.250\n graceful-restart\n");

    const some = sessions({});
    some.routing!.bgp!.neighbors!.transit!.graceful_restart = true;
    expect(vrp.unsupported(some)).toEqual([
        "routing.bgp.neighbors.transit.graceful_restart, but not on member: The switch enables it for all sessions together. Set it on all neighbors or on no neighbor.",
    ]);
});

test("VRP writes an aggregate in the view of its family, and removes it by its address and mask", () => {
    const aggregated = (summaryOnly: boolean) =>
        sessions(
            {},
            {
                originated_prefixes: ["198.51.100.0/25", "2001:db8:100::/48"],
                aggregates: [
                    { prefix: "198.51.100.0/24", ...(summaryOnly ? { summary_only: true } : {}) },
                    { prefix: "2001:db8:100::/40" },
                ],
            }
        );
    const rendered = vrp.render(aggregated(true));

    expect(rendered).toContain("  aggregate 198.51.100.0 255.255.255.0 detail-suppressed\n");
    expect(rendered).toContain(" ipv6-family unicast\n  network 2001:DB8:100:: 48\n  aggregate 2001:DB8:100:: 40\n");
    const printed = rendered.replace(
        "  network 198.51.100.0 255.255.255.128\n  aggregate 198.51.100.0 255.255.255.0 detail-suppressed\n",
        "  aggregate 198.51.100.0 255.255.255.0 detail-suppressed  \n  network 198.51.100.0 255.255.255.128\n"
    );
    expect(printed).not.toBe(rendered);
    expect(plan(rendered, printed).steps).toEqual([]);
    expect(sent(vrp.render(aggregated(false)), rendered)).toEqual([
        "bgp 65001",
        "ipv4-family unicast",
        "undo aggregate 198.51.100.0 255.255.255.0",
        "aggregate 198.51.100.0 255.255.255.0",
        "quit",
        "quit",
    ]);
});

test("a confederation is its identifier and its other member ASes, after the router ID", () => {
    const confederation = (members: number[]) => sessions({}, { confederation: { identifier: 64500, member_as: members } });
    const rendered = vrp.render(confederation([65002, 65003]));

    expect(rendered).toContain("bgp 65001\n router-id 192.0.2.250\n confederation id 64500\n confederation peer-as 65002 65003\n");
    expect(vrp.render(confederation([]))).not.toContain("peer-as");
    expect(sent(vrp.render(confederation([65002])), rendered)).toEqual([
        "bgp 65001",
        "undo confederation peer-as 65002 65003",
        "confederation peer-as 65002",
        "quit",
    ]);
    expect(sent(vrp.render(sessions({})), vrp.render(confederation([])))).toEqual(["bgp 65001", "undo confederation id", "quit"]);
});

test("VRP rejects BGP roles and route origin validation, because V200R005 does not have them", () => {
    const device = sessions({ role: "customer" });
    device.routing!.rpki = [{ address: "192.0.2.100", port: 323 }];

    expect(vrp.unsupported(device)).toEqual([
        "routing.rpki: V200R005 has no route origin validation. Remove rpki.",
        "routing.bgp.neighbors.transit.role: V200R005 has no BGP roles. Remove role.",
        "routing.bgp.neighbors.member.role: V200R005 has no BGP roles. Remove role.",
    ]);
});

test("OSPF in a VRF is its process with vpn-instance, and VRP removes it by its number", () => {
    const device = routed(
        {
            vrfs: { ctest: {} },
            router_id: "192.0.2.251",
            ospf: { vrf: "ctest", redistribute: ["static"], areas: { "0.0.0.0": { interfaces: { "ctest-b": { cost: 20 } } } } },
        },
        { vlan_interface: { "ctest-b": { vlan: "home", vrf: "ctest", addresses: ["192.0.2.17/28"] } } }
    );
    const rendered = vrp.render(device);

    expect(rendered).toContain(
        "ospf 1 router-id 192.0.2.251 vpn-instance ctest\n import-route static\n area 0.0.0.0\n  network 192.0.2.16 0.0.0.15\n#"
    );
    expect(vrp.unsupported(device)).toEqual([]);
    expect(sent(vrp.render(base), rendered)).toContain("undo ospf 1");
});

test("VRP writes all lines of a VRF session in the view of the VRF, without enable, together with the originated prefixes", () => {
    const device = (remoteAs: number) =>
        routed(
            {
                vrfs: { ctest: {} },
                router_id: "192.0.2.251",
                bgp: {
                    asn: 64500,
                    originated_prefixes: ["198.51.100.0/25"],
                    neighbors: {
                        main: { address: "192.0.2.2", remote_as: 64496 },
                        tenant: {
                            address: "192.0.2.18",
                            remote_as: remoteAs,
                            vrf: "ctest",
                            local_address: "192.0.2.17",
                            ttl_security: true,
                        },
                    },
                },
            },
            { vlan_interface: { "ctest-b": { vlan: "home", vrf: "ctest", addresses: ["192.0.2.17/28"] } } }
        );
    const rendered = vrp.render(device(64497));

    expect(rendered).toContain(
        [
            " ipv4-family vpn-instance ctest",
            "  network 198.51.100.0 255.255.255.128",
            "  peer 192.0.2.18 as-number 64497",
            "  peer 192.0.2.18 connect-interface Vlanif20 192.0.2.17",
            "  peer 192.0.2.18 valid-ttl-hops 1",
            "  peer 192.0.2.18 route-policy circuit-reject-all import",
            "  peer 192.0.2.18 route-policy circuit-reject-all export",
            "  peer 192.0.2.18 advertise-community",
            "#",
        ].join("\n")
    );
    expect(vrp.unsupported(device(64497))).toEqual([]);

    expect(sent(vrp.render(device(64498)), rendered)).toEqual([
        "bgp 64500",
        "ipv4-family vpn-instance ctest",
        "undo peer 192.0.2.18",
        "peer 192.0.2.18 as-number 64498",
        "peer 192.0.2.18 connect-interface Vlanif20 192.0.2.17",
        "peer 192.0.2.18 valid-ttl-hops 1",
        "peer 192.0.2.18 route-policy circuit-reject-all import",
        "peer 192.0.2.18 route-policy circuit-reject-all export",
        "peer 192.0.2.18 advertise-community",
        "quit",
        "quit",
    ]);
});

test("OSPF on a tunnel or a loopback is point-to-point, which the switch does not print, and has no other network type", () => {
    const device = (network: "point-to-point" | "broadcast") =>
        routed(
            {
                static_routes: [{ prefix: "203.0.113.0/24", blackhole: true }],
                router_id: "192.0.2.250",
                ospf: {
                    areas: {
                        "0.0.0.0": {
                            interfaces: { "ctest-gre": { cost: 30, network }, "ctest-lo": { passive: true, network: "point-to-point" } },
                        },
                    },
                },
            },
            {
                loopback: { "ctest-lo": { addresses: ["192.0.2.250/32"] } },
                gre: { "ctest-gre": { local_address: "192.0.2.250", remote_address: "203.0.113.1", addresses: ["192.0.2.37/30"] } },
            }
        );
    const rendered = vrp.render(device("point-to-point"));

    expect(rendered).toContain(" destination 203.0.113.1\n ip address 192.0.2.37 255.255.255.252\n ospf cost 30\n#");
    expect(rendered).toContain("interface LoopBack0\n ip address 192.0.2.250 255.255.255.255\n#");
    expect(vrp.unsupported(device("point-to-point"))).toEqual([]);
    expect(vrp.unsupported(device("broadcast"))).toEqual([
        "routing.ospf.areas.0.0.0.0.interfaces.ctest-gre.network broadcast: The switch runs OSPF on a tunnel or a loopback only as point-to-point. Write point-to-point.",
    ]);
});

test("VRP removes the previous IPv6 address before the new one, but a VRRP group gets its new address before VRP removes the previous address", () => {
    const withAddresses = (ipv6: "2001:db8:3981::1/64" | "2001:db8:3982::1/64", vrrp: "192.0.2.6" | "192.0.2.5") =>
        routed(
            {},
            {
                vlan_interface: {
                    ...base.interfaces!.vlan_interface,
                    "ctest-a": { vlan: "ctest-a", addresses: ["192.0.2.1/28", ipv6], vrrp: [{ id: 1, address: vrrp, priority: 120 }] },
                },
            }
        );
    const before = vrp.render(withAddresses("2001:db8:3981::1/64", "192.0.2.6"));

    expect(sent(vrp.render(withAddresses("2001:db8:3982::1/64", "192.0.2.5")), before)).toEqual([
        "interface Vlanif3981",
        "vrrp vrid 1 virtual-ip 192.0.2.5",
        "undo vrrp vrid 1 virtual-ip 192.0.2.6",
        "undo ipv6 address 2001:DB8:3981::1/64",
        "ipv6 address 2001:DB8:3982::1/64",
        "quit",
    ]);
});
