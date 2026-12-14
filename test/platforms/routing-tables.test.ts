// Routing tables beside the main one, and the rules that pick them, tested on a CCR2216 on 7.23.5 (TRAPS.md). Each test feeds the router's own lines to the adapter, with names and addresses replaced.

import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, PolicyRule, PrefixSet } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const edge = Fixtures.device("edge-router--edge-01");
const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

/** The edge router with a block that leaves only through its own transit, met on the exchange's LAN, in a table of its own. The block's route is in main and in the table, so both announce it. */
function withBlockB(): Device {
    const routing = edge.routing!;
    return {
        ...edge,
        routing: {
            ...routing,
            policies: {
                ...routing.policies,
                // What it announces: block B, and our own block, which its table then lacks.
                "AS64510-OUT": [
                    { description: "Block B", if: { prefix: "2001:db8:200::/48" }, then: "accept" },
                    { description: "Our IPv6", if: { prefix: "2001:db8:100::/48" }, then: "accept" },
                    { description: "Nothing else", then: "reject" },
                ],
            },
            tables: { "block-b": { description: "Block B's own way out" } },
            policy_routing: [
                { description: "Our own networks", match: { dst: "2001:db8::/32" }, routing_table: "main" },
                { description: "Block B leaves through its transit", match: { src: "2001:db8:200::/48" }, routing_table: "block-b" },
            ],
            static_routes: [
                ...routing.static_routes!,
                { prefix: "2001:db8:200::/48", blackhole: true, description: "Block B" },
                { prefix: "2001:db8:200::/48", blackhole: true, routing_table: "block-b", description: "Block B" },
            ],
            bgp: {
                ...routing.bgp!,
                originated_prefixes: [...routing.bgp!.originated_prefixes!, "2001:db8:200::/48"],
                neighbors: {
                    ...routing.bgp!.neighbors,
                    as64510: {
                        address: "2001:db8:ffff::2",
                        remote_as: 64510,
                        role: "provider",
                        import_policy: "TRANSIT-IN",
                        export_policy: "AS64510-OUT",
                        routing_table: "block-b",
                    },
                },
            },
        },
    };
}

const errors = (device: Device) =>
    Checks.run([device], undefined)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

/** The device on Junos, with only what the routing tables need, so Junos refuses nothing else. */
const onJunos = ({ name, site, connection, system, routing }: Device): Device => ({
    name,
    site,
    connection,
    system: { users: system?.users },
    routing,
    platform: "junos",
    model: "QFX5100-48S-6Q",
});

const onVrp = ({ name, site, connection, routing }: Device): Device => ({
    name,
    site,
    connection,
    routing,
    platform: "vrp",
    model: "CE6855-48S6Q-HI",
});

test("a table, its rules, a route in it and a session installing in it render as the router printed them", () => {
    const desired = platform.render(withBlockB());

    expect(desired).toContain('/routing table\nadd fib comment="Block B\'s own way out" name=block-b\n');
    expect(desired).toContain(
        [
            "/routing rule",
            'add action=lookup comment="Our own networks" dst-address=2001:db8::/32 table=main',
            'add action=lookup-only-in-table comment="Block B leaves through its transit" src-address=2001:db8:200::/48 table=block-b',
        ].join("\n")
    );
    expect(desired).toContain('add blackhole comment="Block B" dst-address=2001:db8:200::/48 routing-table=block-b\n');
    expect(desired).toMatch(/add as=64500 .*name=as64510 .*remote.as=64510 routing-table=block-b\n/);

    // The export as the router printed it: the flag between the properties, and the rules and routes as the render writes them.
    const printed = desired.replace(
        'add fib comment="Block B\'s own way out" name=block-b',
        'add comment="Block B\'s own way out" fib name=block-b'
    );
    expect(printed).not.toBe(desired);
    expect(platform.plan(desired, printed, options).steps).toEqual([]);
});

