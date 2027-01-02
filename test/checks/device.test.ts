import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, Ipsec, NatRule } from "../../src/model";
import { Fixtures } from "../fixtures";

const router = Fixtures.device("platforms--example-router");

const messages = (device: Device) => Checks.run([device], undefined).map((finding) => finding.message);

test("a MAC limit is an integer above 0, and an ethertype filter has each type one time", () => {
    const [port, settings] = Object.entries(router.interfaces?.ethernet ?? {})[0]!;
    const device: Device = {
        ...router,
        interfaces: {
            ...router.interfaces,
            ethernet: { ...router.interfaces?.ethernet, [port]: { ...settings, mac_limit: 0, ethertypes: ["ipv4", "ipv4"] } },
            lag: { ...router.interfaces?.lag, members: { mac_limit: 1.5, ethertypes: [] } },
        },
    };

    expect(messages(device)).toEqual(
        expect.arrayContaining([
            `interfaces.ethernet.${port}.mac_limit 0 is not an integer of 1 or more.`,
            `interfaces.ethernet.${port}.ethertypes has the same ethertype two times. Remove one of them.`,
            "interfaces.lag.members.mac_limit 1.5 is not an integer of 1 or more.",
            "interfaces.lag.members.ethertypes is empty, thus the port discards all frames. Write the ethertypes that the port accepts, or remove it.",
        ])
    );
});

test("a port that binds hosts is an access port, and it has each MAC address and each IP address one time, in a valid format", () => {
    const [port, settings] = Object.entries(router.interfaces?.ethernet ?? {})[0]!;
    const device: Device = {
        ...router,
        interfaces: {
            ...router.interfaces,
            ethernet: {
                ...router.interfaces?.ethernet,
                [port]: {
                    ...settings,
                    bound_to: [
                        { mac: "02:00:00:00:00:01", addresses: ["192.0.2.10", "192.0.2.9/29", "fe80::1"] },
                        { mac: "02:00:00:00:00:01", addresses: ["192.0.2.10"] },
                        { mac: "01:00:5e:00:00:01", addresses: [] },
                        { mac: "02:00:00:00:00:0g", addresses: [] },
                    ],
                },
            },
            lag: { ...router.interfaces?.lag, members: { access_vlan: "lan", bound_to: [] } },
        },
    };
    const where = `interfaces.ethernet.${port}.bound_to`;

    expect(messages(device)).toEqual(
        expect.arrayContaining([
            `${where} is on a port that is not an access port. Write access_vlan, or remove bound_to.`,
            `${where}[0].addresses 192.0.2.9/29 has bits after its length. Write 192.0.2.8/29.`,
            `${where}[0].addresses fe80::1 is a link-local address, and the port always accepts these. Remove it.`,
            `${where}[1].mac 02:00:00:00:00:01 is in the list two times. Remove one of them.`,
            `${where}[1].addresses 192.0.2.10 is on the port two times. Remove one of them.`,
            `${where}[2].mac 01:00:5e:00:00:01 is a multicast address, and a host cannot send from it. Write the MAC address of the host.`,
            `${where}[3].mac '02:00:00:00:00:0g' is not a MAC address, such as 02:00:00:00:00:01.`,
            "interfaces.lag.members.bound_to is empty, thus the port discards all frames. Write the hosts of the port, or remove it.",
        ])
    );
});

test("a static route with bfd needs `next_hop`, because BFD monitors that address", () => {
    const viaInterface: Device = {
        ...router,
        routing: { ...router.routing, static_routes: [{ prefix: "198.51.100.128/25", interface: "uplink", bfd: true }] },
    };

    expect(messages(viaInterface)).toContain(
        "routing.static_routes 198.51.100.128/25 has bfd, but no next_hop for BFD to monitor. Write next_hop, or remove bfd."
    );
});

test("the error for a next hop with an interface after % shows the key for the interface", () => {
    const device: Device = {
        ...router,
        routing: { ...router.routing, static_routes: [{ prefix: "::/0", next_hop: "fe80::1%ether1" }] },
    };

    expect(messages(device)).toContain(
        'routing.static_routes ::/0 next_hop fe80::1%ether1 has an interface after the %. Write next_hop: "fe80::1", and write interface: "ether1".'
    );
});

test("a blackhole route has no `next_hop` and no interface", () => {
    const routes: Device["routing"] = {
        ...router.routing,
        static_routes: [
            { prefix: "198.51.100.0/24", blackhole: true, next_hop: "192.0.2.1" },
            { prefix: "198.51.100.0/25", blackhole: true, interface: "uplink" },
            { prefix: "2001:db8::/32", blackhole: true, next_hop: "2001:db8:1::1", interface: "uplink" },
            { prefix: "203.0.113.0/24", blackhole: true },
        ],
    };
    const firewall = Fixtures.device("platforms--example-firewall");
    const management: NonNullable<Device["system"]>["vdoms"] = {
        management: {
            name: "mgmt",
            interfaces: ["mgmt-1"],
            static_routes: [{ prefix: "0.0.0.0/0", blackhole: true, interface: "mgmt-1" }],
        },
    };

    const found = [
        ...messages({ ...router, routing: routes }),
        ...messages({ ...firewall, system: { ...firewall.system, vdoms: management } }),
    ].filter((message) => message.includes("blackhole"));

    expect(found).toEqual([
        "routing.static_routes 198.51.100.0/24 has blackhole and next_hop. To discard the traffic, remove next_hop. To forward it, remove blackhole.",
        "routing.static_routes 198.51.100.0/25 has blackhole and interface. To discard the traffic, remove interface. To forward it, remove blackhole.",
        "routing.static_routes 2001:db8::/32 has blackhole and next_hop and interface. To discard the traffic, remove next_hop and interface. To forward it, remove blackhole.",
        "system.vdoms.management.static_routes 0.0.0.0/0 has blackhole and interface. To discard the traffic, remove interface. To forward it, remove blackhole.",
    ]);
});

