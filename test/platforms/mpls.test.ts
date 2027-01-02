import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { DeviceChecks } from "../../src/checks/device";
import type { Device, Mpls, PolicyRule } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

function withMpls(fixture: string, mpls: Mpls): Device {
    const device = Fixtures.device(fixture);
    const ospf = device.routing!.ospf!;
    const backbone = ospf.areas["0.0.0.0"]!;
    const areas = { ...ospf.areas, "0.0.0.0": { ...backbone, interfaces: { ...backbone.interfaces, loopback: { passive: true } } } };
    return { ...device, routing: { ...device.routing, ospf: { ...ospf, areas }, mpls } };
}

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

const ROUTER: Mpls = { ldp: { lsr_id: "192.0.2.255", interfaces: ["uplink"] } };

test("RouterOS enables MPLS on each LDP interface, then starts LDP from the LSR ID, and removes them in the opposite sequence", () => {
    const routeros = Platforms.get("routeros");
    const device = withMpls("platforms--example-router", ROUTER);
    const desired = routeros.render(device);
    const without = routeros.render({ ...device, routing: { ...device.routing, mpls: undefined } });

    expect(sent("routeros", desired, without)).toEqual([
        "/mpls interface add interface=uplink",
        "/mpls ldp add afi=ip lsr-id=192.0.2.255 transport-addresses=192.0.2.255",
        "/mpls ldp interface add interface=uplink",
    ]);
    expect(sent("routeros", without, desired)).toEqual([
        "/mpls ldp interface remove [ find interface=uplink ]",
        "/mpls ldp remove [ find (vrf=main or !vrf) ]",
        "/mpls interface remove [ find interface=uplink ]",
    ]);

    const printed = `${without}/mpls interface
add interface=uplink
/mpls ldp
add afi=ip lsr-id=192.0.2.255 transport-addresses=192.0.2.255
/mpls ldp interface
add interface=uplink
`;
    expect(sent("routeros", desired, printed)).toEqual([]);
});

test("Junos puts the MPLS family on each LDP interface, enables MPLS and LDP there, and deletes them fully", () => {
    const junos = Platforms.get("junos");
    const device = withMpls("platforms--example-aggregation-switch", { ldp: { lsr_id: "203.0.113.65", interfaces: ["sfp-47"] } });
    const desired = junos.render(device);

    for (const statement of [
        "set interfaces xe-0/0/47 unit 0 family mpls",
        "set protocols mpls interface xe-0/0/47.0",
        "set protocols ldp interface xe-0/0/47.0",
    ])
        expect(desired).toContain(statement);

    const without = junos.render({ ...device, routing: { ...device.routing, mpls: undefined } });
    expect(sent("junos", without, desired)).toEqual([
        "delete interfaces xe-0/0/47 unit 0 family mpls",
        "delete protocols mpls",
        "delete protocols ldp",
    ]);
});

test("MPLS on Junos is experimental", () => {
    const device = withMpls("platforms--example-aggregation-switch", { ldp: { lsr_id: "203.0.113.65", interfaces: ["sfp-47"] } });

    expect(Platforms.get("junos").experimental!(device)).toEqual(["routing.mpls"]);
});

test("Junos rejects an LSR ID that is not the router ID, because LDP uses the router ID", () => {
    const device = withMpls("platforms--example-aggregation-switch", { ldp: { lsr_id: "203.0.113.66", interfaces: ["sfp-47"] } });

    expect(Platforms.get("junos").unsupported(device)).toContain(
        "routing.mpls.ldp.lsr_id 203.0.113.66: Junos uses routing.router_id as the LSR ID. Write the same address in the two keys."
    );
});

test("FortiOS and Raisecom ROS reject MPLS", () => {
    const device = withMpls("platforms--example-router", ROUTER);

    expect(Platforms.get("fortios").unsupported({ ...device, platform: "fortios", model: "FG-3700D" })).toContain(
        "routing.mpls: FortiOS has no MPLS. Remove mpls."
    );
    expect(Platforms.get("raisecom-ros").unsupported({ ...device, platform: "raisecom-ros" } as Device)).toContain(
        "routing.mpls: Circuit does not build this on Raisecom ROS at this time. Remove routing.mpls."
    );
});

