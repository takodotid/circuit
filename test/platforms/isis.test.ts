import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

type Isis = NonNullable<NonNullable<Device["routing"]>["isis"]>;

const options = { secrets: false, rollback: 10 };

function withIsis(fixture: string, isis: Isis): Device {
    const device = Fixtures.device(fixture);
    return { ...device, routing: { ...device.routing, isis } };
}

const core = (loopback: Isis["interfaces"][string], link: string): Isis => ({
    net: "49.0001.1920.0000.2255.00",
    level_capability: "level-2",
    address_families: ["ipv4"],
    interfaces: { loopback, [link]: { network: "point-to-point", metric: 100 } },
});

const both = (link: string): Isis => ({
    net: "49.0001.1920.0000.2255.00",
    level_capability: "level-1-2",
    address_families: ["ipv4", "ipv6"],
    interfaces: { loopback: { metric: 50 }, [link]: { metric: 200 } },
});

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

const ROUTEROS_PRINTED = `/routing isis instance
add afi=ip areas=49.0001 metric-type=wide name=isis system-id=1920.0000.2255
/routing isis interface-template
add instance=isis interfaces=loopback levels=l2 passive
add instance=isis interfaces=uplink levels=l2 ptp ptp.l2.metric=100
`;

const routerosIsis = (render: string) => render.replace(/\/routing isis instance\n[\s\S]*?(?=\/(?!routing isis))/, ROUTEROS_PRINTED);

test("RouterOS writes the NET as areas and a system ID, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const desired = routeros.render(withIsis("platforms--example-router", core({ passive: true }, "uplink")));

    expect(desired).toContain("add afi=ip areas=49.0001 metric-type=wide name=isis system-id=1920.0000.2255");
    expect(desired).toContain("add ptp instance=isis interfaces=uplink levels=l2 ptp.l2.metric=100");
    expect(routeros.plan(desired, routerosIsis(desired), options).steps).toEqual([]);
});

test("RouterOS unsets a metric before it changes the link type or the passive flag of a template, because the router rejects the opposite sequence", () => {
    const routeros = Platforms.get("routeros");
    const desired = routeros.render(withIsis("platforms--example-router", core({ passive: true }, "uplink")));
    const changed = routeros.render(withIsis("platforms--example-router", both("uplink")));

    expect(sent("routeros", changed, routerosIsis(desired))).toEqual([
        "/routing isis instance set [ find name=isis ] afi=ip,ipv6",
        "/routing isis interface-template set [ find instance=isis and interfaces=loopback ] !passive levels=l1,l2 bcast.l1.metric=50 bcast.l2.metric=50",
        "/routing isis interface-template unset [ find instance=isis and interfaces=uplink ] ptp.l2.metric",
        "/routing isis interface-template set [ find instance=isis and interfaces=uplink ] !ptp levels=l1,l2 bcast.l1.metric=200 bcast.l2.metric=200",
    ]);
    expect(routeros.unsupported(withIsis("platforms--example-router", core({ passive: true, metric: 10 }, "uplink")))).toContain(
        "routing.isis.interfaces.loopback.metric with passive: RouterOS rejects a metric on a passive interface. Remove metric."
    );
});