test("`ttl_security` with multihop is an error, and a group that has the two gives one error", () => {
    const bgp = router.routing!.bgp!;
    const device: Device = {
        ...router,
        routing: {
            ...router.routing,
            bgp: {
                ...bgp,
                neighbor_groups: { ...bgp.neighbor_groups, controllers: { remote_as: 64512, multihop: true, ttl_security: true } },
                neighbors: {
                    ...bgp.neighbors,
                    "controller-1": { address: "198.51.100.7", neighbor_group: "controllers" },
                    "controller-2": { address: "198.51.100.8", neighbor_group: "controllers", multihop: false },
                    cogent: { address: "203.0.113.5", neighbor_group: "upstream", multihop: true, ttl_security: true },
                },
            },
        },
    };

    expect(messages(device).filter((message) => message.includes("has ttl_security and multihop"))).toEqual([
        "routing.bgp.neighbor_groups.controllers has ttl_security and multihop, but a packet that comes through a router does not have TTL 255. Remove ttl_security. If the neighbor is directly connected, remove multihop.",
        "routing.bgp.neighbors.cogent has ttl_security and multihop, but a packet that comes through a router does not have TTL 255. Remove ttl_security. If the neighbor is directly connected, remove multihop.",
    ]);
});

test("an eBGP neighbor needs multihop if no network of the device in its VRF contains its address", () => {
    const bgp = router.routing!.bgp!;
    const device: Device = {
        ...router,
        routing: {
            ...router.routing,
            bgp: {
                ...bgp,
                neighbor_groups: { ...bgp.neighbor_groups, far: { remote_as: 64501, multihop: true } },
                neighbors: {
                    "on-uplink": { address: "203.0.113.1", remote_as: 64501 },
                    "link-local": { address: "fe80::1", remote_as: 64501 },
                    far: { address: "198.51.100.200", remote_as: 64501 },
                    "far-multihop": { address: "198.51.100.201", remote_as: 64501, multihop: true },
                    "far-group": { address: "198.51.100.202", neighbor_group: "far" },
                    "far-gtsm": { address: "198.51.100.203", remote_as: 64501, ttl_security: true },
                    "far-ibgp": { address: "198.51.100.204", remote_as: 64500 },
                    "uplink-in-guests": { address: "203.0.113.1", remote_as: 64501, vrf: "guests" },
                },
            },
        },
    };

    expect(messages(device).filter((message) => message.includes("is not in a network of this device"))).toEqual([
        "routing.bgp.neighbors.far: 198.51.100.200 is not in a network of this device, thus the eBGP session does not start. Correct the address. If there is a router between this device and AS64501, write multihop: true.",
        "routing.bgp.neighbors.far-gtsm: 198.51.100.203 is not in a network of this device, thus the eBGP session does not start. Correct the address, because ttl_security is only for a directly connected neighbor.",
        "routing.bgp.neighbors.uplink-in-guests: 203.0.113.1 is not in a network of this device in VRF guests, thus the eBGP session does not start. Correct the address. If there is a router between this device and AS64501, write multihop: true.",
    ]);
});

test("an aggregate is an error when no export accepts it, or when it contains no route", () => {
    const device = Fixtures.device("platforms--example-aggregation-switch");
    const bgp = device.routing!.bgp!;
    const found = (changed: Device) => messages(changed).filter((message) => message.startsWith("routing.bgp.aggregates"));
    const withAggregates = (aggregates: NonNullable<typeof bgp.aggregates>, neighbors = bgp.neighbors) =>
        found({ ...device, routing: { ...device.routing, bgp: { ...bgp, aggregates, neighbors } } });
    const noExport = (prefix: string) =>
        `routing.bgp.aggregates ${prefix}: no export_policy accepts it, thus BGP does not announce it. In the export_policy of each neighbor that must get it, add { if: { prefix: "${prefix}" }, then: "accept" }. Put the rule above each rule that rejects the prefix.`;

    expect(withAggregates([{ prefix: "203.0.113.64/27" }])).toEqual([]);
    expect(withAggregates([{ prefix: "203.0.113.0/24", summary_only: true }])).toEqual([noExport("203.0.113.0/24")]);

    const collector = { address: "192.0.2.90" as const, remote_as: 64500, export_policy: "transit-out" };
    expect(withAggregates([{ prefix: "198.51.100.0/24" }], { collector })).toEqual([
        "routing.bgp.aggregates 198.51.100.0/24 has no route that is part of it. It contains no prefix of originated_prefixes, and no ipv4 neighbor has an import_policy. Add the prefixes that it contains to originated_prefixes.",
        noExport("198.51.100.0/24"),
    ]);

    const policies = { ...device.routing!.policies, "transit-out": [{ if: { rpki: "valid" as const }, then: "accept" as const }] };
    const aggregates = [{ prefix: "203.0.113.0/24" as const }];
    expect(found({ ...device, routing: { ...device.routing, policies, bgp: { ...bgp, aggregates } } })).toEqual([]);
});