test("the LSR ID is the address of a loopback that OSPF or IS-IS announces", () => {
    expect(errors(withMpls("platforms--example-router", ROUTER))).toEqual([]);

    expect(errors(withMpls("platforms--example-router", { ldp: { lsr_id: "192.0.2.254", interfaces: ["uplink"] } }))).toContain(
        "routing.mpls.ldp.lsr_id 192.0.2.254 is not an address of a loopback, but LDP uses it for its sessions. Write the address of a loopback, such as 192.0.2.255."
    );

    const unannounced = { ...Fixtures.device("platforms--example-router") };
    unannounced.routing = { ...unannounced.routing, mpls: ROUTER };
    expect(errors(unannounced)).toContain(
        "routing.mpls.ldp.lsr_id 192.0.2.255 is on loopback loopback, but OSPF and IS-IS do not announce it. Thus other LDP routers cannot connect to it. Add loopback to routing.isis.interfaces, or to an area of routing.ospf, with passive: true."
    );
});

test("an LDP interface is a link in the main routing table with an IPv4 address, and it is in the list one time", () => {
    const device = withMpls("platforms--example-router", {
        ldp: { lsr_id: "192.0.2.255", interfaces: ["uplink", "uplink", "loopback", "guests"] },
    });

    expect(errors(device)).toEqual([
        "routing.mpls.ldp.interfaces uplink is in the list two times. Remove one of them.",
        "routing.mpls.ldp.interfaces loopback is a loopback, but LDP runs on links to other routers. Remove it.",
        "routing.mpls.ldp.interfaces guests is in VRF guests, but MPLS runs in the main routing table. Remove it.",
    ]);

    const switchDevice = withMpls("platforms--example-aggregation-switch", { ldp: { lsr_id: "203.0.113.65", interfaces: ["qsfp-48"] } });
    expect(errors(switchDevice)).toContain(
        "routing.mpls.ldp.interfaces qsfp-48 has no IPv4 address, thus LDP cannot find its neighbors. Give the interface an IPv4 address, or remove it."
    );
});

test("a targeted LDP session goes to the LSR ID of a different router, and it is in the list one time", () => {
    expect(errors(withMpls("platforms--example-router", { ldp: { ...ROUTER.ldp, targets: ["192.0.2.2", "192.0.2.3"] } }))).toEqual([]);

    const device = withMpls("platforms--example-router", {
        ldp: { ...ROUTER.ldp, targets: ["192.0.2.2", "192.0.2.2", "192.0.2.255", "192.0.2.256"] },
    });
    expect(errors(device)).toEqual([
        "routing.mpls.ldp.targets 192.0.2.2 is in the list two times. Remove one of them.",
        "routing.mpls.ldp.targets 192.0.2.255 is the LSR ID of this router. Write the LSR ID of the far router.",
        "routing.mpls.ldp.targets 192.0.2.256 is not an IPv4 address. Write the LSR ID of the far router, such as 192.0.2.2.",
    ]);
});

test("a target on a different router of the network needs a target back, because RouterOS does not answer without one", async () => {
    const devices = await Fixtures.example("mpls-core");
    const pe01 = devices["pe-01"]!;
    const pe03 = devices["pe-03"]!;
    const crossErrors = (network: Device[]) =>
        Checks.run(network, undefined)
            .filter((finding) => finding.level === "error")
            .map((finding) => `${finding.device}: ${finding.message}`);
    expect(crossErrors([pe01, devices["pe-02"]!, pe03])).toEqual([]);

    const oneWay = { ...pe03, routing: { ...pe03.routing, mpls: { ldp: { ...pe03.routing!.mpls!.ldp, targets: [] } } } };
    expect(crossErrors([pe01, devices["pe-02"]!, oneWay])).toEqual([
        "pe-01: routing.mpls.ldp.targets 10.255.0.3 is the LSR ID of pe-03, but pe-03 has no target to 10.255.0.1. Thus it can ignore the targeted hellos of this router. Write 10.255.0.1 in routing.mpls.ldp.targets of pe-03.",
    ]);
});

