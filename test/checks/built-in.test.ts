import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { BuiltInChecks } from "../../src/checks/built-in";
import type { Device, PolicyRule, PrefixSet } from "../../src/model";
import { Fixtures } from "../fixtures";

const router = Fixtures.device("platforms--example-router");
const switchDevice = Fixtures.device("platforms--example-switch");

const withExport = (rules: PolicyRule[], device: Device = router): Device => ({
    ...device,
    routing: { ...device.routing, policies: { ...device.routing?.policies, "UPSTREAM-OUT": rules } },
});

const guestsUntrusted = (device: Device): Device => ({
    ...device,
    switching: {
        ...device.switching,
        vlans: { ...device.switching?.vlans, guests: { ...device.switching!.vlans!.guests!, untrusted: true } },
    },
});

test("`exports_end_in_reject` finds an export that does not end with a reject that has no condition", () => {
    const findings = BuiltInChecks.run([withExport([{ then: "accept" }])], { exports_end_in_reject: true });
    expect(findings.map((finding) => finding.message)).toContain(
        'routing.bgp.neighbors.upstream-1: export_policy UPSTREAM-OUT must end with a reject rule that has no if. Add { then: "reject" } at the end.'
    );

    expect(BuiltInChecks.run([withExport([{ then: "accept" }])], {})).toEqual([]);
    expect(Checks.run([withExport([{ then: "accept" }])], { exports_end_in_reject: true }).map((finding) => finding.message)).toContain(
        'routing.bgp.neighbors.upstream-1: export_policy UPSTREAM-OUT must end with a reject rule that has no if. Add { then: "reject" } at the end.'
    );
});

test("`exports_end_in_reject` follows an export that calls a policy at its end, as the policies of a community scheme do", () => {
    const calling = (shared: PolicyRule[]): Device => ({
        ...router,
        routing: { ...router.routing, policies: { ...router.routing?.policies, "UPSTREAM-OUT": [{ call: "SHARED" }], SHARED: shared } },
    });
    const messages = (device: Device) => BuiltInChecks.run([device], { exports_end_in_reject: true }).map((finding) => finding.message);

    expect(messages(calling([{ then: "reject" }]))).toEqual([]);
    expect(messages(calling([{ then: "accept" }]))).toContain(
        'routing.bgp.neighbors.upstream-1: export_policy UPSTREAM-OUT must end with a reject rule that has no if. Add { then: "reject" } at the end.'
    );
});

test("`untrusted_vlans` finds an untrusted VLAN and a trusted VLAN on one interface that is not next to a filtering device", () => {
    expect(BuiltInChecks.vlansOf({ access_vlan: "a", trunk_vlans: ["b"] })).toEqual(["a", "b"]);

    const check = { untrusted_vlans: { filtering_devices: ["example-router"] } };
    expect(BuiltInChecks.run([guestsUntrusted(switchDevice)], check).map((finding) => finding.message)).toEqual([
        "interfaces.lag.uplink has an untrusted VLAN and a trusted VLAN, but it does not connect to one of filtering_devices. Remove one of the VLANs, or add the link to mixed_links.",
        "interfaces.vlan_interface.guests gives an address to untrusted VLAN guests. Only one of filtering_devices can do this. Remove the interface, or move it to a filtering device.",
    ]);
});

test("`untrusted_vlans` lets a link between two switches extend a site, with trusted and untrusted VLANs", () => {
    const extension = (name: string, far: string): Device =>
        guestsUntrusted({
            ...switchDevice,
            name,
            interfaces: { ethernet: { "sfp-1": { trunk_vlans: ["guests", "management"], link: { device: far, port: "sfp-1" } } } },
        });
    const devices = [extension("near", "far"), extension("far", "near")];

    expect(BuiltInChecks.run(devices, { untrusted_vlans: { filtering_devices: [] } })).toHaveLength(2);
    expect(BuiltInChecks.run(devices, { untrusted_vlans: { filtering_devices: [], mixed_links: [["near", "far"]] } })).toEqual([]);
});