test("`max_prefixes` with the two keys `warn_only` and `restart_after` is an error", () => {
    const bgp = router.routing!.bgp!;
    const both = { limit: 1000, warn_only: true, restart_after: 300 };
    const device = {
        ...router,
        routing: {
            ...router.routing,
            bgp: {
                ...bgp,
                neighbor_groups: { ...bgp.neighbor_groups, transit: { max_prefixes: both } },
                neighbors: { ...bgp.neighbors, cogent: { address: "203.0.113.5", remote_as: 174, max_prefixes: both } },
            },
        },
    } as unknown as Device;

    expect(messages(device).filter((message) => message.includes("has warn_only"))).toEqual([
        "routing.bgp.neighbor_groups.transit.max_prefixes has warn_only and restart_after. To keep the session open, keep only warn_only. To close the session and open it again, keep only restart_after.",
        "routing.bgp.neighbors.cogent.max_prefixes has warn_only and restart_after. To keep the session open, keep only warn_only. To close the session and open it again, keep only restart_after.",
    ]);
});

test("`route_reflector_client` on an eBGP neighbor gives one error for a neighbor group, and a role on an iBGP neighbor is an error", () => {
    const bgp = router.routing!.bgp!;
    const device: Device = {
        ...router,
        routing: {
            ...router.routing,
            bgp: {
                ...bgp,
                cluster_id: "192.0.2.256",
                neighbor_groups: {
                    ...bgp.neighbor_groups,
                    clients: { remote_as: 64500, route_reflector_client: true },
                    cogent: { remote_as: 174, route_reflector_client: true },
                },
                neighbors: {
                    ...bgp.neighbors,
                    "cogent-1": { address: "203.0.113.5", neighbor_group: "cogent" },
                    as64501: { address: "203.0.113.6", neighbor_group: "upstream", route_reflector_client: true },
                    "edge-02": { address: "192.0.2.2", neighbor_group: "clients" },
                    "edge-03": { address: "192.0.2.3", neighbor_group: "clients", role: "peer" },
                },
            },
        },
    };

    const found = messages(device).filter((message) => /route_reflector_client|cluster_id|has role/.test(message));
    expect(found).toEqual([
        "routing.bgp.cluster_id: '192.0.2.256' is not an IPv4 address, such as 192.0.2.1.",
        "routing.bgp.neighbor_groups.cogent has route_reflector_client, but AS174 is not the AS of this network, AS64500. A route reflector has only iBGP clients (RFC 4456). Remove route_reflector_client.",
        "routing.bgp.neighbors.as64501 has route_reflector_client, but AS64501 is not the AS of this network, AS64500. A route reflector has only iBGP clients (RFC 4456). Remove route_reflector_client.",
        "routing.bgp.neighbors.edge-03 has role, but AS64500 is the AS of this network. A role is only for eBGP neighbors (RFC 9234). Remove role.",
    ]);
});

test("the identifier of a confederation is not a member AS, and a neighbor in a different member AS has no role", () => {
    const bgp = router.routing!.bgp!;
    const member = (asn: number, member_as: number[]): Device => ({
        ...router,
        routing: {
            ...router.routing,
            bgp: {
                ...bgp,
                asn,
                confederation: { identifier: 64500, member_as },
                neighbors: {
                    "core-02": { address: "192.0.2.2", remote_as: 65002, role: "peer" },
                    "core-03": { address: "192.0.2.3", remote_as: 64500 },
                },
            },
        },
    });
    const confederation = (device: Device) => messages(device).filter((message) => /^routing\.bgp\..*confederation/.test(message));

    expect(confederation(member(65001, [65001, 64500, 65002]))).toEqual([
        "routing.bgp.confederation.member_as has AS65001, which is the member AS of this router (routing.bgp.asn). Write only the other member ASes.",
        "routing.bgp.confederation.member_as has AS64500, which is the identifier. Write only the member ASes.",
        "routing.bgp.neighbors.core-02 has role, but AS65002 is in the same confederation. RFC 9234 does not recommend roles in a confederation. Remove role.",
        "routing.bgp.neighbors.core-03 has remote_as 64500, but this is the identifier of the confederation, and only external neighbors use it. Write the member AS of the neighbor, which is 65001 or one of member_as.",
    ]);
    expect(confederation(member(64500, [65002]))).toContain(
        "routing.bgp.asn is AS64500, but this is the identifier of the confederation. Write the member AS of this router in routing.bgp.asn, such as 65001."
    );
});