test("RouterOS writes each target as a static LDP neighbor that sends targeted hellos, and removes only the neighbors that it wrote", () => {
    const routeros = Platforms.get("routeros");
    const device = withMpls("platforms--example-router", { ldp: { ...ROUTER.ldp, targets: ["192.0.2.2"] } });
    const desired = routeros.render(device);
    const without = routeros.render(withMpls("platforms--example-router", ROUTER));

    expect(desired).toContain("/mpls ldp neighbor\nadd send-targeted=yes transport=192.0.2.2\n");
    expect(sent("routeros", desired, without)).toEqual(["/mpls ldp neighbor add send-targeted=yes transport=192.0.2.2"]);
    expect(sent("routeros", without, desired)).toEqual(["/mpls ldp neighbor remove [ find transport=192.0.2.2 and !dynamic ]"]);
    expect(sent("routeros", desired, desired)).toEqual([]);
});

test("Junos rejects targeted LDP while its MPLS is experimental", () => {
    const device = withMpls("platforms--example-aggregation-switch", {
        ldp: { lsr_id: "203.0.113.65", interfaces: ["sfp-47"], targets: ["203.0.113.66"] },
    });

    expect(Platforms.get("junos").unsupported(device)).toContain(
        "routing.mpls.ldp.targets: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router."
    );
});

function withLdpPolicies(
    ldp: Pick<Mpls["ldp"], "import_policy" | "export_policy" | "neighbors">,
    policies: Record<string, PolicyRule[]>
): Device {
    const device = withMpls("platforms--example-router", { ldp: { ...ROUTER.ldp, ...ldp } });
    const routing = device.routing!;
    return {
        ...device,
        routing: {
            ...routing,
            policies: { ...routing.policies, ...policies },
            prefix_sets: { ...routing.prefix_sets, loopbacks: { prefixes: ["192.0.2.0/24", "2001:db8::/32"] } },
        },
    };
}

const ldpGaps = (device: Device) =>
    Platforms.get("routeros")
        .unsupported(device)
        .filter((refused) => refused.includes("LDP"));

const LOOPBACKS: Record<string, PolicyRule[]> = {
    loopbacks: [{ if: { prefix_set: "loopbacks" }, then: "accept" }],
    own: [{ if: { prefix: "192.0.2.255/32" }, then: "accept" }, { call: "loopbacks" }, { if: { family: "ipv6" }, then: "accept" }],
};

test("an LDP policy only matches the prefix of a label, sets no value, and calls only policies that do the same", () => {
    expect(errors(withLdpPolicies({ import_policy: "loopbacks", export_policy: "own" }, LOOPBACKS))).toEqual([]);

    const device = withLdpPolicies(
        { export_policy: "labels" },
        {
            labels: [{ if: { prefix_set: "loopbacks", as_path_length: { max: 2 } }, then: "accept" }, { call: "more" }],
            more: [{ set: { local_pref: 200 }, then: "accept" }],
        }
    );
    expect(errors(device)).toEqual([
        "routing.mpls.ldp.export_policy labels: routing.policies.labels[0].if has as_path_length, but an LDP label has only a prefix. Use only family, prefix, prefix_set, prefix_length.",
        'routing.mpls.ldp.export_policy labels: routing.policies.more[0] has the key set, but an LDP label has no attributes. Remove set, and write then: "accept" or "reject".',
    ]);
});

test("RouterOS writes an LDP policy as label filters in sequence, puts the filters of each call in position, and rejects all other labels", () => {
    const routeros = Platforms.get("routeros");
    const device = withLdpPolicies({ import_policy: "loopbacks", export_policy: "own" }, LOOPBACKS);
    expect(ldpGaps(device)).toEqual([]);

    const desired = routeros.render(device);
    expect(desired).toContain("/mpls ldp accept-filter\nadd accept=yes prefix=192.0.2.0/24\nadd accept=no prefix=0.0.0.0/0\n");
    expect(desired).toContain(
        "/mpls ldp advertise-filter\nadd advertise=yes prefix=192.0.2.255/32\nadd advertise=yes prefix=192.0.2.0/24\nadd advertise=no prefix=0.0.0.0/0\n"
    );

    const decided = withLdpPolicies({ export_policy: "all" }, { all: [{ if: { family: "ipv4" }, then: "accept" }] });
    expect(routeros.render(decided)).toContain("/mpls ldp advertise-filter\nadd advertise=yes prefix=0.0.0.0/0\n/");
});