test("a rule that falls back to main is a lookup, and one in an interface's traffic names it as the router spells it", () => {
    const device = withBlockB();
    const rules = device.routing!.policy_routing!;
    const desired = platform.render({
        ...device,
        routing: {
            ...device.routing!,
            policy_routing: [
                ...rules,
                { match: { src: "198.51.100.0/24", in_interface: "25g-2" }, routing_table: "block-b", fallback: "main" },
            ],
        },
    });

    expect(desired).toContain("add action=lookup interface=sfp28-2 src-address=198.51.100.0/24 table=block-b\n");
});

test("the table comes first, its rules are rewritten in order, and removing it removes what uses it before the table", () => {
    const before = platform.render(edge);
    const after = platform.render(withBlockB());

    const adding = platform.plan(after, before, options);
    expect(adding.problems).toEqual([]);
    const sent = adding.steps.flatMap((step) => step.send);
    const at = (prefix: string) => sent.findIndex((line) => line.startsWith(prefix));

    expect(sent[at("/routing table")]).toBe('/routing table add fib comment="Block B\'s own way out" name=block-b');
    expect(at("/routing table")).toBeLessThan(at("/routing rule add"));
    expect(at("/routing rule add")).toBeLessThan(at("/routing bgp connection add"));
    expect(at("/routing table")).toBeLessThan(at("/ipv6 route add"));

    const removing = platform.plan(before, after, options).steps.flatMap((step) => step.send);
    const tableRemoved = removing.findIndex((line) => line.startsWith("/routing table remove"));
    expect(removing[tableRemoved]).toBe("/routing table remove [ find name=block-b ]");
    expect(tableRemoved).toBe(removing.length - 1);
});

test("a session moved to another table is restarted, since a running session takes a new routing-table only when it restarts", () => {
    const device = withBlockB();
    const neighbors = device.routing!.bgp!.neighbors!;
    const { routing_table: _, ...inMain } = neighbors["as64510"]!;
    const moved: Device = {
        ...device,
        routing: {
            ...device.routing!,
            tables: undefined,
            policy_routing: undefined,
            static_routes: edge.routing!.static_routes,
            bgp: { ...device.routing!.bgp!, neighbors: { ...neighbors, as64510: inMain } },
        },
    };

    const toMain = platform.plan(platform.render(moved), platform.render(device), options).steps;
    const selector = '[ find remote.address="2001:db8:ffff::2/128" and (vrf=main or !vrf) ]';
    expect(toMain.flatMap((step) => step.send)).toContain(`/routing bgp connection set ${selector} disabled=yes routing-table=main`);
    expect(toMain.flatMap((step) => step.send)).toContain(`/routing bgp connection set ${selector} disabled=no`);
    expect(toMain.flatMap((step) => step.show)).toContain(
        '~ {"remote.address":"2001:db8:ffff::2/128","vrf":"main"} routing-table=main, restarting the session: it takes a new routing-table only when it restarts'
    );

    const toTable = platform.plan(platform.render(device), platform.render(moved), options).steps.flatMap((step) => step.send);
    const restart = toTable.indexOf(`/routing bgp connection set ${selector} disabled=yes routing-table=block-b`);
    expect(restart).toBeGreaterThan(-1);
    expect(toTable[restart + 1]).toBe(
        ":local waited 0; :while ([:len [/routing bgp session find where remote.address=2001:db8:ffff::2]] > 0 and $waited < 30) do={ :delay 1s; :set waited ($waited + 1) }"
    );
    expect(toTable[restart + 2]).toBe(`/routing bgp connection set ${selector} disabled=no`);

    // Any other change to a session is sent as it was, with no restart.
    const limited = platform.render({
        ...device,
        routing: {
            ...device.routing!,
            bgp: { ...device.routing!.bgp!, neighbors: { ...neighbors, as64510: { ...neighbors["as64510"]!, max_prefixes: 10 } } },
        },
    });
    expect(platform.plan(limited, platform.render(device), options).steps.flatMap((step) => step.send)).toEqual([
        `/routing bgp connection set ${selector} input.limit-process-routes-ipv6=10`,
    ]);
});

