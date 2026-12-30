import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, PolicyRule, PrefixSet } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const edge = Fixtures.device("edge-router--edge-01");
const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

function withBlockB(): Device {
    const routing = edge.routing!;
    return {
        ...edge,
        routing: {
            ...routing,
            policies: {
                ...routing.policies,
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

test("RouterOS renders a table, its rules, a route in it, and a session in it as the router printed them", () => {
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

    const printed = desired.replace(
        'add fib comment="Block B\'s own way out" name=block-b',
        'add comment="Block B\'s own way out" fib name=block-b'
    );
    expect(printed).not.toBe(desired);
    expect(platform.plan(desired, printed, options).steps).toEqual([]);
});

test("a rule that continues to `main` is a lookup, and a rule for an interface uses the name that the router prints", () => {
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

test("the plan adds the table first, writes its rules again in sequence, and removes the entries that use the table before the table", () => {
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

test("the plan restarts a session that moves to a different table, because a session gets a new routing-table only when it restarts", () => {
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
        '~ {"remote.address":"2001:db8:ffff::2/128","vrf":"main"} routing-table=main (the session restarts, because it uses a new routing-table only after a restart)'
    );

    const toTable = platform.plan(platform.render(device), platform.render(moved), options).steps.flatMap((step) => step.send);
    const restart = toTable.indexOf(`/routing bgp connection set ${selector} disabled=yes routing-table=block-b`);
    expect(restart).toBeGreaterThan(-1);
    expect(toTable[restart + 1]).toBe(
        ":local waited 0; :while ([:len [/routing bgp session find where remote.address=2001:db8:ffff::2]] > 0 and $waited < 30) do={ :delay 1s; :set waited ($waited + 1) }"
    );
    expect(toTable[restart + 2]).toBe(`/routing bgp connection set ${selector} disabled=no`);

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

test("a session in a table announces from it, thus no originated prefix in the table is an error, and one missing prefix is a warning", () => {
    const findings = (device: Device) => (platform.checks?.(device) ?? []).map((finding) => `${finding.level} ${finding.message}`);
    const device = withBlockB();
    const routing = device.routing!;

    expect(findings(device)).toEqual([
        'warning routing.bgp.neighbors.as64510: The session does not announce 2001:db8:100::/48. On RouterOS, a session announces only the routes of its table, and block-b has no route for this prefix. If its export must announce the prefix, add { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } to routing.static_routes.',
    ]);

    const onlyInMain: Device = {
        ...device,
        routing: { ...routing, static_routes: routing.static_routes!.filter((route) => !route.routing_table) },
    };
    expect(findings(onlyInMain)).toEqual([
        'error routing.bgp.neighbors.as64510: The session has no prefix to announce. On RouterOS, a session announces only the routes of its table, and block-b has no route for the originated_prefixes. Add its routes to block-b also, such as { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } in routing.static_routes.',
    ]);
    expect(errors(onlyInMain)).toContain(findings(onlyInMain)[0]!.slice("error ".length));
});

test("validate rejects a table with the name `main` or the name of a VRF, a table without routes, and a rule that has no effect", () => {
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
        "routing.static_routes 192.0.2.0/24 has vrf and routing_table. A route is in only one of them. Remove one.",
        "routing.tables has main, but each device has this table. Give your table a different name.",
        "routing.tables oob has the name of a VRF. Give the table a different name.",
        'routing.tables oob: the table gets no routes. Write routing_table: "oob" on a static route or a BGP neighbor, or remove the table.',
        'routing.tables empty: the table gets no routes. Write routing_table: "empty" on a static route or a BGP neighbor, or remove the table.',
        "routing.policy_routing[0] (Everything) matches all packets, thus the rules after it have no effect. Write match in it, or move it to the end.",
        "routing.policy_routing[1]: src and dst are of different families, thus no packet can match the rule. Write two IPv4 prefixes or two IPv6 prefixes.",
        'routing.policy_routing[2] has routing_table: "main" and fallback, but fallback is only for a different table. Remove fallback.',
        "routeros cannot use routing.vrfs.oob: The VRF has no interface, and RouterOS needs an interface in each VRF. Write vrf on its interfaces, or remove the VRF.",
        'routing.bgp.neighbors.as64510: The session has no prefix to announce. On RouterOS, a session announces only the routes of its table, and block-b has no route for the originated_prefixes. Add its routes to block-b also, such as { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } in routing.static_routes.',
    ]);
});

test("a platform on which routing tables are not tested rejects them, with the name of the field", () => {
    const refused = Platforms.get("vrp")
        .unsupported(onVrp(withBlockB()))
        .filter((field) => /table|policy_routing/.test(field));

    expect(refused).toEqual([
        "routing.bgp.neighbors.as64510.routing_table: Circuit cannot do this on VRP at this time. Remove routing_table.",
        "routing.static_routes 2001:db8:200::/48 routing_table: This is not tested on a device of this platform. Remove it.",
        "routing.tables: This is not tested on a device of this platform. Remove it.",
        "routing.policy_routing: This is not tested on a device of this platform. Remove it.",
        "routing.bgp.neighbors.as64510.routing_table: This is not tested on a device of this platform. Remove it.",
    ]);
    expect(platform.unsupported(withBlockB())).toEqual([]);

    expect(
        Platforms.get("junos")
            .unsupported(onJunos(withBlockB()))
            .filter((field) => /table|policy_routing/.test(field))
    ).toEqual([
        "routing.bgp.neighbors.as64510.routing_table: Circuit does not build this on Junos. A session of the main routing instance puts its routes in a different table only through a RIB group, and this was not tested.",
    ]);
});

test("FortiOS rejects a second table, because it has only the main routing table, and rejects policy routing to a table", () => {
    const { name, site, connection, system, routing } = withBlockB();
    const firewall: Device = { name, site, connection, system: { users: system?.users }, routing, platform: "fortios", model: "FG-3700D" };
    const refused = Platforms.get("fortios")
        .unsupported(firewall)
        .filter((field) => /table|policy_routing/.test(field));

    expect(refused).toEqual([
        "routing.tables: FortiOS 6.2 has no routing tables other than its VRFs. Use a VRF.",
        "routing.policy_routing: A policy route on FortiOS 6.2 sends traffic to a next hop, and not to a routing table. Remove policy_routing.",
        "routing.static_routes 2001:db8:200::/48 routing_table: FortiOS 6.2 has no routing tables other than its VRFs. Use a VRF.",
        "routing.bgp.neighbors.as64510.routing_table: FortiOS 6.2 has no routing tables other than its VRFs. Use a VRF.",
    ]);
});

test("a table on a neighbor group applies to its sessions, as a table on the session does", () => {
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

test("the name `main` identifies the main routing table, and its render and its checks are the same as without the field", () => {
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

test("a network that the export of the session rejects has no warning when its table does not have the route", () => {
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

test("an export that accepts through a call or a `prefix_set` causes a warning only for an accepted prefix that is not in its table", () => {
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
        'routing.bgp.neighbors.as64510: The session does not announce 2001:db8:100::/48. On RouterOS, a session announces only the routes of its table, and block-b has no route for this prefix. If its export must announce the prefix, add { prefix: "2001:db8:100::/48", blackhole: true, routing_table: "block-b" } to routing.static_routes.';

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

    const bySet = { "AS64510-OUT": [{ if: { prefix_set: "block-b" }, then: "accept" }, { then: "reject" }] satisfies PolicyRule[] };
    expect(warnings(bySet, blockB)).toEqual([]);
    expect(warnings(bySet, { "block-b": { prefixes: ["2001:db8:200::/48", "2001:db8::/32"] } })).toEqual([ours]);

    const looping = {
        "ANNOUNCE-BLOCK-B": [{ if: { prefix_set: "block-b" }, then: "accept" }, { call: "AS64510-OUT" }] satisfies PolicyRule[],
        "AS64510-OUT": [{ call: "ANNOUNCE-BLOCK-B" }, { call: "ANNOUNCE-BLOCK-B" }, { then: "reject" }] satisfies PolicyRule[],
    };
    expect(warnings(looping, blockB)).toEqual([]);
});
