import { expect, test } from "bun:test";
import type { Device, PolicyRule } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { RaisecomRosBgpSessions } from "../../src/platforms/raisecom-ros/bgp-sessions";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("raisecom-ros");
const core = Fixtures.device("platforms--example-core-switch");
const options = { secrets: false, rollback: 0 };
const plan = (desired: string, current: string) => platform.plan(desired, current, options);
const sent = (desired: string, current: string) => plan(desired, current).steps.flatMap((step) => step.send);
const secret = (name: string) => ({ secret: name });

function device(routing: Record<string, unknown> = {}): Device {
    return {
        ...core,
        switching: { ...core.switching, vlans: { ...core.switching?.vlans, ctest: { id: 3990 }, "ctest-isis": { id: 3991 } } },
        interfaces: {
            ...core.interfaces,
            vlan_interface: {
                ...core.interfaces?.vlan_interface,
                ctest: { vlan: "ctest", addresses: ["198.51.100.1/24"] },
                "ctest-isis": { vlan: "ctest-isis", addresses: ["203.0.113.1/30"] },
            },
        },
        routing: { static_routes: [{ prefix: "192.0.2.0/24", blackhole: true }], ...routing },
    } as Device;
}

const POLICIES: Record<string, PolicyRule[]> = {
    "ctest-import": [
        { description: "bogon ASes", if: { as_path_contains: [0, { min: 64496, max: 64511 }] }, then: "reject" },
        { if: { prefix_length: { min: 25 } }, then: "reject" },
        { if: { prefix: "0.0.0.0/0" }, then: "reject" },
        { if: { standard_community: ["64500:100", "65535:65281"] }, set: { local_pref: 200 }, then: "accept" },
        { if: { first_as: 64496 }, set: { local_pref: 150, med: 10, next_hop: "192.0.2.9" }, then: "accept" },
        { if: { origin_as: 64497, prefix_set: "ctest-customers" }, set: { add_standard_communities: ["64500:300"] }, then: "accept" },
        { then: "reject" },
    ],
    "ctest-export": [
        {
            if: { prefix_set: "ctest-customers" },
            set: { prepend: 2, add_standard_communities: ["64500:300"], remove_standard_communities: ["64500:100", "64500:200"] },
            then: "accept",
        },
        { call: "ctest-short" },
        { if: { prefix: "192.0.2.128/25" }, set: { standard_communities: [] }, then: "accept" },
        { then: "reject" },
    ],
    "ctest-short": [{ if: { prefix_length: { max: 8 } }, set: { standard_communities: ["64500:1"] }, then: "accept" }],
    "ctest-leak": [{ if: { prefix_set: "ctest-customers" }, then: "accept" }, { then: "reject" }],
};

const routed = device({
    router_id: "198.51.100.1",
    prefix_sets: { "ctest-customers": { prefixes: ["192.0.2.128/25", "203.0.113.0/24", "0.0.0.0/0", "2001:db8::/32"] } },
    policies: POLICIES,
    isis: {
        net: "49.0001.1980.5110.0001.00",
        level_capability: "level-1-2",
        address_families: ["ipv4"],
        overload_bit: true,
        authentication: { algorithm: "hmac-md5", key: secret("CTEST_ISIS_KEY") },
        interfaces: { "ctest-isis": { metric: 20, passive: true, network: "point-to-point", bfd: true } },
        level2_to_level1: { import_policy: "ctest-leak" },
    },
    bgp: {
        asn: 64500,
        cluster_id: "198.51.100.1",
        originated_prefixes: ["192.0.2.128/25"],
        aggregates: [{ prefix: "192.0.2.0/24", summary_only: true }],
        neighbors: {
            "ctest-transit": {
                address: "192.0.2.2",
                remote_as: 64496,
                description: "ctest transit",
                import_policy: "ctest-import",
                export_policy: "ctest-export",
                multihop: true,
                local_address: "198.51.100.1",
                password: secret("CTEST_BGP_KEY"),
                hold_time: 30,
                keepalive: 10,
                send_default_route: true,
            },
            "ctest-client": {
                address: "192.0.2.3",
                remote_as: 64500,
                route_reflector_client: true,
                local_address: "198.51.100.1",
                bfd: true,
            },
        },
    },
});