test("Junos puts the NET on lo0.0 and the ISO family on each interface, and uses wide metrics only on its levels", () => {
    const junos = Platforms.get("junos");
    const desired = junos.render(withIsis("platforms--example-aggregation-switch", core({ passive: true }, "sfp-47")));

    for (const statement of [
        "set interfaces lo0 unit 0 family iso address 49.0001.1920.0000.2255.00",
        "set interfaces xe-0/0/47 unit 0 family iso",
        "set protocols isis level 1 disable",
        "set protocols isis level 2 wide-metrics-only",
        "set protocols isis no-ipv6-routing",
        "set protocols isis interface lo0.0 passive",
        "set protocols isis interface xe-0/0/47.0 point-to-point",
        "set protocols isis interface xe-0/0/47.0 level 2 metric 100",
    ])
        expect(desired).toContain(statement);

    const changed = junos.render(withIsis("platforms--example-aggregation-switch", both("sfp-47")));
    expect(sent("junos", changed, desired)).toEqual([
        "delete protocols isis level 1 disable",
        "delete protocols isis no-ipv6-routing",
        "delete protocols isis interface lo0.0 passive",
        "delete protocols isis interface xe-0/0/47.0 point-to-point",
        "delete protocols isis interface xe-0/0/47.0 level 2 metric 100",
        "set protocols isis level 1 wide-metrics-only",
        "set protocols isis interface lo0.0 level 1 metric 50",
        "set protocols isis interface lo0.0 level 2 metric 50",
        "set protocols isis interface xe-0/0/47.0 level 1 metric 200",
        "set protocols isis interface xe-0/0/47.0 level 2 metric 200",
    ]);

    const plain = { ...core({}, "sfp-47"), interfaces: { loopback: {}, "sfp-47": {} } };
    const withoutMetric = junos.render(withIsis("platforms--example-aggregation-switch", plain));
    expect(sent("junos", withoutMetric, changed)).toEqual(
        expect.arrayContaining([
            "delete protocols isis interface xe-0/0/47.0 level 1",
            "delete protocols isis interface xe-0/0/47.0 level 2",
            "delete protocols isis interface lo0.0 level 1",
            "delete protocols isis interface lo0.0 level 2",
        ])
    );
});

test("FortiOS writes the link type of a loopback as loopback, and the plan against the printed config is empty", () => {
    const fortios = Platforms.get("fortios");
    const section = /^config router isis\n[\s\S]*?^end\n/m;
    const desired = fortios.render(withIsis("platforms--example-firewall", core({}, "sfp-6"))).match(section)![0];

    const redistributed = ["connected", "rip", "ospf", "bgp", "static"];
    const printed = `config router isis
    set is-type level-2-only
    set metric-style wide
    config isis-net
        edit 1
            set net 49.0001.1920.0000.2255.00
        next
    end
    config isis-interface
        edit "loopback"
            set status enable
            set network-type loopback
        next
        edit "port6"
            set status enable
            set network-type point-to-point
            set wide-metric-l2 100
        next
    end
${["redistribute", "redistribute6"].flatMap((list) => redistributed.map((source) => `    config ${list} "${source}"\n    end\n`)).join("")}end
`;
    expect(sent("fortios", desired, printed)).toEqual([]);

    const changed = fortios.render(withIsis("platforms--example-firewall", both("sfp-6"))).match(section)![0];
    expect(sent("fortios", changed, printed)).toEqual([
        "config router isis",
        "set is-type level-1-2",
        "config isis-interface",
        'edit "loopback"',
        "set status6 enable",
        "set wide-metric-l1 50",
        "set wide-metric-l2 50",
        "next",
        'edit "port6"',
        "unset network-type",
        "set status6 enable",
        "set wide-metric-l1 200",
        "set wide-metric-l2 200",
        "next",
        "end",
        "end",
    ]);
});

test("FortiOS rejects passive and a different link type on a loopback, and Raisecom ROS rejects an interface that the switch does not have", () => {
    const fortios = withIsis("platforms--example-firewall", core({ passive: true, network: "point-to-point" }, "sfp-6"));
    expect(Platforms.get("fortios").unsupported(fortios)).toEqual(
        expect.arrayContaining([
            "routing.isis.interfaces.loopback.passive: FortiOS has no passive interface for IS-IS. Only a loopback makes no adjacency. Remove passive.",
            "routing.isis.interfaces.loopback.network: On FortiOS, the network type of a loopback is always loopback. Remove network.",
        ])
    );

    const isis = core({}, "management");
    expect(Platforms.get("raisecom-ros").unsupported(withIsis("platforms--example-core-switch", isis))).toContain(
        "routing.isis.interfaces.loopback: IS-IS runs only on routed ports, loopbacks, and VLAN interfaces on this platform. Remove this interface."
    );
});