test("RouterOS rejects a rule in an LDP policy that a label filter cannot contain", () => {
    const device = withLdpPolicies(
        { import_policy: "labels" },
        {
            labels: [
                { if: { prefix: "192.0.2.0/24" }, then: "accept" },
                { if: { prefix: "192.0.2.1/32", prefix_set: "loopbacks" }, then: "accept" },
                { if: { prefix_length: { max: 32 } }, then: "accept" },
                { call: "fetched" },
            ],
            fetched: [{ if: { prefix_set: "upstream-origins" }, then: "reject" }],
        }
    );

    expect(ldpGaps(device)).toEqual([
        "routing.policies.labels[0].if.prefix 192.0.2.0/24 in an LDP policy: A RouterOS label filter also matches the longer prefixes in this prefix. Write a prefix set, because it also matches them.",
        "routing.policies.labels[1].if with prefix and prefix_set in an LDP policy: A RouterOS label filter matches only one prefix. Remove one of the two keys.",
        "routing.policies.labels[2].if.prefix_length in an LDP policy: A RouterOS label filter matches only a prefix. Remove prefix_length.",
        "routing.policies.fetched[0].if.prefix_set upstream-origins in an LDP policy: The set comes from a registry, and each of its prefixes must have a label filter. Write the prefixes.",
    ]);
});

test("Junos rejects LDP policies while its MPLS is experimental", () => {
    const device = withMpls("platforms--example-aggregation-switch", {
        ldp: {
            lsr_id: "203.0.113.65",
            interfaces: ["sfp-47"],
            import_policy: "labels",
            export_policy: "labels",
            neighbors: { "203.0.113.66": { import_policy: "labels" } },
        },
    });

    expect(Platforms.get("junos").unsupported(device)).toEqual(
        expect.arrayContaining([
            "routing.mpls.ldp.import_policy: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router.",
            "routing.mpls.ldp.export_policy: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router.",
            "routing.mpls.ldp.neighbors: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router.",
        ])
    );
});

test("the label policies of a neighbor are for the LSR ID of a different router, and match only the prefix of a label", () => {
    const fine = withLdpPolicies(
        { import_policy: "loopbacks", neighbors: { "192.0.2.2": { import_policy: "own", export_policy: "own" } } },
        LOOPBACKS
    );
    expect(errors(fine)).toEqual([]);

    const device = withLdpPolicies(
        {
            neighbors: {
                "192.0.2.255": { import_policy: "loopbacks" },
                "192.0.2.256": { export_policy: "loopbacks" },
                "192.0.2.3": {},
                "192.0.2.4": { export_policy: "set" },
            },
        },
        { ...LOOPBACKS, set: [{ set: { local_pref: 200 }, then: "accept" }] }
    );
    expect(errors(device)).toEqual([
        "routing.mpls.ldp.neighbors.192.0.2.255: 192.0.2.255 is the LSR ID of this router. Write the LSR ID of a neighbor.",
        "routing.mpls.ldp.neighbors.192.0.2.256: 192.0.2.256 is not an IPv4 address. Write the LSR ID of the neighbor, such as 192.0.2.2.",
        "routing.mpls.ldp.neighbors.192.0.2.3 has no policy. Write import_policy or export_policy, or remove the neighbor.",
        'routing.mpls.ldp.neighbors.192.0.2.4.export_policy set: routing.policies.set[0] has the key set, but an LDP label has no attributes. Remove set, and write then: "accept" or "reject".',
    ]);
});