const PRINTED = `ip prefix-list ctest-customers seq 10 permit 192.0.2.128/25 le 32
ip prefix-list ctest-customers seq 20 permit 203.0.113.0/24 le 32
ip prefix-list ctest-customers seq 30 permit any
ip prefix-list len-0-8 seq 10 permit default
ip prefix-list len-0-8 seq 20 permit 0.0.0.0/1 le 8
ip prefix-list len-0-8 seq 30 permit 128.0.0.0/1 le 8
ip prefix-list len-25-32 seq 10 permit 0.0.0.0/1 ge 25
ip prefix-list len-25-32 seq 20 permit 128.0.0.0/1 ge 25
ip prefix-list p-0.0.0.0-0 seq 10 permit default
ip prefix-list p-192.0.2.128-25 seq 10 permit 192.0.2.128/25
interface vlan 3991
ip router isis 1
isis passive
isis network point-to-point
isis metric 20
isis password md5 <redacted>
isis bfd enable
!
route-map circuit-reject-all deny 10
route-map ctest-export permit 10
 match ip address prefix-list ctest-customers
 set as-path prepend 64500 64500
 set comm-list del-ctest-export-10  delete
 set community 64500:300   additive
route-map ctest-export permit 20
 match ip address prefix-list len-0-8
 set community 64500:1
route-map ctest-export permit 30
 match ip address prefix-list p-192.0.2.128-25
 set community none
route-map ctest-export deny 40
route-map ctest-import deny 10
 description bogon ASes
 match as-path 1
route-map ctest-import deny 20
 match ip address prefix-list len-25-32
route-map ctest-import deny 30
 match ip address prefix-list p-0.0.0.0-0
route-map ctest-import permit 40
 match community circuit-64500-100 circuit-65535-65281
 set local-preference 200
route-map ctest-import permit 50
 match as-path 2
 set metric 10
 set ip next-hop 192.0.2.9
 set local-preference 150
route-map ctest-import permit 60
 match as-path 3
 match ip address prefix-list ctest-customers
 set community 64500:300   additive
route-map ctest-import deny 70
route-map ctest-leak permit 10
 match ip address prefix-list ctest-customers
route-map ctest-leak deny 20
!
router isis 1
  net 49.0001.1980.5110.0001.00
  metric-style wide
  set-overload-bit
  area-password md5 <redacted>
  domain-password md5 <redacted>
  redistribute isis ip level-2 into level-1 route-map ctest-leak
!
router bgp 64500
 bgp router-id 198.51.100.1
 bgp cluster-id 198.51.100.1
 network 192.0.2.128 255.255.255.128
 aggregate-address 192.0.2.0 255.255.255.0 summary-only
 neighbor 192.0.2.2 remote-as 64496
 neighbor 192.0.2.2 description ctest transit
 neighbor 192.0.2.2 password <redacted>
 neighbor 192.0.2.2 ebgp-multihop 255
 neighbor 192.0.2.2 update-source 198.51.100.1
 neighbor 192.0.2.2 timers 10 30
 neighbor 192.0.2.2 send-community standard
 neighbor 192.0.2.2 default-originate
 neighbor 192.0.2.2 route-map ctest-import in
 neighbor 192.0.2.2 route-map ctest-export out
 neighbor 192.0.2.3 remote-as 64500
 neighbor 192.0.2.3 update-source 198.51.100.1
 neighbor 192.0.2.3 fall-over bfd
 neighbor 192.0.2.3 route-reflector-client
 neighbor 192.0.2.3 send-community standard
 neighbor 192.0.2.3 route-map circuit-reject-all in
 neighbor 192.0.2.3 route-map circuit-reject-all out
 address-family ipv6
 exit-address-family
 address-family vpnv4
 policy vpn-target
 exit-address-family
 address-family vpnv6
 policy vpn-target
 exit-address-family
 address-family l2vpn evpn
 policy vpn-target
 exit-address-family
!
ip as-path access-list 1 permit _0_
ip as-path access-list 1 permit _6449[6-9]_
ip as-path access-list 1 permit _6450[0-9]_
ip as-path access-list 1 permit _6451[0-1]_
ip as-path access-list 2 permit ^64496_
ip as-path access-list 3 permit _64497$
ip community-list standard circuit-64500-100 permit 64500:100
ip community-list standard circuit-65535-65281 permit 65535:65281
ip community-list standard del-ctest-export-10 permit 64500:100
ip community-list standard del-ctest-export-10 permit 64500:200
`;