test("a NET ends with 00 after a system ID of three groups, a metric is wide, and IS-IS is not in a VRF", () => {
    const device = withIsis("platforms--example-router", {
        net: "49.0001.1920.0000.2255" as Isis["net"],
        level_capability: "level-2",
        address_families: [],
        interfaces: { uplink: { metric: 16_777_215 }, guests: {} },
    });
    const findings = Checks.run([device], undefined).filter((finding) => finding.message.startsWith("routing.isis"));

    expect(findings.map((finding) => finding.message)).toEqual([
        "routing.isis.net is '49.0001.1920.0000.2255', which is not a NET. Write the area, the system ID (three groups of four hex digits), and 00, such as 49.0001.0102.5500.1001.00.",
        "routing.isis.address_families is empty. Write one or more of ipv4 and ipv6.",
        "routing.isis.interfaces.uplink.metric 16777215 is not an integer from 1 to 16777214.",
        "routing.isis.interfaces.guests: guests is in VRF guests, but IS-IS runs in the main routing table. Remove the interface from routing.isis.interfaces.",
    ]);
});

const key = { secret: "ISIS_KEY" };
const md5 = { algorithm: "hmac-md5", key } as const;

test("Junos signs each level with its key or with the key for all levels, and the plan against the printed cipher is empty", () => {
    const junos = Platforms.get("junos");
    const levels: Isis["levels"] = {
        1: { authentication: { algorithm: "hmac-md5", key: { secret: "ISIS_L1_KEY" } } },
        2: { authentication: md5 },
    };
    const desired = junos.render(withIsis("platforms--example-aggregation-switch", { ...both("sfp-47"), levels }));

    for (const statement of [
        "set protocols isis level 1 authentication-key <secret:ISIS_L1_KEY>",
        "set protocols isis level 1 authentication-type md5",
        "set protocols isis level 2 authentication-key <secret:ISIS_KEY>",
        "set protocols isis level 2 authentication-type md5",
    ])
        expect(desired).toContain(statement);

    const instance = junos.render(withIsis("platforms--example-aggregation-switch", { ...core({}, "sfp-47"), authentication: md5 }));
    expect(instance).toContain("set protocols isis level 2 authentication-key <secret:ISIS_KEY>");
    expect(instance).not.toContain("level 1 authentication");

    const printed = desired
        .replace("authentication-key <secret:ISIS_L1_KEY>", 'authentication-key "$9$OtF6REyXxdw2aEcYoJU.m1RhSevX7Vg4Z"')
        .replace("authentication-key <secret:ISIS_KEY>", 'authentication-key "$9$HmPQtpBRclP5hreMN-qmfT36tu1SyKO1"');
    expect(sent("junos", desired, printed)).toEqual([]);
});

test("FortiOS keeps the key of each level in a key chain, which MD5 needs, and unsets a chain before its MD5 mode", () => {
    const fortios = Platforms.get("fortios");
    const sections = /^config router (?:key-chain|isis)\n[\s\S]*?^end\n/gm;
    const render = (isis: Isis) => fortios.render(withIsis("platforms--example-firewall", isis)).match(sections)!.join("");
    const desired = render({ ...core({}, "sfp-6"), authentication: md5 });

    const signed = `
            set auth-keychain-l2 "circuit-isis-l2"
            set auth-mode-l2 md5`;
    const printed = `config router key-chain
    edit "circuit-isis-l2"
        config key
            edit "1"
                set accept-lifetime 00:00:00 01 01 2001 infinite
                set send-lifetime 00:00:00 01 01 2001 infinite
                set key-string "<redacted>"
            next
        end
    next
end
config router isis
    set is-type level-2-only
    set auth-mode-l2 md5
    set auth-keychain-l2 "circuit-isis-l2"
    set metric-style wide
    config isis-net
        edit 1
            set net 49.0001.1920.0000.2255.00
        next
    end
    config isis-interface
        edit "loopback"
            set status enable
            set network-type loopback${signed}
        next
        edit "port6"
            set status enable
            set network-type point-to-point${signed}
            set wide-metric-l2 100
        next
    end
end
`;
    expect(sent("fortios", desired, printed)).toEqual([]);

    const unsigned = render(core({}, "sfp-6"));
    const undo = ["unset auth-keychain-l2", "unset auth-mode-l2"];
    expect(sent("fortios", unsigned, printed)).toEqual([
        "config router isis",
        ...undo,
        "config isis-interface",
        'edit "loopback"',
        ...undo,
        "next",
        'edit "port6"',
        ...undo,
        "next",
        "end",
        "end",
        "config router key-chain",
        'delete "circuit-isis-l2"',
        "end",
    ]);
});

