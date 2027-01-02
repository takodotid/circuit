import { expect, test } from "bun:test";
import type { Device, StaticRoute } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const junos = Platforms.get("junos");
const options = { secrets: false, rollback: 10 };

const sent = (desired: string, current: string) => junos.plan(desired, current, options).steps.flatMap((step) => step.send);

function withRoutes(static_routes: StaticRoute[]): Device {
    const device = Fixtures.device("platforms--example-aggregation-switch");
    return { ...device, routing: { ...device.routing, static_routes } };
}

const printed = (desired: string, routes: string) =>
    [...desired.split("\n").filter((line) => line && !/^set routing-options (rib inet6\.0 )?static /.test(line)), routes].join("\n");

test("Junos writes a next hop with its interface as `qualified-next-hop`, also with a distance, as an experimental feature", () => {
    const device = withRoutes([
        { prefix: "2001:db8:4100::/48", next_hop: "fe80::2", interface: "management" },
        { prefix: "203.0.113.0/24", next_hop: "192.0.2.2", interface: "management" },
        { prefix: "203.0.113.0/25", next_hop: "192.0.2.3", interface: "management", distance: 5 },
    ]);
    const desired = junos.render(device);

    const routes = `set routing-options rib inet6.0 static route 2001:db8:4100::/48 qualified-next-hop fe80::2 interface irb.10
set routing-options static route 203.0.113.0/24 qualified-next-hop 192.0.2.2 interface irb.10
set routing-options static route 203.0.113.0/25 qualified-next-hop 192.0.2.3 preference 5
set routing-options static route 203.0.113.0/25 qualified-next-hop 192.0.2.3 interface irb.10`;

    for (const line of routes.split("\n")) expect(desired).toContain(line);
    expect(desired).not.toContain("next-hop fe80::2\n");
    expect(sent(desired, printed(desired, routes))).toEqual([]);

    expect(junos.unsupported(device).filter((gap) => gap.startsWith("routing.static_routes"))).toEqual([]);
    expect(junos.experimental!(device)).toEqual(
        expect.arrayContaining([
            "routing.static_routes 2001:db8:4100::/48 interface",
            "routing.static_routes 203.0.113.0/24 interface",
            "routing.static_routes 203.0.113.0/25 interface",
        ])
    );
});

test("Junos rejects a link-local next hop without its interface, because commit check fails on the switch", () => {
    const device = withRoutes([{ prefix: "2001:db8:4200::/48", next_hop: "fe80::2" }]);

    expect(junos.unsupported(device)).toContain(
        "routing.static_routes 2001:db8:4200::/48 next_hop fe80::2: This is a link-local address. Write the interface of the route."
    );
});

function withPolicyRouting(routing: Partial<NonNullable<Device["routing"]>>): Device {
    const device = structuredClone(Fixtures.device("platforms--example-aggregation-switch"));
    delete device.interfaces!.ethernet!["sfp-47"]!.ingress_acl;
    return { ...device, routing: { ...device.routing, static_routes: [], ...routing } };
}

const POLICY_ROUTING: Partial<NonNullable<Device["routing"]>> = {
    tables: { uplink2: { description: "Second uplink" }, lab: {} },
    static_routes: [
        { prefix: "0.0.0.0/0", next_hop: "192.0.2.2", routing_table: "uplink2" },
        { prefix: "::/0", next_hop: "2001:db8::2", routing_table: "uplink2" },
        { prefix: "198.51.100.0/24", next_hop: "192.0.2.3", routing_table: "lab" },
    ],
    policy_routing: [
        {
            description: "guests out the second uplink",
            match: { src: "192.0.2.128/25", in_interface: "management" },
            routing_table: "uplink2",
        },
        { match: { dst: "198.51.100.0/24" }, routing_table: "lab", fallback: "main" },
        { match: { src: "2001:db8::/64" }, routing_table: "uplink2" },
    ],
};

const TABLES_PRINTED = `set routing-instances uplink2 instance-type virtual-router
set routing-instances uplink2 routing-options rib uplink2.inet6.0 static route ::/0 next-hop 2001:db8::2
set routing-instances uplink2 routing-options static route 0.0.0.0/0 next-hop 192.0.2.2
set routing-instances uplink2 description "Second uplink"
set routing-instances lab instance-type virtual-router
set routing-instances lab routing-options static route 0.0.0.0/0 next-table inet.0
set routing-instances lab routing-options static route 198.51.100.0/24 next-hop 192.0.2.3
set routing-options interface-routes rib-group inet circuit-tables
set routing-options interface-routes rib-group inet6 circuit-tables-v6
set routing-options rib-groups circuit-tables import-rib inet.0
set routing-options rib-groups circuit-tables import-rib uplink2.inet.0
set routing-options rib-groups circuit-tables import-rib lab.inet.0
set routing-options rib-groups circuit-tables-v6 import-rib inet6.0
set routing-options rib-groups circuit-tables-v6 import-rib uplink2.inet6.0
set routing-options rib-groups circuit-tables-v6 import-rib lab.inet6.0`;