const unrouted = platform.render(device()).replace("ip route 192.0.2.0 255.255.255.0 null 0", "ip route 192.0.2.0 255.255.255.0 NULL 0 ");

test("the configuration of BGP, route policies, and IS-IS agrees with the output of the switch", () => {
    expect(platform.unsupported(routed)).toEqual([]);
    expect(sent(platform.render(routed), `${unrouted}${PRINTED}`)).toEqual([]);
});

test("the plan for an empty switch writes the lists first, then the route-maps, the interfaces, IS-IS, and BGP", () => {
    const steps = plan(platform.render(routed), unrouted).steps.map((step) => step.title);

    expect(steps[0]).toBe("(top level)");
    expect(steps.indexOf("route-map ctest-import deny 10")).toBeLessThan(steps.indexOf("interface vlan 3991"));
    expect(steps.indexOf("interface vlan 3991")).toBeLessThan(steps.indexOf("router isis 1"));
    expect(steps.indexOf("router isis 1")).toBeLessThan(steps.indexOf("router bgp 64500"));
});

test("the text that Circuit reads does not contain the keys that the switch prints in clear text", () => {
    const answer = "router bgp 64500\n neighbor 192.0.2.2 password s3cret\nrouter isis 1\n  area-password md5 k3y\n";
    expect(platform.scrubOutput!(answer)).toBe(
        "router bgp 64500\n neighbor 192.0.2.2 password <redacted>\nrouter isis 1\n  area-password md5 <redacted>\n"
    );
});

const changed = device({
    router_id: "198.51.100.1",
    prefix_sets: { "ctest-customers": { prefixes: ["192.0.2.128/25", "198.51.100.0/24", "0.0.0.0/0", "2001:db8::/32"] } },
    policies: {
        "ctest-import": [
            { description: "bogon ASes again", if: { as_path_contains: [0, { min: 64496, max: 64511 }] }, then: "reject" },
            { if: { prefix: "0.0.0.0/0" }, then: "reject" },
            { if: { standard_community: ["64500:110"] }, set: { local_pref: 210 }, then: "accept" },
            { if: { first_as: 64496 }, then: "reject" },
            { if: { origin_as: 64497, prefix_set: "ctest-customers" }, set: { add_standard_communities: ["64500:300"] }, then: "accept" },
            { then: "reject" },
        ],
        "ctest-export": [
            {
                if: { prefix_set: "ctest-customers" },
                set: { prepend: 3, add_standard_communities: ["64500:301"], remove_standard_communities: ["64500:100"] },
                then: "accept",
            },
            { then: "reject" },
        ],
    },
    isis: {
        net: "49.0001.1980.5110.0001.00",
        level_capability: "level-2",
        address_families: ["ipv4"],
        authentication: { algorithm: "hmac-md5", key: secret("CTEST_ISIS_KEY") },
        interfaces: { "ctest-isis": { metric: 30, network: "point-to-point" } },
    },
    bgp: {
        asn: 64500,
        originated_prefixes: ["192.0.2.128/25", "192.0.2.64/26"],
        aggregates: [{ prefix: "192.0.2.0/24" }],
        neighbors: {
            "ctest-transit": {
                address: "192.0.2.2",
                remote_as: 64497,
                description: "ctest transit renamed",
                import_policy: "ctest-import",
                export_policy: "ctest-export",
                multihop: true,
                local_address: "198.51.100.1",
                password: secret("CTEST_BGP_KEY"),
                hold_time: 60,
                keepalive: 20,
            },
            "ctest-client": { address: "192.0.2.3", remote_as: 64500, local_address: "198.51.100.1" },
        },
    },
});