test("RouterOS rejects IS-IS authentication, because 7.24 does not have it", () => {
    const routeros = Platforms.get("routeros");
    const refused = (isis: Partial<Isis>) =>
        routeros.unsupported(withIsis("platforms--example-router", { ...core({}, "uplink"), ...isis }));

    expect(refused({ authentication: md5 })).toContain(
        "routing.isis.authentication: RouterOS 7.24 has no IS-IS authentication. Remove authentication."
    );
    expect(refused({ levels: { 2: { authentication: md5 } } })).toContain(
        "routing.isis.levels.2.authentication: RouterOS 7.24 has no IS-IS authentication. Remove authentication."
    );
});

test("the settings of a level are for a level that the device runs, and the config gives its key one time", () => {
    const device = withIsis("platforms--example-router", {
        ...core({}, "uplink"),
        authentication: md5,
        levels: { 1: {}, 2: { authentication: md5 } },
    });
    const findings = Checks.run([device], undefined).filter((finding) => finding.message.startsWith("routing.isis"));

    expect(findings.map((finding) => finding.message)).toEqual([
        "routing.isis.levels.1: level_capability is level-2, thus the device does not run level 1. Remove it.",
        "routing.isis.levels.2.authentication is set, but routing.isis.authentication signs all levels. Remove one of them.",
    ]);
});

test("Junos sets the overload bit, and enables BFD on an interface for each family, as the switch printed them", () => {
    const junos = Platforms.get("junos");
    const isis: Isis = { ...both("sfp-47"), overload_bit: true, interfaces: { "sfp-47": { network: "point-to-point", bfd: true } } };
    const device = withIsis("platforms--example-aggregation-switch", isis);
    const desired = junos.render(device);

    for (const statement of [
        "set protocols isis overload",
        "set protocols isis interface xe-0/0/47.0 family inet bfd-liveness-detection minimum-interval 300",
        "set protocols isis interface xe-0/0/47.0 family inet6 bfd-liveness-detection minimum-interval 300",
    ])
        expect(desired).toContain(statement);

    const timed = junos.render({ ...device, routing: { ...device.routing, bfd: { interval: 100, multiplier: 5 } } });
    expect(timed).toContain("set protocols isis interface xe-0/0/47.0 family inet bfd-liveness-detection minimum-interval 100");
    expect(timed).toContain("set protocols isis interface xe-0/0/47.0 family inet bfd-liveness-detection multiplier 5");

    const plain = junos.render(
        withIsis("platforms--example-aggregation-switch", { ...both("sfp-47"), interfaces: { "sfp-47": { network: "point-to-point" } } })
    );
    expect(sent("junos", plain, desired)).toEqual([
        "delete protocols isis overload",
        "delete protocols isis interface xe-0/0/47.0 family inet",
        "delete protocols isis interface xe-0/0/47.0 family inet6",
    ]);
});

test("RouterOS rejects the overload bit and BFD, because its IS-IS does not have them", () => {
    const isis: Isis = { ...core({}, "uplink"), overload_bit: true, interfaces: { uplink: { bfd: true } } };
    expect(Platforms.get("routeros").unsupported(withIsis("platforms--example-router", isis))).toEqual(
        expect.arrayContaining([
            "routing.isis.overload_bit: RouterOS 7.24 has no IS-IS overload bit. Remove overload_bit.",
            "routing.isis.interfaces.uplink.bfd: RouterOS 7.24 has no BFD for IS-IS. Remove bfd.",
        ])
    );
});

