import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, Isis, PolicyRule } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const options = { secrets: false, rollback: 10 };
const base = Fixtures.device("single-site--switch");
const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

const leak: Isis = {
    net: "49.0001.1920.0000.2255.00",
    level_capability: "level-1-2",
    address_families: ["ipv4", "ipv6"],
    overload_bit: true,
    level2_to_level1: { import_policy: "loopbacks" },
    interfaces: {},
};

const policies: Record<string, PolicyRule[]> = {
    loopbacks: [{ if: { prefix_set: "loopbacks" }, then: "accept" }, { then: "reject" }],
    "other-loopbacks": [{ if: { prefix: "198.51.100.0/24" }, then: "accept" }, { then: "reject" }],
};

function routed(isis: Isis): Device {
    return {
        ...base,
        routing: {
            ...base.routing,
            prefix_sets: { loopbacks: { prefixes: ["192.0.2.0/24", "2001:db8:ffff::/48"] } },
            policies,
            isis,
        },
    };
}

const PRINTED = `ip ip-prefix loopbacks index 10 permit 192.0.2.0 24 greater-equal 24 less-equal 32
ip ipv6-prefix loopbacks index 10 permit 2001:DB8:FFFF:: 48 greater-equal 48 less-equal 128
#
route-policy loopbacks permit node 10
 if-match ip-prefix loopbacks
 if-match ipv6 address prefix-list loopbacks
#
route-policy loopbacks deny node 20
#
isis 1
 cost-style wide
 network-entity 49.0001.1920.0000.2255.00
 import-route isis level-2 into level-1 filter-policy route-policy loopbacks
 set-overload
 #
 ipv6 enable topology standard
 ipv6 import-route isis level-2 into level-1 filter-policy route-policy loopbacks
 #
#
`;

const printed = (render: string) => `${render.replace(/^ip ip-prefix [\s\S]*?^isis 1\n[\s\S]*?^#\n/m, "")}${PRINTED}`;

test("VRP leaks level 2 routes into level 1 through the policy, and the output of the switch gives an empty plan", () => {
    const desired = vrp.render(routed(leak));

    expect(desired).toContain(
        [
            "isis 1",
            " cost-style wide",
            " network-entity 49.0001.1920.0000.2255.00",
            " import-route isis level-2 into level-1 filter-policy route-policy loopbacks",
            " set-overload",
            " ipv6 enable topology standard",
            " ipv6 import-route isis level-2 into level-1 filter-policy route-policy loopbacks",
            "#",
        ].join("\n")
    );
    expect(vrp.plan(desired, printed(desired), options).steps).toEqual([]);
    expect(vrp.unsupported(routed(leak))).toEqual([]);
    expect(vrp.experimental(routed(leak))).toEqual([]);
});

test("VRP writes the route policy before the IS-IS process that uses it", () => {
    const before = vrp.render(base);

    expect(sent(vrp.render(routed(leak)), before)).toEqual([
        "ip ip-prefix loopbacks index 10 permit 192.0.2.0 24 greater-equal 24 less-equal 32",
        "ip ipv6-prefix loopbacks index 10 permit 2001:DB8:FFFF:: 48 greater-equal 48 less-equal 128",
        "route-policy loopbacks deny node 20",
        "quit",
        "route-policy loopbacks permit node 10",
        "if-match ip-prefix loopbacks",
        "if-match ipv6 address prefix-list loopbacks",
        "quit",
        "isis 1",
        "network-entity 49.0001.1920.0000.2255.00",
        "cost-style wide",
        "import-route isis level-2 into level-1 filter-policy route-policy loopbacks",
        "set-overload",
        "ipv6 enable topology standard",
        "ipv6 import-route isis level-2 into level-1 filter-policy route-policy loopbacks",
        "quit",
    ]);
});

test("VRP adds a new NET before it removes the previous one, changes the policy of a leak, and removes the process before its policy", () => {
    const desired = vrp.render(routed(leak));
    const changed: Isis = {
        ...leak,
        net: "49.0002.1920.0000.2255.00",
        overload_bit: undefined,
        multi_topology: true,
        level2_to_level1: { import_policy: "other-loopbacks" },
    };

    expect(sent(vrp.render(routed(changed)), printed(desired))).toEqual([
        "ip ip-prefix circuit-prefix-198.51.100.0-24 index 10 permit 198.51.100.0 24",
        "ip ipv6-prefix circuit-no-ipv6 index 10 deny :: 0 less-equal 128",
        "route-policy other-loopbacks deny node 20",
        "quit",
        "route-policy other-loopbacks permit node 10",
        "if-match ip-prefix circuit-prefix-198.51.100.0-24",
        "if-match ipv6 address prefix-list circuit-no-ipv6",
        "quit",
        "isis 1",
        "network-entity 49.0002.1920.0000.2255.00",
        "undo set-overload",
        "undo network-entity 49.0001.1920.0000.2255.00",
        "import-route isis level-2 into level-1 filter-policy route-policy other-loopbacks",
        "ipv6 enable topology ipv6",
        "ipv6 import-route isis level-2 into level-1 filter-policy route-policy other-loopbacks",
        "quit",
        "undo route-policy loopbacks node 20",
        "undo route-policy loopbacks node 10",
    ]);

    expect(sent(vrp.render(base), printed(desired))).toEqual([
        "undo isis 1",
        "undo route-policy loopbacks node 20",
        "undo route-policy loopbacks node 10",
        "undo ip ipv6-prefix loopbacks index 10",
        "undo ip ip-prefix loopbacks index 10",
    ]);

    const withoutLeak = vrp.render(routed({ ...leak, level2_to_level1: undefined, address_families: ["ipv4"] }));
    expect(sent(withoutLeak, printed(desired))).toEqual(
        expect.arrayContaining([
            "undo ipv6 import-route isis level-2 into level-1",
            "undo ipv6 enable",
            "undo import-route isis level-2 into level-1",
        ])
    );
});