test("a new AS makes the session again, and Circuit removes a list after its users", () => {
    const steps = sent(platform.render(changed), `${unrouted}${PRINTED}`);

    const renewed = steps.indexOf("no neighbor 192.0.2.2");
    expect(renewed).toBeGreaterThan(-1);
    expect(steps.slice(renewed + 1, renewed + 4)).toEqual([
        "no bgp cluster-id",
        "network 192.0.2.64 255.255.255.192",
        "aggregate-address 192.0.2.0 255.255.255.0",
    ]);
    expect(steps).toContain("neighbor 192.0.2.2 password <secret:CTEST_BGP_KEY>");

    expect(steps).toContain("isis bfd disable");
    expect(steps).toContain("no redistribute isis ip level-2 into level-1");
    expect(steps).toContain("is-type level-2-only");

    expect(steps.indexOf("no route-map ctest-export permit 20")).toBeLessThan(steps.indexOf("route-map ctest-export deny 20"));
    expect(steps.slice(-8)).toEqual([
        "no route-map ctest-leak deny 20",
        "no route-map ctest-leak permit 10",
        "no route-map ctest-export permit 30",
        "no ip community-list standard circuit-65535-65281",
        "no ip community-list standard circuit-64500-100",
        "no ip prefix-list p-192.0.2.128-25",
        "no ip prefix-list len-25-32",
        "no ip prefix-list len-0-8",
    ]);
});

test("Circuit removes IS-IS after its interface settings, and BGP before its route-maps and lists", () => {
    const withoutIsis = sent(
        platform.render({ ...changed, routing: { ...changed.routing, isis: undefined } } as Device),
        platform.render(changed)
    );
    expect(withoutIsis).toEqual([
        "interface vlan 3991",
        "no isis password",
        "no isis metric",
        "no isis network point-to-point",
        "no ip router isis 1",
        "exit",
        "no router isis 1",
    ]);

    const withoutBgp = sent(
        platform.render(device()),
        platform.render({ ...changed, routing: { ...changed.routing, isis: undefined } } as Device)
    );
    expect(withoutBgp[0]).toBe("no router bgp 64500");
    expect(withoutBgp.at(-1)).toBe("no ip prefix-list ctest-customers");
});

const SUMMARY = `BGP router identifier 198.51.100.1, local AS number 64500
Peers 2, using 34 KiB of memory

Neighbor                                  V         AS MsgRcvd MsgSent  InQ OutQ Up/Down  State/PfxRcd
 192.0.2.2                                4      64496       0       0    0    0 never    Idle
 192.0.2.3                                4      64500       0       0    0    0 never    Idle
`;

test("circuit bgp reads the state of each session from the summary", async () => {
    const answers = {
        "show ip bgp summary": SUMMARY.replace(
            "192.0.2.3                                4      64500       0       0    0    0 never    Idle",
            "192.0.2.3                                4      64500      15      12    0    0 00:05:12        3"
        ),
    };
    const session = { run: async (command: string) => answers[command as keyof typeof answers] ?? "", close: () => {} };

    expect(await RaisecomRosBgpSessions.read(routed, session)).toEqual([
        { neighbor: "ctest-transit", remote: "192.0.2.2", established: false, prefixes: "-", uptime: "-", reason: "Idle" },
        { neighbor: "ctest-client", remote: "192.0.2.3", established: true, prefixes: "3", uptime: "00:05:12" },
    ]);
    expect(RaisecomRosBgpSessions.rows("No BGP process is configured\n")).toEqual([]);
    expect(RaisecomRosBgpSessions.rows(SUMMARY.replace(/never {4}Idle/, "never    Idle (Admin)"))[0]?.state).toBe("Idle (Admin)");
});