test("`native_vlans_are_dead_ends` keeps a native VLAN on one trunk and off all other ports", () => {
    const withPorts = (ethernet: Record<string, object>, lag: Record<string, object> = {}): Device => ({
        ...switchDevice,
        name: "sw",
        interfaces: { ethernet, lag },
    });
    const run = (device: Device) => BuiltInChecks.run([device], { native_vlans_are_dead_ends: true });

    const alone = withPorts({ "sfp-1": { trunk_vlans: ["servers"], native_vlan: "guests" }, "sfp-2": { access_vlan: "servers" } });
    expect(run(alone)).toEqual([]);

    const shared = withPorts(
        { "sfp-1": { trunk_vlans: ["servers"], native_vlan: "guests" }, "sfp-2": { in_lag: "uplink" } },
        { uplink: { mode: "lacp", trunk_vlans: ["servers"], native_vlan: "guests" } }
    );
    expect(run(shared).map((finding) => finding.message)).toEqual([
        "native VLAN guests is native on interfaces.ethernet.sfp-1, interfaces.lag.uplink. Give each trunk a different native VLAN.",
    ]);

    const member = withPorts({
        "sfp-1": { trunk_vlans: ["servers", "guests"], native_vlan: "guests" },
        "sfp-2": { access_vlan: "guests" },
    });
    expect(run(member).map((finding) => finding.message)).toEqual([
        "native VLAN guests is also an access or tagged VLAN on interfaces.ethernet.sfp-1. Use a different VLAN for one of them.",
        "native VLAN guests is also an access or tagged VLAN on interfaces.ethernet.sfp-2. Use a different VLAN for one of them.",
    ]);
});

test("`exports_end_in_reject` ignores an export to a customer", () => {
    const exported = withExport([{ then: "accept" }]);
    const bgp = exported.routing!.bgp!;
    const asCustomer: Device = {
        ...exported,
        routing: {
            ...exported.routing,
            bgp: { ...bgp, neighbor_groups: { upstream: { ...bgp.neighbor_groups!.upstream!, role: "customer" } } },
        },
    };
    const aboutUpstream = (devices: Device[]) =>
        BuiltInChecks.run(devices, { exports_end_in_reject: true }).filter((finding) =>
            finding.message.startsWith("routing.bgp.neighbors.upstream-1")
        );

    expect(aboutUpstream([exported])).toHaveLength(1);
    expect(aboutUpstream([asCustomer])).toEqual([]);
});

test("`imports_end_in_accept_or_reject` finds an import if its last rule has a condition or has no `then`", () => {
    const withImport = (rules: PolicyRule[]): Device => ({
        ...router,
        routing: { ...router.routing, policies: { ...router.routing?.policies, "UPSTREAM-IN": rules } },
    });
    const run = (rules: PolicyRule[]) =>
        BuiltInChecks.run([withImport(rules)], { imports_end_in_accept_or_reject: true }).map((finding) => finding.message);

    expect(run([{ if: { rpki: "invalid" }, then: "reject" }, { then: "accept" }])).toEqual([]);
    expect(run([{ if: { rpki: "invalid" }, then: "reject" }])).toContain(
        'routing.bgp.neighbors.upstream-1: import_policy UPSTREAM-IN must end with an accept rule or a reject rule that has no if. Add { then: "accept" } or { then: "reject" } at the end.'
    );
    expect(run([{ set: { local_pref: 200 } }])).toContain(
        'routing.bgp.neighbors.upstream-1: import_policy UPSTREAM-IN must end with an accept rule or a reject rule that has no if. Add { then: "accept" } or { then: "reject" } at the end.'
    );
});