test("validate checks OSPF areas, timers, and keys, and shows a warning for a border router without a default cost", () => {
    const key = { secret: "OSPF_KEY" };
    const device: Device = {
        ...router,
        routing: {
            ...router.routing,
            ospf: {
                address_families: ["ipv4", "ipv6"],
                areas: {
                    "0.0.0.0": {
                        type: "stub",
                        interfaces: { uplink: { hello_interval: 60, authentication: { algorithm: "md5", key_id: 256, key } } },
                    },
                    "0.0.0.1": { no_summaries: true, stub_default_cost: 0, interfaces: {} },
                    "0.0.0.2": { type: "nssa", interfaces: { management: { hello_interval: 10, dead_interval: 10 } } },
                },
            },
        },
    };

    const findings = Checks.run([device], undefined).filter((finding) => finding.message.startsWith("routing.ospf"));
    expect(findings.map(({ level, message }) => `${level}: ${message}`)).toEqual([
        "error: routing.ospf.areas.0.0.0.0 has type stub, but the backbone cannot be a stub area or an NSSA (RFC 2328, RFC 3101). Remove type.",
        "error: routing.ospf.areas.0.0.0.0.interfaces.uplink.authentication.key_id 256 is not an integer from 0 to 255.",
        "error: routing.ospf.areas.0.0.0.0.interfaces.uplink.authentication is only for OSPFv2, because each platform signs OSPFv3 differently. Remove authentication, or remove ipv6 from routing.ospf.address_families.",
        "error: routing.ospf.areas.0.0.0.1 has no_summaries without type, but only a stub area or an NSSA can have it. Write type, or remove no_summaries.",
        "error: routing.ospf.areas.0.0.0.1 has stub_default_cost without type, but only a stub area or an NSSA can have it. Write type, or remove stub_default_cost.",
        "error: routing.ospf.areas.0.0.0.1.stub_default_cost 0 is not an integer from 1 to 16777214.",
        "error: routing.ospf.areas.0.0.0.2.interfaces.management.dead_interval 10 is not more than hello_interval 10, thus the device loses the neighbor between two hellos. Write 40, which is four times hello_interval.",
        "warning: routing.ospf.areas.0.0.0.0.interfaces.uplink has hello_interval without dead_interval. The default dead interval is different on each platform, and OSPF does not start between neighbors with different dead intervals. Write dead_interval, such as 240.",
        "warning: routing.ospf.areas.0.0.0.2 is an NSSA without stub_default_cost, and this device is its border router. RouterOS and Junos then announce no default route into the area. Other platforms announce one, with different costs. Write stub_default_cost, such as 10.",
    ]);
});

test("validate checks OSPF ranges, priorities, and neighbors", () => {
    const device: Device = {
        ...router,
        routing: {
            ...router.routing,
            ospf: {
                areas: {
                    "0.0.0.0": {
                        interfaces: {
                            uplink: { network: "point-to-point", priority: 1 },
                            management: { network: "non-broadcast", priority: 256 },
                            "mgmt-1": {
                                network: "point-to-multipoint",
                                neighbors: ["198.51.100.2", "198.51.100.9", "198.51.100.1", "198.51.100.1"],
                            },
                        },
                    },
                    "0.0.0.1": {
                        ranges: [
                            { prefix: "198.51.100.64/24", advertise: true },
                            { prefix: "2001:db8:20::/48", advertise: false },
                            { prefix: "198.51.100.0/24", advertise: false },
                        ],
                        interfaces: { servers: { passive: true, neighbors: ["198.51.100.66"] } },
                    },
                },
            },
        },
    };

    const findings = Checks.run([device], undefined).filter((finding) => finding.message.startsWith("routing.ospf"));
    expect(findings.map(({ level, message }) => `${level}: ${message}`)).toEqual([
        "error: routing.ospf.areas.0.0.0.0.interfaces.uplink.priority has no effect, because a point-to-point link has no designated router. Remove priority.",
        "error: routing.ospf.areas.0.0.0.0.interfaces.management.priority 256 is not an integer from 0 to 255.",
        "error: routing.ospf.areas.0.0.0.0.interfaces.management: a non-broadcast link has no multicast, thus the device cannot find its neighbors automatically. Write the address of each neighbor in neighbors.",
        "error: routing.ospf.areas.0.0.0.0.interfaces.mgmt-1.neighbors[0] 198.51.100.2 is the address of mgmt-1. Write the address of the neighbor.",
        "error: routing.ospf.areas.0.0.0.0.interfaces.mgmt-1.neighbors[1] 198.51.100.9 is not in an IPv4 network of mgmt-1. Write the address of the neighbor on this link.",
        "error: routing.ospf.areas.0.0.0.0.interfaces.mgmt-1.neighbors[3]: 198.51.100.1 is in neighbors two times. Remove one of them.",
        "error: routing.ospf.areas.0.0.0.1.ranges[0].prefix 198.51.100.64/24 has bits after its length. Write 198.51.100.0/24.",
        "error: routing.ospf.areas.0.0.0.1.ranges[1].prefix 2001:db8:20::/48 is ipv6, but OSPF does not route this family. Add ipv6 to routing.ospf.address_families, or remove the range.",
        "error: routing.ospf.areas.0.0.0.1.ranges[2].prefix: 198.51.100.0/24 is in routing.ospf.areas.0.0.0.1.ranges two times. Remove one of them.",
        'error: routing.ospf.areas.0.0.0.1.interfaces.servers.neighbors: the device finds the neighbors on a broadcast link by multicast. Remove neighbors, or write network: "non-broadcast" or "point-to-multipoint".',
    ]);

    const inOneArea: Device = {
        ...router,
        routing: {
            ...router.routing,
            ospf: {
                address_families: ["ipv4", "ipv6"],
                areas: {
                    "0.0.0.1": {
                        ranges: [{ prefix: "198.51.100.0/24", advertise: true }],
                        interfaces: { "mgmt-1": { network: "point-to-multipoint" } },
                    },
                },
            },
        },
    };
    expect(messages(inOneArea).filter((message) => message.startsWith("routing.ospf"))).toEqual([
        "routing.ospf.areas.0.0.0.1.ranges: example-router is in only one area, thus it is not a border router and announces no summary. Remove ranges, or write them on the border router.",
        "routing.ospf.areas.0.0.0.1.interfaces.mgmt-1.network point-to-multipoint is only for OSPFv2 in Circuit. Write a different network, or remove ipv6 from routing.ospf.address_families.",
    ]);
});