test("Circuit rejects each BGP field that the switch does not have or rejects, and tells the cause", () => {
    const refused = (routing: Record<string, unknown>) => platform.unsupported(device({ router_id: "198.51.100.1", ...routing }));
    const bgp = (neighbor: Record<string, unknown>) => ({
        asn: 64500,
        neighbors: { "ctest-transit": { address: "192.0.2.2", remote_as: 64496, ...neighbor } },
    });

    expect(refused({ bgp: bgp({ graceful_restart: true, max_prefixes: 100, passive: true }) })).toEqual([
        "routing.bgp.neighbors.ctest-transit.passive: ROS 6.5.2 does not have this. Remove it.",
        "routing.bgp.neighbors.ctest-transit.max_prefixes: ROS 6.5.2 does not have this. Remove it.",
        "routing.bgp.neighbors.ctest-transit.graceful_restart: ROS 6.5.2 sets only the timers of graceful restart, and no command enables it. Remove graceful_restart.",
    ]);
    expect(refused({ bgp: bgp({ keepalive: 30000, hold_time: 90000 }) })).toEqual([
        "routing.bgp.neighbors.ctest-transit.keepalive 30000: The switch accepts 0 to 21845. Write a value in this range.",
        "routing.bgp.neighbors.ctest-transit.hold_time 90000: The switch accepts 0 to 65535. Write a value in this range.",
    ]);

    const long = "ctest-import-from-transit";
    expect(refused({ policies: { [long]: [{ then: "reject" }] }, bgp: bgp({ import_policy: long }) })).toEqual([
        `routing.policies.${long}: The switch rejects this name, because a route-map has a maximum of 20 characters in its name. Write a shorter name.`,
    ]);
    expect(
        refused({
            policies: { "ctest-import": [{ if: { family: "ipv6", large_community: "64500:1:1" }, set: { local_pref: 1 } }] },
            bgp: bgp({ import_policy: "ctest-import" }),
        })
    ).toEqual([
        'routing.policies.ctest-import[0], a rule without then: A route-map on this platform has no continue, thus a route stops at the first entry that it matches. Write then: "accept" or then: "reject".',
        "routing.policies.ctest-import[0].if.family ipv6: BGP is only for IPv4 on this platform. Remove this rule.",
        "routing.policies.ctest-import[0].if.large_community: ROS 6.5.2 has no large communities. Remove this field.",
    ]);

    expect(
        refused({
            isis: {
                net: "49.0001.1980.5110.0001.00",
                level_capability: "level-2",
                address_families: ["ipv4", "ipv6"],
                interfaces: { "ctest-isis": {} },
            },
        })
    ).toEqual([
        "routing.isis.address_families ipv6: IS-IS runs only for IPv4 on this platform. Remove ipv6.",
        "routing.router_id without routing.ospf or routing.bgp: Only OSPF and BGP use the router ID on this platform. Remove router_id.",
    ]);
});

test("a prefix set without registry data does not change the device, and a blackhole route goes to null", () => {
    const fromRegistry = device({
        router_id: "198.51.100.1",
        prefix_sets: { "ctest-customers": { source: { registry: "ripe-stat", query: "AS64500", family: "ipv4" } } },
        policies: { "ctest-import": [{ if: { prefix_set: "ctest-customers" }, then: "accept" }] },
        bgp: { asn: 64500, neighbors: { "ctest-transit": { address: "192.0.2.2", remote_as: 64496, import_policy: "ctest-import" } } },
    });
    const rendered = platform.render(fromRegistry);
    const held = "ip prefix-list ctest-customers seq 10 permit 192.0.2.128/25 le 32\n";

    expect(sent(rendered, `${rendered}${held}`)).toEqual([]);
    expect(rendered).toContain("ip route 192.0.2.0 255.255.255.0 null 0\n");
    expect(sent(platform.render({ ...fromRegistry, routing: undefined } as Device), unrouted)).toContain(
        "no ip route 192.0.2.0 255.255.255.0 null 0"
    );
});

test("a BGP session has the settings of its neighbor group, and its settings replace those of the group", () => {
    const rendered = platform.render(
        device({
            bgp: {
                asn: 64500,
                neighbor_groups: { transit: { remote_as: 64496, description: "group", hold_time: 30, keepalive: 10 } },
                neighbors: { one: { address: "192.0.2.2", neighbor_group: "transit", description: "one" } },
            },
        })
    );

    expect(rendered).toContain(" neighbor 192.0.2.2 remote-as 64496\n neighbor 192.0.2.2 description one\n");
    expect(rendered).toContain(" neighbor 192.0.2.2 timers 10 30\n");
});