test("RouterOS writes the label policy of a neighbor as filters for its LSR ID, before the filters for all other neighbors", () => {
    const routeros = Platforms.get("routeros");
    const device = withLdpPolicies(
        { import_policy: "loopbacks", export_policy: "loopbacks", neighbors: { "192.0.2.2": { import_policy: "own" } } },
        LOOPBACKS
    );
    expect(ldpGaps(device)).toEqual([]);

    const desired = routeros.render(device);
    expect(desired).toContain(
        "/mpls ldp accept-filter\nadd accept=yes neighbor=192.0.2.2 prefix=192.0.2.255/32\nadd accept=yes neighbor=192.0.2.2 prefix=192.0.2.0/24\nadd accept=no neighbor=192.0.2.2 prefix=0.0.0.0/0\nadd accept=yes prefix=192.0.2.0/24\nadd accept=no prefix=0.0.0.0/0\n"
    );
    expect(desired).toContain("/mpls ldp advertise-filter\nadd advertise=yes prefix=192.0.2.0/24\nadd advertise=no prefix=0.0.0.0/0\n");
    expect(routeros.plan(desired, desired, options).steps).toEqual([]);

    const wide = withLdpPolicies(
        { neighbors: { "192.0.2.2": { export_policy: "wide" } } },
        { wide: [{ if: { prefix: "192.0.2.0/24" }, then: "accept" }] }
    );
    expect(ldpGaps(wide)).toEqual([
        "routing.policies.wide[0].if.prefix 192.0.2.0/24 in an LDP policy: A RouterOS label filter also matches the longer prefixes in this prefix. Write a prefix set, because it also matches them.",
    ]);
});

test("RouterOS writes changed label filters again in sequence, then restarts LDP, and does not restart LDP when they do not change", () => {
    const routeros = Platforms.get("routeros");
    const device = withLdpPolicies({ export_policy: "own" }, LOOPBACKS);
    const desired = routeros.render(device);
    const without = routeros.render({ ...device, routing: { ...device.routing, mpls: { ldp: ROUTER.ldp } } });

    const restart = [
        "/mpls ldp set [ find (vrf=main or !vrf) ] disabled=yes",
        ":local waited 0; :while ([:len [/mpls ldp neighbor find where dynamic]] > 0 and $waited < 15) do={ :delay 1s; :set waited ($waited + 1) }",
        "/mpls ldp set [ find (vrf=main or !vrf) ] disabled=no",
    ];
    expect(sent("routeros", desired, without)).toEqual([
        ":global frameworkOldRules [/mpls ldp advertise-filter find]",
        "/mpls ldp advertise-filter add advertise=yes prefix=192.0.2.255/32",
        "/mpls ldp advertise-filter add advertise=yes prefix=192.0.2.0/24",
        "/mpls ldp advertise-filter add advertise=no prefix=0.0.0.0/0",
        ':global frameworkOldRules; /mpls ldp advertise-filter remove $frameworkOldRules; /system script environment remove [find name="frameworkOldRules"]',
        ...restart,
    ]);
    expect(sent("routeros", without, desired).slice(-restart.length)).toEqual(restart);

    const printed = desired.replace("add afi=ip lsr-id=", "add afi=ip disabled=no lsr-id=");
    expect(sent("routeros", desired, printed)).toEqual([]);
    const noMpls = routeros.render({ ...device, routing: { ...device.routing, mpls: undefined } });
    expect(sent("routeros", noMpls, desired).filter((line) => line.includes("disabled="))).toEqual([]);
});

function withLdpIpv6(ldp: Partial<Mpls["ldp"]> = {}): Device {
    const device = withMpls("platforms--example-router", {
        ldp: { ...ROUTER.ldp, address_families: ["ipv4", "ipv6"], ipv6_transport_address: "2001:db8:ffff::255", ...ldp },
    });
    const routing = device.routing!;
    return {
        ...device,
        interfaces: { ...device.interfaces, loopback: { loopback: { addresses: ["192.0.2.255/32", "2001:db8:ffff::255/128"] } } },
        routing: { ...routing, ospf: { ...routing.ospf!, address_families: ["ipv4", "ipv6"] } },
    };
}