test("validate checks OSPF range costs and virtual links", () => {
    const device: Device = {
        ...router,
        routing: {
            ...router.routing,
            ospf: {
                areas: {
                    "0.0.0.0": {
                        virtual_links: [
                            { transit_area_id: "0.0.0.1", router_id: "192.0.2.1" },
                            { transit_area_id: "0.0.0.0", router_id: "192.0.2.2" },
                            { transit_area_id: "0.0.0.2", router_id: "192.0.2.3" },
                            { transit_area_id: "0.0.0.3", router_id: "192.0.2.4" },
                            { transit_area_id: "0.0.0.1", router_id: "192.0.2.255" },
                            { transit_area_id: "0.0.0.1", router_id: "192.0.2.256" },
                            { transit_area_id: "0.0.0.1", router_id: "192.0.2.1" },
                        ],
                        interfaces: {},
                    },
                    "0.0.0.1": {
                        ranges: [
                            { prefix: "198.51.100.0/25", advertise: true, cost: 16_777_215 },
                            { prefix: "198.51.100.128/25", advertise: false, cost: 10 },
                            { prefix: "203.0.113.0/24", advertise: true, cost: 0 },
                        ],
                        interfaces: { servers: { passive: true } },
                    },
                    "0.0.0.2": { type: "stub", stub_default_cost: 10, interfaces: { management: { passive: true } } },
                    "0.0.0.4": { virtual_links: [{ transit_area_id: "0.0.0.1", router_id: "192.0.2.1" }], interfaces: {} },
                },
            },
        },
    };

    const where = "routing.ospf.areas.0.0.0.0.virtual_links";
    expect(messages(device).filter((message) => message.startsWith("routing.ospf"))).toEqual([
        `${where}[1].transit_area_id: a virtual link cannot go through the backbone. Write the area that the two border routers are in.`,
        `${where}[2].transit_area_id 0.0.0.2 is a stub area, but this type of area cannot have a virtual link (RFC 2328, RFC 3101). Write an area that has no type.`,
        `${where}[3].transit_area_id 0.0.0.3: example-router has no interface in that area. Write an area of routing.ospf.areas in which the two border routers have interfaces.`,
        `${where}[4].router_id 192.0.2.255 is the router ID of example-router. Write the router ID of the far border router.`,
        `${where}[5].router_id: '192.0.2.256' is not an IPv4 address. Write the router ID of the far border router.`,
        `${where}[6]: the virtual link through 0.0.0.1 to 192.0.2.1 is in ${where} two times. Remove one of them.`,
        "routing.ospf.areas.0.0.0.1.ranges[0].cost 16777215 is not an integer from 0 to 16777214.",
        "routing.ospf.areas.0.0.0.1.ranges[1].cost has no effect, because advertise is false. Remove cost.",
        "routing.ospf.areas.0.0.0.4.virtual_links: a virtual link is part of the backbone. Move it to routing.ospf.areas.0.0.0.0.",
    ]);

    const { router_id: _routerId, ...unnamed } = router.routing ?? {};
    const inOneArea: Device = {
        ...router,
        routing: {
            ...unnamed,
            ospf: {
                areas: {
                    "0.0.0.0": { virtual_links: [{ transit_area_id: "0.0.0.1", router_id: "192.0.2.1" }], interfaces: {} },
                    "0.0.0.1": { interfaces: { servers: {} } },
                },
            },
        },
    };
    expect(messages(inOneArea).filter((message) => message.startsWith("routing.ospf"))).toEqual([
        `${where}: example-router is in only one area, thus it is not a border router. A virtual link connects two border routers. Remove virtual_links, or write them on a border router.`,
        `${where}: the far end must know the router ID of this device. Write routing.router_id, such as the address of the loopback.`,
    ]);
});

test("an AS number is an integer from 0 to 4294967295, and the start of a range is before its end", () => {
    const device: Device = {
        ...router,
        routing: {
            ...router.routing,
            policies: {
                ...router.routing?.policies,
                checked: [
                    { if: { first_as: -1, origin_as: [64501, { min: 65534, max: 64512 }], as_path_contains: 64500.5 }, then: "reject" },
                ],
            },
        },
    };

    expect(messages(device)).toEqual(
        expect.arrayContaining([
            "routing.policies.checked[0].if.first_as: -1 is not an AS number. Write a number from 0 to 4294967295.",
            "routing.policies.checked[0].if.origin_as: min is more than max. Write { min: 64512, max: 65534 }.",
            "routing.policies.checked[0].if.as_path_contains: 64500.5 is not an AS number. Write a number from 0 to 4294967295.",
        ])
    );
});