test("Circuit rejects IPv6 in each part of BGP, because the switch has BGP only for IPv4", () => {
    const found = platform.unsupported(
        device({
            router_id: "2001:db8::1",
            prefix_sets: { "ctest-v6": { prefixes: ["2001:db8::/32"] } },
            policies: {
                "ctest-import": [
                    { if: { prefix: "2001:db8::/32" }, then: "reject" },
                    { if: { prefix_set: "ctest-v6" }, set: { next_hop: "2001:db8::2" }, then: "accept" },
                ],
            },
            bgp: {
                asn: 64500,
                originated_prefixes: ["2001:db8::/32"],
                aggregates: [{ prefix: "2001:db8::/32" }],
                neighbors: {
                    "ctest-transit": {
                        address: "2001:db8::2",
                        local_address: "2001:db8::1",
                        remote_as: 64496,
                        address_families: ["ipv4", "ipv6"],
                        import_policy: "ctest-import",
                    },
                },
            },
        })
    );

    expect(found).toEqual([
        "routing.router_id, IPv6: BGP accepts only an IPv4 router ID. Write an IPv4 address.",
        "routing.bgp.originated_prefixes 2001:db8::/32: BGP is only for IPv4 on this platform. Remove this prefix.",
        "routing.bgp.aggregates[0]: BGP is only for IPv4 on this platform. Remove this aggregate.",
        "routing.bgp.neighbors.ctest-transit.address, IPv6: BGP is only for IPv4 on this platform. Write an IPv4 address.",
        "routing.bgp.neighbors.ctest-transit.address_families: BGP is only for IPv4 on this platform. Write only ipv4.",
        "routing.bgp.neighbors.ctest-transit.local_address, IPv6: BGP is only for IPv4 on this platform. Write an IPv4 address.",
        "routing.policies.ctest-import[0].if.prefix 2001:db8::/32: BGP is only for IPv4 on this platform. Remove this rule.",
        "routing.policies.ctest-import[1].if.prefix_set ctest-v6: The set contains no IPv4 prefix. BGP is only for IPv4 on this platform. Remove this rule.",
        "routing.policies.ctest-import[1].set.next_hop, IPv6: BGP is only for IPv4 on this platform. Write an IPv4 address.",
    ]);
});

test("Circuit rejects the settings of a BGP session that the switch does not have or cannot use", () => {
    const found = platform.unsupported(
        device({
            router_id: "198.51.100.1",
            bgp: {
                confederation: { asn: 64500, members: [64512] },
                neighbors: {
                    "ctest-transit": {
                        address: "192.0.2.2",
                        remote_as: 64496,
                        role: "customer",
                        ttl_security: true,
                        vrf: "customers",
                        routing_table: "transit",
                        route_reflector_client: true,
                        hold_time: 90,
                    },
                },
            },
        })
    );

    expect(found.filter((message) => message.startsWith("routing.bgp"))).toEqual(
        expect.arrayContaining([
            "routing.bgp.asn: The AS number of the device is missing. Write it in this file or in circuit.ts.",
            "routing.bgp.confederation: ROS 6.5.2 does not have this. Remove it.",
            "routing.bgp.neighbors.ctest-transit.role: ROS 6.5.2 does not have this. Remove it.",
            "routing.bgp.neighbors.ctest-transit.ttl_security: ROS 6.5.2 does not have this. Remove it.",
            "routing.bgp.neighbors.ctest-transit.vrf: Circuit does not build BGP in a VRF on Raisecom ROS at this time. Remove vrf.",
            "routing.bgp.neighbors.ctest-transit.routing_table: BGP runs only in the main routing table on this platform. Remove routing_table.",
            "routing.bgp.neighbors.ctest-transit.route_reflector_client: This field is only for iBGP neighbors. Remove route_reflector_client.",
            "routing.bgp.neighbors.ctest-transit.hold_time: The switch sets hold_time and keepalive together. Write both of them.",
        ])
    );
});