test("validate shows a warning that RouterOS on the two levels sends all level 2 routes into level 1, because no setting prevents it", () => {
    const warnings = (isis: Isis) =>
        Checks.run([withIsis("platforms--example-router", isis)], undefined)
            .filter((finding) => finding.level === "warning" && finding.message.startsWith("routing.isis"))
            .map((finding) => finding.message);

    expect(warnings(both("uplink"))).toEqual([
        "routing.isis.level_capability is level-1-2. On RouterOS 7.24, a router on the two levels leaks all level 2 routes into level 1, and no setting stops this. The level 1 routers of its area get all routes of level 2, but no default route.",
    ]);
    expect(warnings(core({ passive: true }, "uplink"))).toEqual([]);
    expect(warnings({ ...both("uplink"), level2_to_level1: { import_policy: "loopbacks" } })).toEqual([]);
});

test("FortiOS sets the overload bit, and rejects BFD, because its IS-IS does not have it", () => {
    const fortios = Platforms.get("fortios");
    const section = /^config router isis\n[\s\S]*?^end\n/m;
    const render = (isis: Isis) => fortios.render(withIsis("platforms--example-firewall", isis)).match(section)![0];
    const desired = render({ ...core({}, "sfp-6"), overload_bit: true });

    const printed = `config router isis
    set is-type level-2-only
    set overload-bit enable
    set metric-style wide
    config isis-net
        edit 1
            set net 49.0001.1920.0000.2255.00
        next
    end
    config isis-interface
        edit "loopback"
            set status enable
            set network-type loopback
        next
        edit "port6"
            set status enable
            set network-type point-to-point
            set wide-metric-l2 100
        next
    end
end
`;
    expect(sent("fortios", desired, printed)).toEqual([]);
    expect(sent("fortios", render(core({}, "sfp-6")), printed)).toEqual(["config router isis", "unset overload-bit", "end"]);

    const bfd = withIsis("platforms--example-firewall", { ...core({}, "sfp-6"), interfaces: { "sfp-6": { bfd: true } } });
    expect(fortios.unsupported(bfd)).toContain("routing.isis.interfaces.sfp-6.bfd: FortiOS 6.2 has no BFD for IS-IS. Remove bfd.");
});

function fortiosLeaking(isis: Isis): Device {
    const fixture = Fixtures.device("platforms--example-firewall");
    return {
        ...fixture,
        routing: {
            ...fixture.routing,
            prefix_sets: {
                ...fixture.routing?.prefix_sets,
                "loopbacks-v4": { prefixes: ["192.0.2.0/25"] },
                "loopbacks-v6": { prefixes: ["2001:db8:2::/48"] },
            },
            policies: {
                ...fixture.routing?.policies,
                loopbacks: [
                    { if: { prefix_set: "loopbacks-v4" }, then: "accept" },
                    { if: { prefix: "198.51.100.128/26" }, then: "accept" },
                    { if: { prefix_set: "loopbacks-v6" }, then: "accept" },
                    { then: "reject" },
                ],
            },
            isis,
        },
    };
}

const FORTIOS_LEAK_PRINTED = `config router access-list
    edit "loopbacks"
        config rule
            edit 1
                set prefix 192.0.2.0 255.255.255.128
            next
            edit 2
                set prefix 198.51.100.128 255.255.255.192
                set exact-match enable
            next
            edit 3
                set action deny
                set prefix any
            next
        end
    next
end
config router access-list6
    edit "loopbacks"
        config rule
            edit 1
                set prefix6 2001:db8:2::/48
            next
            edit 2
                set action deny
                set prefix6 any
            next
        end
    next
end
config router isis
    set metric-style wide
    set redistribute-l2 enable
    set redistribute-l2-list "loopbacks"
    set redistribute6-l2 enable
    set redistribute6-l2-list "loopbacks"
    config isis-net
        edit 1
            set net 49.0001.1920.0000.2255.00
        next
    end
    config isis-interface
        edit "loopback"
            set status enable
            set status6 enable
            set network-type loopback
            set wide-metric-l1 50
            set wide-metric-l2 50
        next
        edit "port6"
            set status enable
            set status6 enable
            set wide-metric-l1 200
            set wide-metric-l2 200
        next
    end
end
`;