test("logins through servers use one type of server, with each server one time, and the source address has the family of the servers", () => {
    const key = { secret: "AAA_KEY" };
    const withAaa = (aaa: NonNullable<Device["system"]>["aaa"]): Device => ({ ...router, system: { ...router.system, aaa } });
    const found = (device: Device) => messages(device).filter((message) => message.startsWith("system.aaa"));

    expect(found(withAaa({ tacacs: [{ address: "192.0.2.10", secret_key: key }], radius: [], remote_role: "admin" }))).toEqual([
        "system.aaa has tacacs and radius. Remove one of them.",
    ]);
    expect(found(withAaa({ radius: [], remote_role: "admin" }))).toEqual([
        "system.aaa has no server. Write tacacs or radius, with a minimum of one server.",
    ]);

    const radius = [
        { address: "2001:db8::10", secret_key: key, source_address: "192.0.2.1" },
        { address: "2001:db8:0::10", secret_key: key },
        { address: "192.0.2.300", secret_key: key },
    ] as const;
    expect(found(withAaa({ radius, remote_role: "read-only" }))).toEqual([
        "system.aaa.radius[0].source_address 192.0.2.1 and address 2001:db8::10 are of different families. Write two IPv4 addresses or two IPv6 addresses.",
        "system.aaa.radius[1]: 2001:db8:0::10 is in the list two times. Remove one of them.",
        "system.aaa.radius[2].address: '192.0.2.300' is not an address.",
    ]);
});

test("the subscribers and the port blocks of a pool fit, and two pools share an address only if their translation is the same", () => {
    const cgnat = {
        if: { src: "100.64.0.0/22" },
        then: "snat",
        to_pool: "198.51.100.0/27",
        port_allocation: "deterministic",
        port_set_size: 2016,
    } as const;
    const device: Device = {
        ...router,
        firewall: {
            nat: {
                source: [
                    cgnat,
                    { ...cgnat, if: { ...cgnat.if, protocol: "tcp" } },
                    { ...cgnat, port_set_size: 2100 },
                    { ...cgnat, if: { src: "100.64.4.0/22" }, to_pool: "198.51.100.32/28", port_set_size: 70_000 },
                    { ...cgnat, if: { src: "100.64.8.0/28" }, to_pool: "198.51.100.64/26" },
                    { ...cgnat, if: { src: "100.64.12.1/22" }, to_pool: "198.51.100.128/27" },
                    { ...cgnat, if: {}, to_pool: "198.51.100.160/27" },
                    { ...cgnat, if: { src: "100.64.16.0/22" }, to_pool: "198.51.100.16/28", port_set_size: 1000 },
                ],
                destination: [{ ...cgnat, description: "Inbound" }],
            },
        },
    };
    const found = messages(device).filter((message) => message.startsWith("firewall.nat"));

    expect(found).toEqual([
        "firewall.nat.destination, to_pool 198.51.100.0/27 (Inbound): a pool changes the source address. Move the rule to firewall.nat.source.",
        "firewall.nat.source, to_pool 198.51.100.0/27: 32 subscribers on each pool address use 32 × 2100 = 67200 ports. The maximum is 64512, from 1024 to 65535. Write port_set_size: 2016 or less, or write a to_pool with a length of /26 or less.",
        "firewall.nat.source, to_pool 198.51.100.32/28: port_set_size 70000 is not an integer from 1 to 64512.",
        "firewall.nat.source, to_pool 198.51.100.64/26: the pool has more addresses than if.src 100.64.8.0/28 has subscribers. Write a to_pool with a length of /28 or more.",
        "firewall.nat.source, to_pool 198.51.100.128/27: if.src 100.64.12.1/22 has bits after its length. Write 100.64.12.0/22.",
        "firewall.nat.source, to_pool 198.51.100.160/27 has no if.src. Write the IPv4 prefix of the subscribers in if.src.",
        "firewall.nat.source: to_pool 198.51.100.0/27 for 100.64.0.0/22 and to_pool 198.51.100.16/28 for 100.64.16.0/22 have some of the same addresses, thus two subscribers can get the same ports. Give each a different pool.",
    ]);
});

test("a dynamic pool has space for all blocks of one subscriber on an address, and shares an address only with the same pool", () => {
    const pba = {
        if: { src: "100.64.0.0/16" },
        then: "snat",
        to_pool: "198.51.100.0/27",
        port_allocation: "dynamic",
        port_set_size: 512,
        port_sets_per_subscriber: 4,
    } as const;
    const deterministic = { ...pba, port_allocation: "deterministic", port_sets_per_subscriber: undefined } as const;
    const device: Device = {
        ...router,
        firewall: {
            nat: {
                source: [
                    pba,
                    { ...pba, if: { src: "100.65.0.0/16" } },
                    { ...pba, port_set_size: 256 },
                    { ...pba, to_pool: "198.51.100.32/27", port_sets_per_subscriber: 200 },
                    { ...pba, to_pool: "198.51.100.64/27", port_set_size: 0.5 },
                    { ...pba, to_pool: "198.51.100.96/27", port_sets_per_subscriber: undefined } as unknown as NatRule,
                    { ...pba, to_pool: "198.51.100.128/27", port_allocation: "random" } as unknown as NatRule,
                    { ...deterministic, if: { src: "100.64.0.0/22" }, to_pool: "198.51.100.160/27", port_set_size: 2016 },
                    {
                        ...deterministic,
                        if: { src: "100.64.4.0/22" },
                        to_pool: "198.51.100.192/27",
                        port_set_size: 2016,
                        port_sets_per_subscriber: 4,
                    } as unknown as NatRule,
                ],
            },
        },
    };
    const found = messages(device).filter((message) => message.startsWith("firewall.nat"));

    expect(found).toEqual([
        "firewall.nat.source, to_pool 198.51.100.32/27: 200 blocks of 512 ports for one subscriber are 102400 ports. The maximum on one pool address is 64512, from 1024 to 65535. Write port_sets_per_subscriber: 126 or less.",
        "firewall.nat.source, to_pool 198.51.100.64/27: port_set_size 0.5 is not an integer from 1 to 64512.",
        "firewall.nat.source, to_pool 198.51.100.96/27 has no port_sets_per_subscriber. Write the maximum number of blocks for one subscriber.",
        'firewall.nat.source, to_pool 198.51.100.128/27 has no correct port_allocation. Write port_allocation: "deterministic" or port_allocation: "dynamic".',
        "firewall.nat.source, to_pool 198.51.100.192/27: each subscriber of a deterministic pool has only one block. Remove port_sets_per_subscriber.",
        "firewall.nat.source: to_pool 198.51.100.0/27, dynamic, 4 × 512 ports and to_pool 198.51.100.0/27, dynamic, 4 × 256 ports have some of the same addresses, thus two subscribers can get the same ports. Write the same port_set_size, port_sets_per_subscriber, and port_set_timeout in the two rules. As an alternative, give each rule a different pool.",
    ]);
});