test("a session in a table announces from it: none of originated_prefixes there is an error, one missing a warning", () => {
    const findings = (device: Device) => (platform.checks?.(device) ?? []).map((finding) => `${finding.level} ${finding.message}`);
    const device = withBlockB();
    const routing = device.routing!;

    expect(findings(device)).toEqual([
        'warning routing.bgp.neighbors.as64510 does not announce 2001:db8:100::/48: On RouterOS a session announces from its own table, block-b, which has no route for it. If its export should announce it, add { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } to routing.static_routes',
    ]);

    // The block's route only in main, as on the router where the session then announced nothing at all.
    const onlyInMain: Device = {
        ...device,
        routing: { ...routing, static_routes: routing.static_routes!.filter((route) => !route.routing_table) },
    };
    expect(findings(onlyInMain)).toEqual([
        'error routing.bgp.neighbors.as64510 would announce nothing: On RouterOS a session announces from its own table, block-b, which has no route for any of originated_prefixes. Add the routes it announces to block-b too, such as { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } in routing.static_routes',
    ]);
    expect(errors(onlyInMain)).toContain(findings(onlyInMain)[0]!.slice("error ".length));
});

// A rule naming a table the device does not declare stops the project when it is read (`Project.read`), so validation does not report it again.
test("validate: a table named main or like a VRF, one nothing installs in, a rule nothing reaches", () => {
    expect(errors(withBlockB())).toEqual([]);

    const device = withBlockB();
    const routing = device.routing!;
    const broken: Device = {
        ...device,
        routing: {
            ...routing,
            vrfs: { oob: {} },
            tables: { ...routing.tables, main: {}, oob: {}, empty: {} },
            policy_routing: [
                { description: "Everything", routing_table: "block-b" },
                { match: { src: "192.0.2.0/24", dst: "2001:db8::/32" }, routing_table: "nope" },
                { match: { dst: "2001:db8::/32" }, routing_table: "main", fallback: "main" },
            ],
            static_routes: [{ prefix: "192.0.2.0/24", blackhole: true, vrf: "oob", routing_table: "block-b" }],
        },
    };

    expect(errors(broken)).toEqual([
        "routing.static_routes 192.0.2.0/24 has both vrf and routing_table; a route is in one of them",
        "routing.tables has main, the main table every device has; give the table another name",
        "routing.tables oob has the name of a VRF; give the table another name",
        'routing.tables oob: nothing installs routes in it; give a static route or a BGP neighbor routing_table: "oob", or remove the table',
        'routing.tables empty: nothing installs routes in it; give a static route or a BGP neighbor routing_table: "empty", or remove the table',
        "routing.policy_routing[0] (Everything) matches every packet, so the rules after it never run; give it a match, or move it last",
        "routing.policy_routing[1]: src and dst differ in family, so no packet matches both",
        "routing.policy_routing[2] looks up main and has fallback; fallback is for another table, so remove it",
        // Its static routes replaced, block-b has no route for any of originated_prefixes.
        "routeros cannot express routing.vrfs.oob, a VRF with no interface: RouterOS needs one in each. Give it its interfaces with vrf, or leave the VRF out",
        'routing.bgp.neighbors.as64510 would announce nothing: On RouterOS a session announces from its own table, block-b, which has no route for any of originated_prefixes. Add the routes it announces to block-b too, such as { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } in routing.static_routes',
    ]);
});