test("LDP for IPv6 uses an IPv6 address of a loopback that OSPFv3 or IS-IS announces, and gives labels to IPv4 routes also", () => {
    expect(errors(withLdpIpv6())).toEqual([]);

    expect(errors(withLdpIpv6({ ipv6_transport_address: undefined }))).toEqual([
        "routing.mpls.ldp.address_families has ipv6, but the device has no ipv6_transport_address for the IPv6 sessions of LDP. Write ipv6_transport_address, with the IPv6 address of a loopback, such as 2001:db8:ffff::255.",
    ]);
    expect(errors(withLdpIpv6({ ipv6_transport_address: "2001:db8:ffff::254" }))).toEqual([
        "routing.mpls.ldp.ipv6_transport_address 2001:db8:ffff::254 is not an address of a loopback, but LDP uses it for its IPv6 sessions. Write the address of a loopback, such as 2001:db8:ffff::255.",
    ]);
    expect(errors(withLdpIpv6({ ipv6_transport_address: "192.0.2.255" as never }))).toEqual([
        "routing.mpls.ldp.ipv6_transport_address 192.0.2.255 is not an IPv6 address. Write the IPv6 address of a loopback, such as 2001:db8::1.",
    ]);
    expect(errors(withLdpIpv6({ address_families: ["ipv6"] }))).toEqual([
        'routing.mpls.ldp.address_families has no ipv4, but the LSR ID, the targets, and the pseudowires of LDP are IPv4. Write ["ipv4", "ipv6"].',
    ]);
    expect(errors(withLdpIpv6({ address_families: ["ipv4", "ipv4"] }))).toEqual([
        "routing.mpls.ldp.address_families has ipv4 two times. Remove one of them.",
        "routing.mpls.ldp.ipv6_transport_address 2001:db8:ffff::255 is only for the IPv6 sessions of LDP, but routing.mpls.ldp.address_families has no ipv6. Add ipv6 there, or remove ipv6_transport_address.",
    ]);

    const device = withLdpIpv6();
    const v2Only = { ...device, routing: { ...device.routing, ospf: { ...device.routing!.ospf!, address_families: ["ipv4"] as const } } };
    expect(errors(v2Only)).toEqual([
        "routing.mpls.ldp.ipv6_transport_address 2001:db8:ffff::255 is on loopback loopback, but OSPF and IS-IS do not announce it for IPv6. Thus other LDP routers cannot connect to it. Add loopback to routing.isis.interfaces, or to an area of routing.ospf, with passive: true. Add ipv6 to the address_families of that protocol.",
    ]);
});

test("RouterOS enables LDP for the two families from the LSR ID and the IPv6 transport address, and changes back to only IPv4", () => {
    const routeros = Platforms.get("routeros");
    const device = withLdpIpv6();
    expect(routeros.unsupported(device).filter((refused) => refused.includes("mpls"))).toEqual([]);

    const desired = routeros.render(device);
    const ipv4 = routeros.render(withMpls("platforms--example-router", ROUTER));
    expect(desired).toContain('/mpls ldp\nadd afi="ip,ipv6" lsr-id=192.0.2.255 transport-addresses="192.0.2.255,2001:db8:ffff::255"\n');
    expect(sent("routeros", desired, desired)).toEqual([]);
    expect(sent("routeros", desired, ipv4)).toContain(
        "/mpls ldp set [ find (vrf=main or !vrf) ] afi=ip,ipv6 transport-addresses=192.0.2.255,2001:db8:ffff::255"
    );
    expect(sent("routeros", ipv4, desired)).toContain("/mpls ldp set [ find (vrf=main or !vrf) ] afi=ip transport-addresses=192.0.2.255");
});