test("Junos writes a table as a virtual router and policy routing as a filter on each interface, as an experimental feature", () => {
    const device = withPolicyRouting(POLICY_ROUTING);
    const desired = junos.render(device);

    for (const line of [
        ...TABLES_PRINTED.split("\n"),
        "set interfaces irb unit 10 family inet filter input circuit-policy-routing-irb-10",
        'set firewall family inet filter circuit-policy-routing-irb-10 term "1 guests out the second uplink" from source-address 192.0.2.128/25',
        'set firewall family inet filter circuit-policy-routing-irb-10 term "1 guests out the second uplink" then routing-instance uplink2',
        "set firewall family inet filter circuit-policy-routing-irb-10 term 2 from destination-address 198.51.100.0/24",
        "set firewall family inet filter circuit-policy-routing-irb-10 term 2 then routing-instance lab",
        "set firewall family inet filter circuit-policy-routing-irb-10 term circuit-default then accept",
        "set interfaces irb unit 10 family inet6 filter input circuit-policy-routing-v6-irb-10",
        "set firewall family inet6 filter circuit-policy-routing-v6-irb-10 term 3 then routing-instance uplink2",
        "set interfaces xe-0/0/47 unit 0 family inet filter input circuit-policy-routing",
        "set interfaces xe-0/0/47 unit 0 family inet6 filter input circuit-policy-routing-v6",
        "set interfaces gr-0/0/0 unit 0 family inet filter input circuit-policy-routing",
        "set firewall family inet filter circuit-policy-routing term 2 then routing-instance lab",
        "set firewall family inet6 filter circuit-policy-routing-v6 term 3 from source-address 2001:db8::/64",
    ])
        expect(desired).toContain(line);

    expect(desired).not.toContain("irb unit 30 family inet filter input circuit-policy-routing");
    expect(desired).not.toMatch(/lo0 unit \d+ family inet filter input circuit-policy-routing/);
    expect(desired).not.toContain("routing-instances lab routing-options rib lab.inet6.0 static route ::/0 next-table");

    const printed = [
        ...desired
            .split("\n")
            .filter((line) => line && !/^set routing-(instances (uplink2|lab)|options (interface-routes|rib-groups)) /.test(line)),
        TABLES_PRINTED,
    ].join("\n");
    expect(sent(desired, printed)).toEqual([]);

    expect(junos.unsupported(device).filter((gap) => gap.startsWith("routing."))).toEqual([]);
    expect(junos.experimental!(device)).toEqual(
        expect.arrayContaining([
            "routing.tables.uplink2",
            "routing.tables.lab",
            "routing.policy_routing",
            "routing.static_routes 0.0.0.0/0 routing_table",
            "routing.static_routes ::/0 routing_table",
        ])
    );
});

test("a policy routing rule for the main table accepts its packets before the other rules", () => {
    const device = withPolicyRouting({
        ...POLICY_ROUTING,
        policy_routing: [
            { match: { dst: "192.0.2.0/24" }, routing_table: "main" },
            { match: { src: "192.0.2.128/25" }, routing_table: "uplink2" },
        ],
    });

    expect(
        junos
            .render(device)
            .split("\n")
            .filter((line) => line.startsWith("set firewall family inet filter circuit-policy-routing "))
            .map((line) => line.replace("set firewall family inet filter circuit-policy-routing ", ""))
    ).toEqual([
        "term 1 from destination-address 192.0.2.0/24",
        "term 1 then accept",
        "term 2 from source-address 192.0.2.128/25",
        "term 2 then routing-instance uplink2",
        "term circuit-default then accept",
    ]);
});