test("VRP runs IS-IS on VLAN interfaces after it enables IPv6 there, and removes the two before the process", () => {
    const isis: Isis = {
        ...leak,
        level_capability: "level-2",
        level2_to_level1: undefined,
        multi_topology: true,
        interfaces: { mgmt: { metric: 100, network: "point-to-point", passive: true } },
    };
    const desired = vrp.render(routed(isis));

    expect(desired).toContain(" is-level level-2\n");
    expect(desired).toContain(
        "interface Vlanif10\n ipv6 enable\n ip address 192.168.10.2 255.255.255.0\n isis enable 1\n isis ipv6 enable 1\n isis circuit-type p2p\n isis cost 100\n isis ipv6 cost 100\n isis silent\n#"
    );
    expect(vrp.unsupported(routed(isis))).toEqual([]);
    expect(vrp.experimental(routed(isis))).toEqual([]);
    expect(sent(vrp.render(base), desired)).toEqual([
        "interface Vlanif10",
        "undo isis silent",
        "undo isis ipv6 cost 100",
        "undo isis cost 100",
        "undo isis circuit-type",
        "undo isis ipv6 enable 1",
        "undo isis enable 1",
        "undo ipv6 enable",
        "quit",
        "undo isis 1",
        "undo ip ipv6-prefix loopbacks index 10",
        "undo ip ip-prefix loopbacks index 10",
    ]);
});

test("VRP rejects an unknown algorithm, a key for each level on a point-to-point link, and IS-IS on a port", () => {
    const refused: Isis = {
        ...leak,
        authentication: { algorithm: "hmac-sha-1", key_id: 1, key: { secret: "ISIS_KEY" } },
        levels: {
            1: { authentication: { algorithm: "hmac-sha-256", key_id: 1, key: { secret: "ISIS_L1_KEY" } } },
            2: { authentication: { algorithm: "hmac-md5", key: { secret: "ISIS_L2_KEY" } } },
        },
        interfaces: { mgmt: { network: "point-to-point" }, "10g-2": {} },
    };

    expect(vrp.unsupported(routed(refused))).toEqual([
        "routing.isis.authentication.algorithm hmac-sha-1: The switch signs IS-IS only with hmac-md5 or hmac-sha-256. Write one of these.",
        "routing.isis.interfaces.mgmt.network point-to-point with a key for each level: The switch sends one hello there for the two levels, and signs it with one key. Write routing.isis.authentication.",
        "routing.isis.interfaces.10g-2: On VRP, Circuit writes IS-IS only on a VLAN interface or a routed port. Write one of these.",
    ]);
});

test("only a router on the two levels leaks routes, through a policy that selects prefixes and sets no value", () => {
    const device: Device = {
        ...routed({ ...leak, level_capability: "level-2" }),
        routing: {
            ...routed(leak).routing,
            isis: { ...leak, level_capability: "level-2" },
            policies: {
                ...policies,
                loopbacks: [{ if: { prefix_set: "loopbacks", as_path_length: { max: 2 } }, set: { med: 10 }, then: "accept" }],
            },
        },
    };

    const messages = Checks.run([device], undefined)
        .map((finding) => finding.message)
        .filter((message) => message.startsWith("routing.isis"));
    expect(messages).toEqual([
        'routing.isis.level2_to_level1: level_capability is level-2, but only a router on the two levels can leak level 2 routes into level 1. Remove it, or write level_capability: "level-1-2".',
        "routing.isis.level2_to_level1.import_policy loopbacks: routing.policies.loopbacks[0].if has as_path_length, but a leak selects level 2 routes only by their prefix. Use only family, prefix, prefix_set, prefix_length.",
        'routing.isis.level2_to_level1.import_policy loopbacks: routing.policies.loopbacks[0] has the key set, but a leak does not change a route. Remove set, and write then: "accept" or "reject".',
    ]);
});

test("RouterOS rejects a leak between levels, and FortiOS has it as an experimental function", () => {
    const withLeak = (fixture: string, link: string): Device => {
        const device = Fixtures.device(fixture);
        return {
            ...device,
            routing: {
                ...device.routing,
                policies,
                isis: { ...leak, address_families: ["ipv4"], overload_bit: undefined, interfaces: { [link]: {} } },
            },
        };
    };

    expect(Platforms.get("routeros").unsupported(withLeak("platforms--example-router", "uplink"))).toContain(
        "routing.isis.level2_to_level1: RouterOS 7.24 leaks all level 2 routes into level 1, and l1.out-filter-chain does not stop them. Remove level2_to_level1."
    );
    const fortios = withLeak("platforms--example-firewall", "10g-2");
    expect(
        Platforms.get("fortios")
            .unsupported(fortios)
            .filter((gap) => gap.startsWith("routing.isis"))
    ).toEqual([]);
    expect(Platforms.get("fortios").experimental!(fortios)).toContain("routing.isis.level2_to_level1");
});