test("a platform that has not tested routing tables refuses them, by the field", () => {
    const refused = Platforms.get("vrp")
        .unsupported(onVrp(withBlockB()))
        .filter((field) => /table|policy_routing/.test(field));

    expect(refused).toEqual([
        "routing.bgp.neighbors.as64510.routing_table, not built yet",
        "routing.static_routes 2001:db8:200::/48 routing_table, a routing table beside the main one is not tested on a device yet",
        "routing.tables, a routing table beside the main one is not tested on a device yet",
        "routing.policy_routing, policy routing is not tested on a device yet",
        "routing.bgp.neighbors.as64510.routing_table, a routing table beside the main one is not tested on a device yet",
    ]);
    expect(platform.unsupported(withBlockB())).toEqual([]);

    // Junos builds tables and policy routing, experimentally, but puts no BGP session's routes in a table.
    expect(
        Platforms.get("junos")
            .unsupported(onJunos(withBlockB()))
            .filter((field) => /table|policy_routing/.test(field))
    ).toEqual([
        "routing.bgp.neighbors.as64510.routing_table, not built for Junos: a session of the main instance puts its routes in another table only through a RIB group, untried",
    ]);
});

test("FortiOS refuses a table beside the main one, which it has none of, and policy routing to it", () => {
    const { name, site, connection, system, routing } = withBlockB();
    const firewall: Device = { name, site, connection, system: { users: system?.users }, routing, platform: "fortios", model: "FG-3700D" };
    const refused = Platforms.get("fortios")
        .unsupported(firewall)
        .filter((field) => /table|policy_routing/.test(field));

    expect(refused).toEqual([
        "routing.tables, FortiOS 6.2 has no routing table beside its VRFs",
        "routing.policy_routing, FortiOS 6.2 policy routes send traffic to a next hop, not to a table",
        "routing.static_routes 2001:db8:200::/48 routing_table, FortiOS 6.2 has no routing table beside its VRFs",
        "routing.bgp.neighbors.as64510.routing_table, FortiOS 6.2 has no routing table beside its VRFs",
    ]);
});

test("a table on a neighbor group installs its sessions in it, as a table on the session does", () => {
    const device = withBlockB();
    const routing = device.routing!;
    const { as64510: _, ...neighbors } = routing.bgp!.neighbors!;
    const grouped: Device = {
        ...device,
        routing: {
            ...routing,
            bgp: {
                ...routing.bgp!,
                neighbor_groups: {
                    as64510: {
                        remote_as: 64510,
                        role: "provider",
                        import_policy: "TRANSIT-IN",
                        export_policy: "AS64510-OUT",
                        routing_table: "block-b",
                    },
                },
                neighbors: {
                    ...neighbors,
                    "as64510-1": { neighbor_group: "as64510", address: "2001:db8:ffff::2" },
                    as64511: {
                        address: "2001:db8:ffff::3",
                        remote_as: 64511,
                        role: "provider",
                        import_policy: "TRANSIT-IN",
                        export_policy: "AS64510-OUT",
                        routing_table: "block-b",
                    },
                },
            },
        },
    };

    const rendered = platform.render(grouped);
    expect(rendered).toMatch(/add as=64500 .*name=as64510-1 .*remote.as=64510 routing-table=block-b\n/);
    expect(rendered).toMatch(/add as=64500 .*name=as64511 .*remote.as=64511 routing-table=block-b\n/);
    expect(errors(grouped)).toEqual([]);
});

test("main written out is the main table: it renders, validates and is accepted everywhere as if left out", () => {
    const routing = edge.routing!;
    const written: Device = {
        ...edge,
        routing: {
            ...routing,
            static_routes: routing.static_routes!.map((route) => ({ ...route, routing_table: "main" })),
            bgp: {
                ...routing.bgp!,
                neighbors: Object.fromEntries(
                    Object.entries(routing.bgp!.neighbors!).map(([name, neighbor]) => [name, { ...neighbor!, routing_table: "main" }])
                ),
            },
        },
    };

    expect(platform.render(written)).toBe(platform.render(edge));
    expect(errors(written)).toEqual([]);
    expect(platform.checks?.(written) ?? []).toEqual([]);

    expect(
        Platforms.get("junos")
            .unsupported(onJunos(written))
            .filter((field) => /table/.test(field))
    ).toEqual([]);
});