test("a dynamic pool keeps an empty block for the same number of seconds in each rule, and a deterministic pool has no timeout", () => {
    const pba = {
        if: { src: "100.64.0.0/16" },
        then: "snat",
        to_pool: "198.51.100.0/27",
        port_allocation: "dynamic",
        port_set_size: 512,
        port_sets_per_subscriber: 4,
        port_set_timeout: 120,
    } as const;
    const device: Device = {
        ...router,
        firewall: {
            nat: {
                source: [
                    pba,
                    { ...pba, if: { src: "100.65.0.0/16" } },
                    { ...pba, port_set_timeout: 60 },
                    { ...pba, to_pool: "198.51.100.32/27", port_set_timeout: 0.5 },
                    {
                        ...pba,
                        if: { src: "100.64.4.0/22" },
                        to_pool: "198.51.100.64/27",
                        port_allocation: "deterministic",
                        port_set_size: 2016,
                        port_sets_per_subscriber: undefined,
                    } as unknown as NatRule,
                ],
            },
        },
    };
    const found = messages(device).filter((message) => message.startsWith("firewall.nat"));

    expect(found).toEqual([
        "firewall.nat.source, to_pool 198.51.100.32/27: port_set_timeout 0.5 is not an integer of 1 or more, in seconds.",
        "firewall.nat.source, to_pool 198.51.100.64/27: each subscriber of a deterministic pool has a permanent block. Remove port_set_timeout.",
        "firewall.nat.source: to_pool 198.51.100.0/27, dynamic, 4 × 512 ports, port_set_timeout 120 and to_pool 198.51.100.0/27, dynamic, 4 × 512 ports, port_set_timeout 60 have some of the same addresses, thus two subscribers can get the same ports. Write the same port_set_size, port_sets_per_subscriber, and port_set_timeout in the two rules. As an alternative, give each rule a different pool.",
    ]);
});

test("the endpoints of an IPsec tunnel have one family, CBC needs an integrity algorithm, GCM has none, and a lifetime is an integer", () => {
    const device: Device = {
        ...router,
        interfaces: {
            ...router.interfaces,
            ipsec: {
                branch: {
                    local_address: "192.0.2.1",
                    remote_address: "2001:db8::2",
                    pre_shared_key: { secret: "IPSEC_KEY" },
                    ike: { encryption: "aes-256-cbc", prf: "hmac-sha2-256", dh_group: 14, lifetime: 0.5 },
                    esp: { encryption: "aes-256-gcm", integrity: "hmac-sha2-256-128", lifetime: 3600 },
                },
            },
        },
    };

    expect(messages(device)).toEqual(
        expect.arrayContaining([
            "interfaces.ipsec.branch: local_address 192.0.2.1 and remote_address 2001:db8::2 are of different families. Write two IPv4 addresses or two IPv6 addresses.",
            'interfaces.ipsec.branch.ike has aes-256-cbc without integrity. Add integrity, such as "hmac-sha2-256-128".',
            "interfaces.ipsec.branch.ike.lifetime 0.5 is not an integer of 1 or more, in seconds.",
            "interfaces.ipsec.branch.esp.integrity is set, but aes-256-gcm includes the integrity protection. Remove integrity.",
        ])
    );
});