test("`tunnels_outside_offered` finds a tunnel if its source address is in a prefix that a neighbor receives through the tunnel", () => {
    const tunnelled: Device = {
        ...withExport([{ if: { prefix: "198.51.100.0/24" }, then: "accept" }, { then: "reject" }]),
        interfaces: {
            ...router.interfaces,
            gre: { tunnel: { local_address: "198.51.100.1", remote_address: "192.0.2.200", addresses: ["203.0.113.0/30"] } },
        },
    };
    const run = (device: Device) => BuiltInChecks.run([device], { tunnels_outside_offered: true }).map((finding) => finding.message);

    expect(run(tunnelled)).toEqual([
        "interfaces.gre.tunnel uses local_address 198.51.100.1, and routing.bgp.neighbors.upstream-1 gets 198.51.100.0/24, which contains it. Use a local_address that is not in a prefix that this neighbor gets.",
    ]);
    expect(
        run({
            ...tunnelled,
            interfaces: { ...tunnelled.interfaces, gre: { tunnel: { ...tunnelled.interfaces!.gre!.tunnel!, local_address: "192.0.2.1" } } },
        })
    ).toEqual([]);
});

test("`tunnels_outside_offered` finds a tunnel if its source address is in a prefix set that the export accepts", () => {
    const tunnelled: Device = {
        ...withExport([{ if: { prefix_set: "ours" }, then: "accept" }, { then: "reject" }]),
        interfaces: {
            ...router.interfaces,
            gre: { tunnel: { local_address: "198.51.100.1", remote_address: "192.0.2.200", addresses: ["203.0.113.0/30"] } },
        },
    };
    const withOurs = (ours: PrefixSet): Device => ({ ...tunnelled, routing: { ...tunnelled.routing, prefix_sets: { ours } } });
    const run = (device: Device) => BuiltInChecks.run([device], { tunnels_outside_offered: true }).map((finding) => finding.message);

    const finding =
        "interfaces.gre.tunnel uses local_address 198.51.100.1, and routing.bgp.neighbors.upstream-1 gets 198.51.100.0/24, which contains it. Use a local_address that is not in a prefix that this neighbor gets.";
    expect(run(withOurs({ prefixes: ["2001:db8::/32", "198.51.100.0/24"] }))).toEqual([finding]);
    expect(run(withOurs({ prefixes: { main: "198.51.100.0/24" } }))).toEqual([finding]);
    expect(run(withOurs({ prefixes: ["192.0.2.0/24"] }))).toEqual([]);

    expect(run(withOurs({ source: { registry: "ripe-stat", query: "AS64500", family: "ipv4" } }))).toEqual([]);
});

test("`tunnels_outside_offered` finds a tunnel if its source address is in a prefix that the export accepts through a call", () => {
    const called = withExport([{ call: "ANNOUNCE" }, { then: "reject" }]);
    const tunnelled: Device = {
        ...called,
        routing: {
            ...called.routing,
            policies: { ...called.routing!.policies, ANNOUNCE: [{ if: { prefix: "198.51.100.0/24" }, then: "accept" }] },
        },
        interfaces: {
            ...router.interfaces,
            gre: { tunnel: { local_address: "198.51.100.1", remote_address: "192.0.2.200", addresses: ["203.0.113.0/30"] } },
        },
    };

    expect(BuiltInChecks.run([tunnelled], { tunnels_outside_offered: true }).map((finding) => finding.message)).toEqual([
        "interfaces.gre.tunnel uses local_address 198.51.100.1, and routing.bgp.neighbors.upstream-1 gets 198.51.100.0/24, which contains it. Use a local_address that is not in a prefix that this neighbor gets.",
    ]);
});

test("`exports_end_in_reject` gives no error for an export that accepts each prefix and ends with a reject", () => {
    const rules: PolicyRule[] = [
        { description: "Our IPv4", if: { prefix: "192.0.2.0/24" }, then: "accept" },
        { if: { prefix: "2001:db8::/32" }, then: "accept" },
        { description: "Nothing else", then: "reject" },
    ];

    expect(BuiltInChecks.run([withExport(rules)], { exports_end_in_reject: true })).toEqual([]);
});