test("a rule that replaces the communities and adds more removes all communities, and then adds the two lists", () => {
    const base = Fixtures.device("platforms--example-aggregation-switch");
    const bgp = base.routing!.bgp!;
    const novaram = { address: "192.0.2.31", remote_as: 64513, import_policy: "lab" };
    const set = {
        standard_communities: ["64500:1"],
        add_standard_communities: ["64500:2"],
        large_communities: ["64500:1:1"],
        add_large_communities: ["64500:2:2"],
    } as const;
    const device = {
        ...base,
        routing: {
            ...base.routing,
            policies: { ...base.routing!.policies, lab: [{ set, then: "accept" }] },
            bgp: { ...bgp, neighbors: { ...bgp.neighbors, novaram } },
        },
    } as Device;
    const lines = junos.render(device).split("\n");
    const added = "circuit-add-64500-1-large-64500-1-1-64500-2-large-64500-2-2";

    expect(lines.filter((line) => line.includes("policy-statement lab term 1 "))).toEqual([
        "set policy-options policy-statement lab term 1 then community delete circuit-remove-any-any",
        "set policy-options policy-statement lab term 1 then community delete circuit-remove-large-any-any-any",
        `set policy-options policy-statement lab term 1 then community add ${added}`,
        "set policy-options policy-statement lab term 1 then accept",
    ]);
    expect(lines.filter((line) => line.startsWith(`set policy-options community ${added} `)).map((line) => line.split(" ").at(-1))).toEqual(
        ["64500:1", "large:64500:1:1", "64500:2", "large:64500:2:2"]
    );
});

test("a source port in an ACL of a switched port is a match on the packets of its family", () => {
    const base = Fixtures.device("platforms--example-aggregation-switch");
    const acls = { ...base.switching!.acls, "host-in": [{ if: { family: "ipv4", protocol: "udp", src_port: 53 }, then: "accept" }] };
    const device = { ...base, switching: { ...base.switching, acls } } as Device;

    expect(
        junos
            .render(device)
            .split("\n")
            .filter((line) => line.includes(" filter host-in term 1 "))
    ).toEqual([
        "set firewall family ethernet-switching filter host-in term 1 from ip-version ipv4 ip-protocol udp",
        "set firewall family ethernet-switching filter host-in term 1 from ip-version ipv4 source-port 53",
        "set firewall family ethernet-switching filter host-in term 1 then accept",
    ]);
});

test("Junos rejects a table on a BGP session, a rule on a VRF interface, two fallbacks, and a default route with a fallback", () => {
    const device = withPolicyRouting({
        ...POLICY_ROUTING,
        static_routes: [...POLICY_ROUTING.static_routes!, { prefix: "0.0.0.0/0", next_hop: "192.0.2.3", routing_table: "lab" }],
        policy_routing: [
            ...POLICY_ROUTING.policy_routing!,
            { match: { src: "198.51.100.128/26", in_interface: "guests" }, routing_table: "lab" },
        ],
    });
    const bgp = device.routing!.bgp!;
    device.routing!.bgp = {
        ...bgp,
        neighbors: { ...bgp.neighbors, "hurricane-electric": { address: "198.51.100.4", remote_as: 6939, routing_table: "lab" } },
    };

    expect(junos.unsupported(device).filter((gap) => gap.startsWith("routing."))).toEqual([
        "routing.bgp.neighbors.hurricane-electric.routing_table: Circuit does not build this on Junos. A session of the main routing instance puts its routes in a different table only through a RIB group, and this was not tested.",
        "routing.policy_routing[3].match.in_interface guests: This interface gets no routed packets of the main routing table. Write a VLAN interface, a tunnel, or a port or LAG that routes. It must have an address and be in the main routing table.",
        "routing.policy_routing[3].fallback none: The rule routing.policy_routing[1] to table lab has a different fallback. Junos has one fallback for each table. Write the same fallback in each rule to that table.",
        "routing.static_routes 0.0.0.0/0 in table lab: The rules of the table fall back to `main`, and Junos uses the default route of the table for this. Remove the route or the fallback.",
    ]);
});

test("Junos rejects policy routing with marking or with the ACL of a routed port, because an interface accepts one filter of each family", () => {
    const device = withPolicyRouting(POLICY_ROUTING);
    device.interfaces!.ethernet!["sfp-47"]!.ingress_acl = "transit-in";
    device.qos = { marking: [{ if: { dst: "192.0.2.0/24" }, then: { dscp: "ef" } }] };

    expect(junos.unsupported(device)).toEqual(
        expect.arrayContaining([
            "routing.policy_routing together with qos.marking: An interface accepts one input filter of each family, and each of the two uses it. Write only one of them.",
            "interfaces.ethernet.sfp-47.ingress_acl: The device also has routing.policy_routing, and a port that routes accepts one filter of each family. Write only one of them.",
        ])
    );
});