test("FortiOS sends level 2 routes into level 1 through an access list for each family, with `--experimental`, and the printed config causes no change", () => {
    const fortios = Platforms.get("fortios");
    const sections = /^config router (?:access-list6?|isis)\n[\s\S]*?^end\n/gm;
    const render = (isis: Isis) => fortios.render(fortiosLeaking(isis)).match(sections)!.join("");
    const device = fortiosLeaking({ ...both("sfp-6"), level2_to_level1: { import_policy: "loopbacks" } });

    expect(fortios.experimental!(device)).toContain("routing.isis.level2_to_level1");
    expect(fortios.unsupported(device).filter((gap) => gap.startsWith("routing.isis"))).toEqual([]);
    expect(sent("fortios", render({ ...both("sfp-6"), level2_to_level1: { import_policy: "loopbacks" } }), FORTIOS_LEAK_PRINTED)).toEqual(
        []
    );

    const ipv4: Isis = { ...both("sfp-6"), address_families: ["ipv4"], level2_to_level1: { import_policy: "loopbacks" } };
    expect(sent("fortios", render(ipv4), FORTIOS_LEAK_PRINTED)).toEqual([
        "config router isis",
        "unset redistribute6-l2-list",
        "unset redistribute6-l2",
        "config isis-interface",
        'edit "loopback"',
        "unset status6",
        "next",
        'edit "port6"',
        "unset status6",
        "next",
        "end",
        "end",
        "config router access-list6",
        'delete "loopbacks"',
        "end",
    ]);

    expect(sent("fortios", render(both("sfp-6")), FORTIOS_LEAK_PRINTED)).toEqual([
        "config router isis",
        "unset redistribute6-l2-list",
        "unset redistribute6-l2",
        "unset redistribute-l2-list",
        "unset redistribute-l2",
        "end",
        "config router access-list6",
        'delete "loopbacks"',
        "end",
        "config router access-list",
        'delete "loopbacks"',
        "end",
    ]);
});

test("FortiOS rejects a prefix length in the policy of the leak, because an access list cannot match it", () => {
    const device = fortiosLeaking({ ...both("sfp-6"), level2_to_level1: { import_policy: "loopbacks" } });
    const policies = {
        ...device.routing?.policies,
        loopbacks: [{ call: "short" }],
        short: [{ if: { prefix_length: { max: 24 } }, then: "accept" as const }],
    };

    expect(Platforms.get("fortios").unsupported({ ...device, routing: { ...device.routing, policies } })).toContain(
        "routing.policies.short[0].if.prefix_length, in routing.isis.level2_to_level1: FortiOS uses an access list here, and an access list cannot match a prefix length. Match prefix or prefix_set."
    );
});

test("Junos routes IPv6 in a different topology with the same interface metric, with `--experimental`, and the printed config causes no change", () => {
    const junos = Platforms.get("junos");
    const single: Isis = { ...core({ passive: true }, "sfp-47"), address_families: ["ipv4", "ipv6"] };
    const device = withIsis("platforms--example-aggregation-switch", { ...single, multi_topology: true });
    const desired = junos.render(device);
    expect(junos.experimental!(device)).toContain("routing.isis.multi_topology");

    const printed = `set protocols isis interface xe-0/0/47.0 level 2 metric 100
set protocols isis interface xe-0/0/47.0 level 2 ipv6-unicast-metric 100
set protocols isis interface xe-0/0/47.0 point-to-point
set protocols isis interface lo0.0 passive
set protocols isis level 1 disable
set protocols isis level 2 wide-metrics-only
set protocols isis topologies ipv6-unicast
`;
    const others = desired
        .split("\n")
        .filter((line) => !line.startsWith("set protocols isis "))
        .join("\n");
    expect(sent("junos", desired, `${others}\n${printed}`)).toEqual([]);

    expect(sent("junos", junos.render(withIsis("platforms--example-aggregation-switch", single)), desired)).toEqual([
        "delete protocols isis topologies",
        "delete protocols isis interface xe-0/0/47.0 level 2 ipv6-unicast-metric",
    ]);
});