test("Circuit rejects the matches and the changes of a route policy that a route-map does not have", () => {
    const rules = [
        { communities: { import: ["64500:100"] } },
        { if: { prefix: "192.0.2.0/24", prefix_length: { max: 24 }, first_as: 64496, origin_as: 64497 }, then: "accept" },
        { if: { as_path_length: { max: 5 }, rpki: "invalid", standard_community: "64500:*" }, then: "reject" },
        {
            description: "a".repeat(81),
            set: {
                add_large_communities: ["64500:1:1"],
                remove_standard_communities: ["64500:*"],
                preferred_source: "198.51.100.1",
                blackhole: true,
                prepend: 1,
            },
            then: "accept",
        },
    ];
    const where = "routing.policies.ctest-import";

    expect(platform.unsupported(device({ policies: { "ctest-import": rules } }))).toEqual([
        `${where}[0].communities: Circuit does not build this rule on Raisecom ROS at this time. Remove this rule.`,
        `${where}[1].if.prefix_length with prefix: An entry of a route-map matches one prefix list. Write only one of them.`,
        `${where}[1].if.origin_as with first_as: An entry of a route-map matches one AS path list. Write each match in a different rule.`,
        `${where}[2].if.as_path_length: Circuit does not build this on Raisecom ROS at this time. Remove as_path_length.`,
        `${where}[2].if.rpki: Raisecom ROS does not have routing.rpki. Remove rpki.`,
        `${where}[2].if.standard_community with *: Circuit accepts only full communities on Raisecom ROS at this time. Write each community in full.`,
        `${where}[3].set.add_large_communities: ROS 6.5.2 has no large communities. Remove this field.`,
        `${where}[3].set.remove_standard_communities with *: Circuit accepts only full communities on Raisecom ROS at this time. Write each community in full.`,
        `${where}[3].set.preferred_source: BGP on this platform cannot set the source address of a route. Remove preferred_source.`,
        `${where}[3].set.blackhole: Circuit does not build this on Raisecom ROS at this time. Remove blackhole.`,
        `${where}[3].set.prepend without routing.bgp.asn: Circuit has no AS number to prepend. Write routing.bgp.asn.`,
        `${where}[3].description: The switch accepts a maximum of 80 characters. Write a shorter description.`,
    ]);
});

test("Circuit rejects a prefix set with a long name and more than 500 AS path lists", () => {
    const long = "ctest-customers-of-transit";
    const rules = Array.from({ length: 501 }, (_, index) => ({ if: { first_as: 65000 + index }, then: "accept" }));
    const found = platform.unsupported(
        device({
            prefix_sets: { [long]: { prefixes: ["192.0.2.0/24"] } },
            policies: { "ctest-import": rules },
            bgp: { asn: 64500, neighbors: { "ctest-transit": { address: "192.0.2.2", remote_as: 64496, import_policy: "ctest-import" } } },
        })
    );

    expect(found).toEqual([
        `routing.prefix_sets.${long}: The switch rejects this name, because a prefix list has a maximum of 20 characters in its name. Write a shorter name.`,
        "routing.policies, 501 different AS matches: The switch has a maximum of 500 AS path lists. Remove the others.",
    ]);
});

test("Circuit rejects the IS-IS settings that the switch does not have", () => {
    const isis = {
        net: "49.0001.1980.5110.0001.00",
        level_capability: "level-2",
        address_families: ["ipv4"],
        multi_topology: true,
        levels: { "level-2": { authentication: { algorithm: "hmac-md5", key: secret("ISIS_KEY") } } },
        authentication: { algorithm: "hmac-sha-256", key: secret("ISIS_KEY") },
        interfaces: { "10g-1": {} },
    };

    expect(platform.unsupported(device({ isis }))).toEqual([
        "routing.isis.multi_topology: ROS 6.5.2 has no multi-topology IS-IS. Remove multi_topology.",
        "routing.isis.levels: The switch signs the hellos of an interface with one key for the two levels. Write routing.isis.authentication.",
        "routing.isis.authentication with hmac-sha-256: The switch signs IS-IS only with HMAC-MD5. Write algorithm hmac-md5.",
        "routing.isis.interfaces.10g-1: IS-IS runs only on routed ports, loopbacks, and VLAN interfaces on this platform. Remove this interface.",
    ]);
});