test("with LDP for IPv6, RouterOS also writes IPv6 label filters, and the last filter of each family rejects all other labels", () => {
    const routeros = Platforms.get("routeros");
    const base = withLdpIpv6({ import_policy: "loopbacks", export_policy: "own" });
    const device = {
        ...base,
        routing: {
            ...base.routing,
            policies: { ...base.routing!.policies, ...LOOPBACKS },
            prefix_sets: { ...base.routing!.prefix_sets, loopbacks: { prefixes: ["192.0.2.0/24", "2001:db8::/32"] } },
        },
    } as Device;
    expect(ldpGaps(device)).toEqual([]);

    const desired = routeros.render(device);
    expect(desired).toContain(
        "/mpls ldp accept-filter\nadd accept=yes prefix=192.0.2.0/24\nadd accept=yes prefix=2001:db8::/32\nadd accept=no prefix=0.0.0.0/0\nadd accept=no prefix=::/0\n"
    );
    expect(desired).toContain(
        "/mpls ldp advertise-filter\nadd advertise=yes prefix=192.0.2.255/32\nadd advertise=yes prefix=192.0.2.0/24\nadd advertise=yes prefix=2001:db8::/32\nadd advertise=yes prefix=::/0\nadd advertise=no prefix=0.0.0.0/0\n"
    );

    const wide = {
        ...device,
        routing: {
            ...device.routing,
            policies: { ...device.routing!.policies, own: [{ if: { prefix: "2001:db8::/32" }, then: "accept" }] },
        },
    } as Device;
    expect(ldpGaps(wide)).toEqual([
        "routing.policies.own[0].if.prefix 2001:db8::/32 in an LDP policy: A RouterOS label filter also matches the longer prefixes in this prefix. Write a prefix set, because it also matches them.",
    ]);
});

test("Junos rejects LDP for IPv6 while its MPLS is experimental", () => {
    const device = withMpls("platforms--example-aggregation-switch", {
        ldp: { lsr_id: "203.0.113.65", interfaces: ["sfp-47"], address_families: ["ipv4", "ipv6"], ipv6_transport_address: "2001:db8::65" },
    });

    expect(Platforms.get("junos").unsupported(device)).toEqual(
        expect.arrayContaining([
            "routing.mpls.ldp.address_families ipv6: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router.",
            "routing.mpls.ldp.ipv6_transport_address: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router.",
        ])
    );
});

test("with LDP for IPv6, RouterOS uses IPv4 sessions only when the config selects them, and rejects a target or a pseudowire without them", () => {
    const routeros = Platforms.get("routeros");
    const why =
        "with ipv6 in routing.mpls.ldp.address_families: RouterOS 7.24 then holds LDP sessions through IPv6, as RFC 7552 prefers. In a test, a session to an LSR ID stayed down. Write routing.mpls.ldp.prefer_ipv4_transport: true here and on each LDP router that has a session with this router.";
    expect(ldpGaps(withLdpIpv6({ targets: ["192.0.2.2"] }))).toEqual([`routing.mpls.ldp.targets ${why}`]);

    const preferred = withLdpIpv6({ targets: ["192.0.2.2"], prefer_ipv4_transport: true });
    expect(errors(preferred)).toEqual([]);
    expect(ldpGaps(preferred)).toEqual([]);
    const desired = routeros.render(preferred);
    expect(desired).toContain(
        '/mpls ldp\nadd afi="ip,ipv6" lsr-id=192.0.2.255 preferred-afi=ip transport-addresses="192.0.2.255,2001:db8:ffff::255"\n'
    );
    expect(sent("routeros", routeros.render(withLdpIpv6()), desired)).toContain(
        "/mpls ldp unset [ find (vrf=main or !vrf) ] preferred-afi"
    );

    expect(errors(withMpls("platforms--example-router", { ldp: { ...ROUTER.ldp, prefer_ipv4_transport: true } }))).toEqual([
        "routing.mpls.ldp.prefer_ipv4_transport is only for neighbors that run LDP for the two families, but routing.mpls.ldp.address_families has no ipv6. Remove prefer_ipv4_transport.",
    ]);
});

test("Junos rejects the IPv4 transport preference while its MPLS is experimental", () => {
    const device = withMpls("platforms--example-aggregation-switch", {
        ldp: {
            lsr_id: "203.0.113.65",
            interfaces: ["sfp-47"],
            address_families: ["ipv4", "ipv6"],
            ipv6_transport_address: "2001:db8::65",
            prefer_ipv4_transport: true,
        },
    });

    expect(Platforms.get("junos").unsupported(device)).toContain(
        "routing.mpls.ldp.prefer_ipv4_transport: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router."
    );
});