test("RouterOS, FortiOS, and Raisecom ROS reject multi-topology, and multi-topology needs IPv6 in IS-IS", () => {
    const isis: Isis = { ...core({}, "uplink"), address_families: ["ipv4", "ipv6"], multi_topology: true };
    expect(Platforms.get("routeros").unsupported(withIsis("platforms--example-router", isis))).toContain(
        "routing.isis.multi_topology: RouterOS 7.24 routes IPv6 only in the topology of IPv4. Remove multi_topology."
    );
    const fortios = withIsis("platforms--example-firewall", { ...isis, interfaces: { "sfp-6": {} } });
    expect(Platforms.get("fortios").unsupported(fortios)).toContain(
        "routing.isis.multi_topology: FortiOS has only one IS-IS topology for IPv4 and IPv6. Remove it."
    );
    expect(Platforms.get("raisecom-ros").unsupported(withIsis("platforms--example-core-switch", isis))).toContain(
        "routing.isis.multi_topology: ROS 6.5.2 has no multi-topology IS-IS. Remove multi_topology."
    );

    const ipv4Only = withIsis("platforms--example-router", { ...core({}, "uplink"), multi_topology: true });
    const findings = Checks.run([ipv4Only], undefined).filter((finding) => finding.message.startsWith("routing.isis"));
    expect(findings.map((finding) => finding.message)).toEqual([
        "routing.isis.multi_topology is on, but IS-IS does not route IPv6. Add ipv6 to address_families, or remove multi_topology.",
    ]);
});

test("Junos sends level 2 routes into level 1 through an IS-IS export policy, with `--experimental`, and the printed config causes no change", () => {
    const junos = Platforms.get("junos");
    const fixture = Fixtures.device("platforms--example-aggregation-switch");
    const leaking = (isis: Isis): Device => ({
        ...fixture,
        routing: {
            ...fixture.routing,
            prefix_sets: { ...fixture.routing?.prefix_sets, loopbacks: { prefixes: ["192.0.2.0/24"] } },
            policies: {
                ...fixture.routing?.policies,
                loopbacks: [{ if: { prefix_set: "loopbacks" }, then: "accept" }, { then: "reject" }],
            },
            isis,
        },
    });
    const isis: Isis = { ...both("sfp-47"), address_families: ["ipv4"] };
    const device = leaking({ ...isis, level2_to_level1: { import_policy: "loopbacks" } });
    const desired = junos.render(device);
    expect(junos.experimental!(device)).toContain("routing.isis.level2_to_level1");
    expect(junos.unsupported(device).filter((field) => field.startsWith("routing.isis"))).toEqual([]);

    const printed = `set policy-options policy-statement circuit-isis-level2-to-level1 from protocol isis
set policy-options policy-statement circuit-isis-level2-to-level1 from level 2
set policy-options policy-statement circuit-isis-level2-to-level1 from policy loopbacks
set policy-options policy-statement circuit-isis-level2-to-level1 to protocol isis
set policy-options policy-statement circuit-isis-level2-to-level1 to level 1
set policy-options policy-statement circuit-isis-level2-to-level1 then accept
set policy-options policy-statement loopbacks term 1 from prefix-list-filter loopbacks orlonger
set policy-options policy-statement loopbacks term 1 then accept
set policy-options policy-statement loopbacks term 2 then reject
set protocols isis export circuit-isis-level2-to-level1
`;
    const leak = /circuit-isis-level2-to-level1|policy-statement loopbacks /;
    const others = desired
        .split("\n")
        .filter((line) => !leak.test(line))
        .join("\n");
    expect(sent("junos", desired, `${others}\n${printed}`)).toEqual([]);

    expect(sent("junos", junos.render(leaking(isis)), desired)).toEqual([
        "delete policy-options policy-statement circuit-isis-level2-to-level1",
        "delete policy-options policy-statement loopbacks",
        "delete protocols isis export",
    ]);
});

const sha1 = { algorithm: "hmac-sha-1", key_id: 1, key } as const;