test("a network the session's export rejects anyway needs no route in its table, so no warning", () => {
    const device = withBlockB();
    const routing = device.routing!;
    const onlyBlockB: Device = {
        ...device,
        routing: {
            ...routing,
            policies: {
                ...routing.policies,
                "BLOCK-B-OUT": [
                    { description: "Block B", if: { prefix: "2001:db8:200::/48" }, then: "accept" },
                    { description: "Nothing else", then: "reject" },
                ],
            },
            bgp: {
                ...routing.bgp!,
                neighbors: {
                    ...routing.bgp!.neighbors,
                    as64510: { ...routing.bgp!.neighbors!["as64510"]!, export_policy: "BLOCK-B-OUT" },
                },
            },
        },
    };

    expect(platform.checks?.(onlyBlockB) ?? []).toEqual([]);
});

test("an export that accepts through a call or by prefix_set warns only about a prefix it accepts and its table lacks", () => {
    const device = withBlockB();
    const routing = device.routing!;
    const warnings = (policies: Record<string, PolicyRule[]>, prefixSets: Record<string, PrefixSet> = {}) =>
        (
            platform.checks?.({
                ...device,
                routing: {
                    ...routing,
                    prefix_sets: { ...routing.prefix_sets, ...prefixSets },
                    policies: { ...routing.policies, ...policies },
                    bgp: {
                        ...routing.bgp!,
                        neighbors: {
                            ...routing.bgp!.neighbors,
                            as64510: { ...routing.bgp!.neighbors!["as64510"]!, export_policy: "AS64510-OUT" },
                        },
                    },
                },
            }) ?? []
        ).map((finding) => finding.message);
    const ours =
        'routing.bgp.neighbors.as64510 does not announce 2001:db8:100::/48: On RouterOS a session announces from its own table, block-b, which has no route for it. If its export should announce it, add { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } to routing.static_routes';

    // The region's transit is told only about block B, through a call: our own block needs no route in its table.
    const blockB = { "block-b": { prefixes: { v6: "2001:db8:200::/48" } } } satisfies Record<string, PrefixSet>;
    const throughCall = (accept: PolicyRule[]) => ({
        "ANNOUNCE-BLOCK-B": accept,
        "AS64510-OUT": [{ call: "ANNOUNCE-BLOCK-B" }, { then: "reject" }] satisfies PolicyRule[],
    });
    expect(warnings(throughCall([{ if: { prefix_set: "block-b" }, then: "accept" }]), blockB)).toEqual([]);
    expect(warnings(throughCall([{ if: { prefix: "2001:db8:200::/48" }, then: "accept" }]))).toEqual([]);
    expect(
        warnings(
            throughCall([
                { if: { prefix: "2001:db8:200::/48" }, then: "accept" },
                { if: { prefix: "2001:db8:100::/48" }, then: "accept" },
            ])
        )
    ).toEqual([ours]);

    // By prefix_set, which also takes a more specific prefix inside one of its own.
    const bySet = { "AS64510-OUT": [{ if: { prefix_set: "block-b" }, then: "accept" }, { then: "reject" }] satisfies PolicyRule[] };
    expect(warnings(bySet, blockB)).toEqual([]);
    expect(warnings(bySet, { "block-b": { prefixes: ["2001:db8:200::/48", "2001:db8::/32"] } })).toEqual([ours]);

    // A policy that calls itself, or one called twice, is read once.
    const looping = {
        "ANNOUNCE-BLOCK-B": [{ if: { prefix_set: "block-b" }, then: "accept" }, { call: "AS64510-OUT" }] satisfies PolicyRule[],
        "AS64510-OUT": [{ call: "ANNOUNCE-BLOCK-B" }, { call: "ANNOUNCE-BLOCK-B" }, { then: "reject" }] satisfies PolicyRule[],
    };
    expect(warnings(looping, blockB)).toEqual([]);
});