test("an IPsec tunnel uses one authentication method, a certificate has its key, a CA has no key, and the intervals are integers", () => {
    const tunnel = {
        local_address: "192.0.2.1",
        remote_address: "192.0.2.2",
        ike: { encryption: "aes-256-gcm", prf: "hmac-sha2-256", dh_group: 19, lifetime: 86400 },
        esp: { encryption: "aes-256-gcm", lifetime: 3600 },
    } as const;
    const loose = (value: object) => value as Ipsec;
    const device: Device = {
        ...router,
        system: {
            ...router.system,
            certificates: { ...router.system?.certificates, ca: { certificate_file: "platforms--example-router.web.pem" } },
        },
        interfaces: {
            ...router.interfaces,
            ipsec: {
                both: loose({ ...tunnel, pre_shared_key: { secret: "IPSEC_KEY" }, certificate: "web", ca_certificate: "ca" }),
                none: loose(tunnel),
                alone: loose({ ...tunnel, certificate: "web" }),
                swapped: {
                    ...tunnel,
                    certificate: "ca",
                    ca_certificate: "web",
                    liveness_check: { interval: 0, retries: 2.5 },
                    nat_keepalive: 0.5,
                },
            },
        },
    };

    expect(messages(device)).toEqual(
        expect.arrayContaining([
            "interfaces.ipsec.both has pre_shared_key and a certificate. Keep pre_shared_key, or keep certificate with ca_certificate.",
            "interfaces.ipsec.none has no authentication. Add pre_shared_key, or certificate with ca_certificate.",
            "interfaces.ipsec.alone.certificate is set without ca_certificate. Write ca_certificate, which is the CA that signed the certificate of the peer.",
            "interfaces.ipsec.swapped.certificate ca has no private key, thus this end cannot sign. Add private_key to the certificate.",
            "interfaces.ipsec.swapped.ca_certificate web has a private key, but the device only trusts this certificate. Remove private_key, or write the certificate of the CA.",
            "interfaces.ipsec.swapped.liveness_check.interval 0 is not an integer of 1 or more, in seconds.",
            "interfaces.ipsec.swapped.liveness_check.retries 2.5 is not an integer of 1 or more.",
            "interfaces.ipsec.swapped.nat_keepalive 0.5 is not an integer of 1 or more, in seconds.",
        ])
    );
});

test("an IPsec tunnel with a remote identity has one of four types, in the format of RFC 7296 and RFC 4514, and needs certificates", () => {
    const tunnel = {
        local_address: "192.0.2.1",
        remote_address: "192.0.2.2",
        certificate: "web",
        ca_certificate: "ca",
        ike: { encryption: "aes-256-gcm", prf: "hmac-sha2-256", dh_group: 19, lifetime: 86400 },
        esp: { encryption: "aes-256-gcm", lifetime: 3600 },
    } as const;
    const loose = (value: object) => value as Ipsec;
    const key = { pre_shared_key: { secret: "IPSEC_KEY" }, certificate: undefined, ca_certificate: undefined };
    const device: Device = {
        ...router,
        system: {
            ...router.system,
            certificates: { ...router.system?.certificates, ca: { certificate_file: "platforms--example-router.web.pem" } },
        },
        interfaces: {
            ...router.interfaces,
            ipsec: {
                good: {
                    ...tunnel,
                    remote_identity: { distinguished_name: "CN=branch-1, O=Example\\, Inc.,0.9.2342.19200300.100.1.25=example" },
                },
                name: { ...tunnel, remote_identity: { distinguished_name: "branch-1" } },
                fqdn: { ...tunnel, remote_identity: { fqdn: "branch_1.example.net" } },
                email: { ...tunnel, remote_identity: { email: "noc.example.net" } },
                address: { ...tunnel, remote_identity: { address: "192.0.2.256" } },
                two: loose({ ...tunnel, remote_identity: { fqdn: "branch-1.example.net", email: "noc@example.net" } }),
                key: loose({ ...tunnel, ...key, remote_identity: { fqdn: "branch-1.example.net" } }),
            },
        },
    };
    const found = messages(device).filter((message) => message.includes("remote_identity"));

    expect(found).toEqual([
        'interfaces.ipsec.name.remote_identity.distinguished_name "branch-1" is not a distinguished name. Write each attribute as type=value, with commas between them, such as CN=branch-1,O=Example.',
        'interfaces.ipsec.fqdn.remote_identity.fqdn "branch_1.example.net" is not a domain name. Write labels of letters, digits, and hyphens, with dots between them.',
        'interfaces.ipsec.email.remote_identity.email "noc.example.net" is not an email address. Write it as name@domain.',
        "interfaces.ipsec.address.remote_identity.address 192.0.2.256 is not an IP address.",
        "interfaces.ipsec.two.remote_identity has fqdn, email. Write only one of distinguished_name, fqdn, email, address.",
        "interfaces.ipsec.key.remote_identity is the identity in the certificate of the peer. Write certificate and ca_certificate, or remove remote_identity.",
    ]);
});

test("the reserved VLANs of a device are a range of VLAN IDs that contains no VLAN of the device", () => {
    const vrpSwitch = Fixtures.device("single-site--switch");
    const device = (min: number, max: number): Device => ({
        ...vrpSwitch,
        switching: { ...vrpSwitch.switching, reserved_vlans: { min, max } },
    });

    expect(messages(device(4000, 4063)).filter((message) => message.includes("reserved_vlans"))).toEqual([]);
    expect(messages(device(15, 25))).toContain(
        "switching.vlans.home.id 20 is in switching.reserved_vlans (15 to 25). The device uses these IDs internally. Give the VLAN an ID that is not in the range, or change the range."
    );
    expect(messages(device(4063, 4000))).toContain(
        "switching.reserved_vlans.min 4063 is more than max 4000. Write the lower VLAN ID as min."
    );
    expect(messages(device(0, 4095))).toEqual(
        expect.arrayContaining([
            "switching.reserved_vlans.min 0 is not an integer from 1 to 4094.",
            "switching.reserved_vlans.max 4095 is not an integer from 1 to 4094.",
        ])
    );
});