test("Junos signs a level with HMAC-SHA-1 from a key chain, with `--experimental`, and the printed config causes no change", () => {
    const junos = Platforms.get("junos");
    const device = withIsis("platforms--example-aggregation-switch", {
        ...both("sfp-47"),
        levels: { 1: { authentication: md5 }, 2: { authentication: sha1 } },
    });
    const desired = junos.render(device);
    expect(junos.experimental!(device)).toContain("routing.isis.levels.2.authentication.algorithm hmac-sha-1");

    const chain = "set security authentication-key-chains key-chain circuit-isis-l2-keys key 1";
    for (const statement of [
        "set protocols isis level 1 authentication-key <secret:ISIS_KEY>",
        "set protocols isis level 1 authentication-type md5",
        "set protocols isis level 2 authentication-key-chain circuit-isis-l2-keys",
        `${chain} secret <secret:ISIS_KEY>`,
        `${chain} start-time 2001-1-1.00:00:00`,
        `${chain} algorithm hmac-sha-1`,
        `${chain} options isis-enhanced`,
    ])
        expect(desired).toContain(statement);

    const printed = desired
        .replace("authentication-key <secret:ISIS_KEY>", 'authentication-key "$9$HmPQtpBRclP5hreMN-qmfT36tu1SyKO1"')
        .replace("secret <secret:ISIS_KEY>", 'secret "$9$OtF6REyXxdw2aEcYoJU.m1RhSevX7Vg4Z"')
        .replace("start-time 2001-1-1.00:00:00", 'start-time "2001-1-1.00:00:00 +0700"');
    expect(sent("junos", desired, printed)).toEqual([]);

    const changed = junos.render(
        withIsis("platforms--example-aggregation-switch", {
            ...both("sfp-47"),
            levels: { 1: { authentication: sha1 }, 2: { authentication: sha1 } },
        })
    );
    expect(sent("junos", changed, printed)).toEqual([
        "delete protocols isis level 1 authentication-key",
        "delete protocols isis level 1 authentication-type",
        "set protocols isis level 1 authentication-key-chain circuit-isis-l1-keys",
        "set security authentication-key-chains key-chain circuit-isis-l1-keys key 1 secret <secret:ISIS_KEY>",
        "set security authentication-key-chains key-chain circuit-isis-l1-keys key 1 start-time 2001-1-1.00:00:00",
        "set security authentication-key-chains key-chain circuit-isis-l1-keys key 1 algorithm hmac-sha-1",
        "set security authentication-key-chains key-chain circuit-isis-l1-keys key 1 options isis-enhanced",
    ]);
});

test("Junos 21.4 rejects HMAC-SHA2 and a key ID above 63, FortiOS 6.2 has only HMAC-MD5 for IS-IS, and a key ID has 2 bytes", () => {
    const sha256 = { algorithm: "hmac-sha-256", key_id: 64, key } as const;
    const junos = withIsis("platforms--example-aggregation-switch", { ...core({}, "sfp-47"), levels: { 2: { authentication: sha256 } } });
    expect(Platforms.get("junos").unsupported(junos)).toEqual(
        expect.arrayContaining([
            "routing.isis.levels.2.authentication.algorithm hmac-sha-256: Junos 21.4 signs IS-IS only with hmac-md5 or hmac-sha-1. Write one of them.",
            "routing.isis.levels.2.authentication.key_id 64: A Junos key chain numbers its keys from 0 to 63. Write a number in that range.",
        ])
    );

    const fortios = withIsis("platforms--example-firewall", { ...core({}, "sfp-6"), authentication: sha1 });
    expect(Platforms.get("fortios").unsupported(fortios)).toContain(
        'routing.isis.authentication with algorithm hmac-sha-1: FortiOS 6.2 has only hmac-md5 for IS-IS. Write algorithm: "hmac-md5", and remove key_id.'
    );

    const device = withIsis("platforms--example-router", { ...core({}, "uplink"), authentication: { ...sha1, key_id: 65_536 } });
    const findings = Checks.run([device], undefined).filter((finding) => finding.message.startsWith("routing.isis"));
    expect(findings.map((finding) => finding.message)).toEqual([
        "routing.isis.authentication.key_id 65536 is not an integer from 0 to 65535.",
    ]);
});
