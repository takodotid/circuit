import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosQos } from "../../src/platforms/eos/qos";

/** A core router of Terramix: routed ports, a trunk, and a LAG to Novaram. */
const core = {
    name: "core-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    switching: { vlans: { servers: { id: 10 } } },
} as Device;

const classes = {
    "best-effort": { dscp: ["cs0"], pcp: [0] },
    scavenger: { dscp: ["cs1"], pcp: [1] },
    video: { dscp: ["af41"], pcp: [4] },
    voice: { dscp: ["ef"], pcp: [5] },
} as const;

const uplink = {
    rate: "10G",
    queues: [
        { class: "voice", priority: "strict", max: "1G" },
        { class: "best-effort", share: 70 },
        { class: "video", share: 20 },
        { class: "scavenger", share: 10 },
    ],
} as const;

const qos = { default_class: "best-effort", classes, schedulers: { uplink } } as const;

const device = (settings: Partial<Device>): Device => ({ ...core, ...settings }) as Device;

const withPorts = (ethernet: object, extra: Partial<Device> = {}): Device =>
    device({ qos, interfaces: { ethernet }, ...extra } as Partial<Device>);

/** The numbers from `first` to `last`, as EOS's map lines list them. */
const range = (first: number, last: number): number[] => Array.from({ length: last - first + 1 }, (_, at) => first + at);

test("a device with no QoS has no line, no interface line, and no refusal", () => {
    const plain = withPorts({ "100g-1": { addresses: ["198.51.100.1/31"] } }, { qos: undefined });
    expect(EosQos.lines(plain)).toEqual([]);
    expect(EosQos.interfaceLines(plain, "100g-1")).toEqual([]);
    expect(EosQos.refused(plain)).toEqual([]);
});

test("each class takes a traffic class, the default class first, and only a code point EOS sends elsewhere prints", () => {
    // EOS sends DSCP 8 to 15 to traffic class 0 and CoS 1 to it, so those entries stay out of the lines.
    const dscp = [...range(0, 7), ...range(16, 33), ...range(35, 45), ...range(47, 63)].join(" ");
    expect(EosQos.lines(withPorts({}))).toEqual([
        `qos map dscp ${dscp} to traffic-class 0`,
        "qos map dscp 8 to traffic-class 1",
        "qos map dscp 34 to traffic-class 2",
        "qos map dscp 46 to traffic-class 3",
        "qos map cos 0 2 3 6 7 to traffic-class 0",
        "qos map cos 1 to traffic-class 1",
        "qos map cos 4 to traffic-class 2",
        "qos map cos 5 to traffic-class 3",
    ]);
});

test("a code point no class lists goes to the default class, so classes by DSCP alone send every PCP there", () => {
    const only = device({ qos: { default_class: "best-effort", classes: { "best-effort": { dscp: ["cs0"] } } } } as Partial<Device>);
    expect(EosQos.lines(only).filter((line) => line.startsWith("qos map cos"))).toEqual(["qos map cos 0 2 3 4 5 6 7 to traffic-class 0"]);
});

test("a port trusts the CoS, the DSCP, or nothing, and the default CoS or DSCP it sorts what carries none by is in the default class", () => {
    // Voice holds DSCP 0 and PCP 0, so a packet without a DSCP or a tag would take its class. The port's default is the first that is not.
    const device = withPorts(
        {
            "100g-1": { addresses: ["198.51.100.1/31"], qos_trust: ["dscp"] },
            "100g-2": { addresses: ["203.0.113.1/31"], qos_trust: ["pcp"] },
            "100g-3": { addresses: ["192.0.2.1/31"] },
        },
        {
            qos: {
                default_class: "best-effort",
                classes: { "best-effort": { dscp: ["cs1"], pcp: [1] }, voice: { dscp: ["cs0", "ef"], pcp: [0, 5] } },
            },
        } as Partial<Device>
    );

    expect(EosQos.interfaceLines(device, "100g-1")).toEqual(["qos trust dscp", "qos dscp 1"]);
    expect(EosQos.interfaceLines(device, "100g-2")).toEqual(["qos trust cos"]);
    expect(EosQos.interfaceLines(device, "100g-3")).toEqual(["no qos trust", "qos cos 1"]);
    expect(EosQos.refused(device)).toEqual([]);
});

test("a port with no default class and a default of 0 in it needs no default line", () => {
    const lines = EosQos.interfaceLines(withPorts({ "100g-1": { addresses: ["198.51.100.1/31"] } }), "100g-1");
    expect(lines).toEqual(["no qos trust"]);
});

test("EOS rewrites the CoS of what a DSCP-trusted or untrusted port took in, so it is turned off unless every port trusts the CoS", () => {
    const trusting = (trust: object) => withPorts({ "100g-1": { addresses: ["198.51.100.1/31"], ...trust } });
    expect(EosQos.lines(trusting({ qos_trust: ["dscp"] }))).toContain("no qos rewrite cos");
    expect(EosQos.lines(trusting({}))).toContain("no qos rewrite cos");
    expect(EosQos.lines(trusting({ qos_trust: ["pcp"] }))).not.toContain("no qos rewrite cos");
});

test("a LAG carries its own trust, and a port in it carries none", () => {
    const lag = withPorts({ "100g-1": { in_lag: "to-novaram" } }, {
        interfaces: {
            ethernet: { "100g-1": { in_lag: "to-novaram" } },
            lag: { "to-novaram": { id: 1, mode: "lacp", qos_trust: ["pcp"] } },
        },
    } as Partial<Device>);
    expect(EosQos.interfaceLines(lag, "to-novaram")).toEqual(["qos trust cos"]);
    expect(EosQos.interfaceLines(lag, "100g-1")).toEqual([]);
});

test("a scheduler is a queue for each class: the strict queue is the top class, the others share by their weights", () => {
    const device = withPorts({ "100g-1": { addresses: ["198.51.100.1/31"], scheduler: "uplink", qos_trust: ["dscp"] } });
    // Traffic class 3 is voice, strict, where EOS keeps its queue first. `no priority` on the highest weighted queue makes every queue below it round robin.
    expect(EosQos.interfaceLines(device, "100g-1")).toEqual([
        "qos trust dscp",
        "shape rate 10000000",
        "tx-queue 0",
        "   bandwidth percent 70",
        "tx-queue 1",
        "   bandwidth percent 10",
        "tx-queue 2",
        "   no priority",
        "   bandwidth percent 20",
        "tx-queue 3",
        "   shape rate 1000000",
    ]);
    expect(EosQos.refused(device)).toEqual([]);
});

test("a strict queue with no max leaves no block, and a scheduler with no rate leaves no port shape rate", () => {
    const loose = withPorts({ "100g-1": { addresses: ["198.51.100.1/31"], scheduler: "uplink", qos_trust: ["dscp"] } }, {
        qos: {
            ...qos,
            schedulers: {
                uplink: {
                    queues: [
                        { class: "voice", priority: "strict" },
                        { class: "best-effort", share: 100 },
                        { class: "video", share: 1 },
                        { class: "scavenger", share: 1 },
                    ],
                },
            },
        },
    } as Partial<Device>);
    expect(EosQos.interfaceLines(loose, "100g-1")).toEqual([
        "qos trust dscp",
        "tx-queue 0",
        "   bandwidth percent 100",
        "tx-queue 1",
        "   bandwidth percent 1",
        "tx-queue 2",
        "   no priority",
        "   bandwidth percent 1",
    ]);
});

test("a rate limit on what leaves is the port's shape rate", () => {
    const device = withPorts({ "100g-1": { addresses: ["198.51.100.1/31"], qos_trust: ["dscp"], rate_limit: { output: "500M" } } });
    expect(EosQos.interfaceLines(device, "100g-1")).toEqual(["qos trust dscp", "shape rate 500000"]);
    expect(EosQos.refused(device)).toEqual([]);
});

const limited = (input: object): Device =>
    device({
        interfaces: {
            ethernet: {
                "100g-1": { addresses: ["198.51.100.1/31"], rate_limit: { input } },
                "100g-2": { trunk_vlans: ["servers"], rate_limit: { input } },
                "100g-3": { addresses: ["203.0.113.1/31"], rate_limit: { input: { cir: "50M", bc: 62_500 } } },
            },
        },
    } as Partial<Device>);

test("a rate limit on what arrives is a policer in the one class of a policy, which interfaces with the same limit share", () => {
    const device = limited({ cir: "200M", bc: 250_000 });
    expect(EosQos.lines(device)).toEqual([
        "policy-map type quality-of-service circuit-input-1",
        "   class class-default",
        "      police rate 200000000 bps burst-size 250000 bytes",
        "policy-map type quality-of-service circuit-input-2",
        "   class class-default",
        "      police rate 50000000 bps burst-size 62500 bytes",
    ]);
    expect(EosQos.interfaceLines(device, "100g-1")).toEqual(["service-policy type qos input circuit-input-1"]);
    expect(EosQos.interfaceLines(device, "100g-2")).toEqual(["service-policy type qos input circuit-input-1"]);
    expect(EosQos.interfaceLines(device, "100g-3")).toEqual(["service-policy type qos input circuit-input-2"]);
    expect(EosQos.refused(device)).toEqual([]);
});

test("two rates are one policer that writes the DSCP of what passes between them", () => {
    const device = limited({ cir: "100M", bc: 125_000, pir: "200M", be: 250_000, exceed: { dscp: "af12" } });
    expect(EosQos.lines(device)[2]).toBe(
        "      police rate 100000000 bps burst-size 125000 bytes action set dscp 12 rate 200000000 bps burst-size 250000 bytes"
    );
    expect(EosQos.refused(device)).toEqual([]);
});

const rules = [
    { if: { protocol: "udp", dst_port: 5060, src: ["192.0.2.0/24", "2001:db8::/32"] }, then: { dscp: "ef", pcp: 5 } },
    { if: { dscp: ["cs1", "le"], dst_port: [80, { min: 1000, max: 2000 }] }, then: { class: "scavenger" } },
    { then: { dscp: "af41" } },
] as const;

const marked = (marking: object, extra: Partial<Device> = {}): Device =>
    withPorts({ "100g-1": { addresses: ["198.51.100.1/31"] }, "100g-2": { trunk_vlans: ["servers"] } }, {
        qos: { ...qos, marking },
        ...extra,
    } as Partial<Device>);

test("a marking rule is an ACL for each family, a class map for each ACL, and a class of the policy", () => {
    const lines = EosQos.lines(marked(rules.slice(0, 1)));
    expect(lines.slice(lines.indexOf("ip access-list circuit-marking-1"))).toEqual([
        "ip access-list circuit-marking-1",
        "   10 permit udp 192.0.2.0/24 any eq 5060",
        "ipv6 access-list circuit-marking-1-v6",
        "   10 permit udp 2001:db8::/32 any eq 5060",
        "class-map type qos match-any circuit-marking-1",
        "   match ip access-group circuit-marking-1",
        "class-map type qos match-any circuit-marking-1-v6",
        "   match ipv6 access-group circuit-marking-1-v6",
        "policy-map type quality-of-service circuit-marking",
        "   class circuit-marking-1-v6",
        "      set dscp 46",
        "      set cos 5",
        "      set traffic-class 3",
        "   class circuit-marking-1",
        "      set dscp 46",
        "      set cos 5",
        "      set traffic-class 3",
        "   class class-default",
    ]);
});

test("a rule that writes a DSCP also gives the class that lists it, and a rule's own class wins", () => {
    const lines = EosQos.lines(marked(rules));
    // `af41` is video, traffic class 2. A rule with class `scavenger` writes no DSCP and takes class 1.
    expect(lines).toContain("      set dscp 34");
    expect(lines.slice(lines.indexOf("policy-map type quality-of-service circuit-marking"))).toContain("      set traffic-class 1");
});

test("the rules are typed last first, as a class typed without a place goes to the top of the policy", () => {
    const lines = EosQos.lines(marked(rules));
    const policy = lines.slice(lines.indexOf("policy-map type quality-of-service circuit-marking"));
    expect(policy.filter((line) => line.startsWith("   class "))).toEqual([
        "   class circuit-marking-3-v6",
        "   class circuit-marking-3",
        "   class circuit-marking-2-v6",
        "   class circuit-marking-2",
        "   class circuit-marking-1-v6",
        "   class circuit-marking-1",
        "   class class-default",
    ]);
});

test("one entry for each protocol, address, port, and DSCP a rule lists, and a rule with no match is every IP packet", () => {
    const lines = EosQos.lines(marked(rules));
    expect(lines.slice(lines.indexOf("ip access-list circuit-marking-2"), lines.indexOf("ipv6 access-list circuit-marking-2-v6"))).toEqual([
        "ip access-list circuit-marking-2",
        "   10 permit tcp any any eq 80 dscp cs1",
        "   20 permit tcp any any eq 80 dscp 1",
        "   30 permit tcp any any range 1000 2000 dscp cs1",
        "   40 permit tcp any any range 1000 2000 dscp 1",
        "   50 permit udp any any eq 80 dscp cs1",
        "   60 permit udp any any eq 80 dscp 1",
        "   70 permit udp any any range 1000 2000 dscp cs1",
        "   80 permit udp any any range 1000 2000 dscp 1",
    ]);
    expect(lines).toContain("   10 permit ip any any");
    expect(lines).toContain("   10 permit ipv6 any any");
});

test("addresses come from a set, one address is a host, a rule of one family writes only that family's ACL, and ICMP is ICMPv6 in IPv6", () => {
    const device = marked(
        [
            { if: { family: "ipv4", src_address_set: "terramix", dst: "198.51.100.7", protocol: "icmp" }, then: { dscp: "cs6" } },
            { if: { family: "ipv6", protocol: "icmp", dst: "2001:db8::/32" }, then: { dscp: "cs6" } },
        ],
        { firewall: { address_sets: { terramix: ["203.0.113.0/25", "2001:db8:1::/48"] } } } as Partial<Device>
    );
    const lines = EosQos.lines(device);
    expect(lines.filter((line) => /^(ip|ipv6) access-list|permit/.test(line))).toEqual([
        "ip access-list circuit-marking-1",
        "   10 permit icmp 203.0.113.0/25 host 198.51.100.7",
        "ipv6 access-list circuit-marking-2-v6",
        "   10 permit icmpv6 any 2001:db8::/32",
    ]);
});

test("a routed port and a routed LAG take the marking policy, and a port that switches takes none", () => {
    const device = marked(rules, {
        interfaces: {
            ethernet: {
                "100g-1": { addresses: ["198.51.100.1/31"] },
                "100g-2": { trunk_vlans: ["servers"] },
                "100g-4": { in_lag: "to-novaram" },
            },
            lag: { "to-novaram": { id: 1, mode: "lacp", addresses: ["203.0.113.1/31"] } },
        },
    } as Partial<Device>);
    expect(EosQos.interfaceLines(device, "100g-1")).toContain("service-policy type qos input circuit-marking");
    expect(EosQos.interfaceLines(device, "to-novaram")).toContain("service-policy type qos input circuit-marking");
    expect(EosQos.interfaceLines(device, "100g-2")).not.toContain("service-policy type qos input circuit-marking");
    expect(EosQos.interfaceLines(device, "100g-4")).toEqual([]);
    expect(EosQos.refused(device)).toEqual([]);
});

test("the classes, schedulers, and the limits and rules that EOS can't hold are each refused with what to write", () => {
    const names = ["best-effort", "network-control", "voice", "video", "signaling", "streaming", "oam", "scavenger", "bulk"];
    const many = Object.fromEntries(names.map((name) => [name, { dscp: [] }]));
    const device = withPorts({}, {
        qos: {
            default_class: "best-effort",
            classes: many,
            schedulers: {
                wide: { queues: names.map((name) => ({ class: name, share: 10 })) },
                two: {
                    queues: [
                        { class: "voice", priority: "strict" },
                        { class: "video", priority: "strict" },
                        { class: "best-effort", share: 100 },
                    ],
                },
                low: {
                    queues: [
                        { class: "best-effort", priority: "strict" },
                        { class: "network-control", share: 100 },
                    ],
                },
                deep: {
                    rate: "1.5k",
                    queues: [
                        {
                            class: "best-effort",
                            share: 100,
                            depth_packets: 100,
                            red: { min_threshold_percent: 10, max_threshold_percent: 90 },
                        },
                    ],
                },
                fast: { rate: "50G", queues: [{ class: "voice", priority: "strict", max: "4k" }] },
            },
        },
    } as Partial<Device>);

    expect(EosQos.refused(device)).toEqual([
        "qos.classes, 9 of them: the switch has 8 traffic classes, one for each class: write 8 or fewer",
        "qos.schedulers.two.queues, 2 strict queues: EOS sends the strict queue of the higher rank first, where Circuit's take turns: write one strict queue",
        "qos.schedulers.low.queues, strict class best-effort is below a weighted queue: EOS makes every queue below a round robin queue round robin too. Write best-effort last in qos.classes",
        "qos.schedulers.deep.queues[0].depth_packets, which EOS can't set: its queue limits are in segments of the buffer, not packets",
        "qos.schedulers.deep.queues[0].red, which EOS can't set: random-detect marks ECN on a transmit queue, and drops nothing early",
        "qos.schedulers.deep.rate 1.5k, EOS shapes to whole kbit/s: write a rate in whole kbit/s",
        "qos.schedulers.fast.queues[0].max 4k, EOS shapes from 8k to 40G: write a rate in that range",
        "qos.schedulers.fast.rate 50G, EOS shapes from 8k to 40G: write a rate in that range",
    ]);
});

test("a port can't trust both marks, and a default that names the default class must exist", () => {
    const both = withPorts({ "100g-1": { addresses: ["198.51.100.1/31"], qos_trust: ["dscp", "pcp"] } });
    expect(EosQos.refused(both)).toEqual([
        "interfaces.ethernet.100g-1.qos_trust dscp and pcp, EOS trusts the DSCP or the CoS of a port, and a port that trusts the DSCP sorts a packet without one by its default DSCP: write one",
    ]);
    expect(EosQos.interfaceLines(both, "100g-1")).toEqual([]);

    // Every PCP is in a class of its own, so no default CoS for an untrusted port is in the default class.
    const full = withPorts({ "100g-1": { addresses: ["198.51.100.1/31"] } }, {
        qos: {
            default_class: "best-effort",
            classes: { "best-effort": {}, all: { pcp: range(0, 7), dscp: range(0, 63).map(() => "cs0") } },
        },
    } as unknown as Partial<Device>);
    expect(EosQos.refused(full)).toEqual([
        "interfaces.ethernet.100g-1, an untrusted port puts every packet in the class of its default CoS, and every PCP is in a class other than best-effort: leave one PCP out of the classes",
    ]);
});

test("a VLAN interface has no trust, scheduler, or shaper of its own", () => {
    const device = withPorts({}, {
        interfaces: {
            ethernet: {},
            vlan_interface: {
                servers: { vlan: "servers", scheduler: "uplink", qos_trust: ["dscp"], rate_limit: { input: "10M", output: "10M" } },
            },
        },
    } as Partial<Device>);
    expect(EosQos.refused(device)).toEqual([
        "interfaces.vlan_interface.servers.scheduler, EOS queues what leaves a port or a LAG: write it on the ports the VLAN leaves through",
        "interfaces.vlan_interface.servers.qos_trust, EOS trusts the CoS or the DSCP on a port or a LAG: write it on the VLAN's ports",
        "interfaces.vlan_interface.servers.rate_limit.input, on a VLAN interface: Arista lists QoS policies on an SVI for the DCS-7500E, 7280E, 7010, 7050X, 7250X, 7300X, and 7020TR, not the 7060X. Write it on the VLAN's ports",
        "interfaces.vlan_interface.servers.rate_limit.output, on a VLAN interface: EOS shapes a port or a LAG. Write it on the ports the VLAN leaves through",
    ]);
    expect(EosQos.interfaceLines(device, "servers")).toEqual([]);
});

test("the management port and a port in a LAG carry no QoS", () => {
    const wired = device({
        qos,
        interfaces: {
            ethernet: {
                "1g-1": { addresses: ["192.0.2.2/24"], qos_trust: ["dscp"], rate_limit: { input: { cir: "10M", bc: 12_500 } } },
                "100g-1": { in_lag: "to-novaram", scheduler: "uplink", qos_trust: ["pcp"] },
            },
            lag: { "to-novaram": { id: 1, mode: "lacp" } },
        },
    } as Partial<Device>);
    expect(EosQos.refused(wired)).toEqual([
        "interfaces.ethernet.1g-1.qos_trust, the management port only routes",
        "interfaces.ethernet.1g-1.rate_limit, the management port only routes",
        "interfaces.ethernet.100g-1.scheduler, the LAG carries it: write it on the LAG",
        "interfaces.ethernet.100g-1.qos_trust, the LAG carries it: write it on the LAG",
    ]);
});

test("CAKE is refused, and the scheduler's rate and an output limit can't both be the port's shape rate", () => {
    const device = withPorts({
        "100g-1": { addresses: ["198.51.100.1/31"], shaping: { algorithm: "cake", mbps: 500 } },
        "100g-2": { addresses: ["203.0.113.1/31"], scheduler: "uplink", rate_limit: { output: "1G" } },
    });
    expect(EosQos.refused(device)).toEqual([
        "interfaces.ethernet.100g-2.rate_limit.output beside the scheduler's rate: both are the port's shape rate. Write one of them",
        "interfaces.ethernet.100g-1.shaping.algorithm cake, EOS has no CAKE: shape the rate with rate_limit.output, which waits in the queues",
    ]);
});

test("a rate limit EOS can't keep is refused: a policer with no burst, a burst on a shaper, a second rate on a shaper, and a rate for each prefix", () => {
    const device = withPorts({
        "100g-1": { addresses: ["198.51.100.1/31"], rate_limit: { input: "200M", output: { cir: "1G", bc: 125_000 } } },
        "100g-2": {
            addresses: ["203.0.113.1/31"],
            rate_limit: { output: { cir: "1G", bc: 1, pir: "2G", be: 1, exceed: { dscp: "af12" } } },
        },
        "100g-3": {
            addresses: ["192.0.2.1/31"],
            rate_limit: { input: "10M", output: "4k", per_prefix: { ipv4: 32, ipv6: 64, input: "5M" } },
        },
    });
    expect(EosQos.refused(device)).toEqual([
        'interfaces.ethernet.100g-1.rate_limit.input 200M, EOS\'s police command takes a burst with the rate: write { cir: "200M", bc: 250000 }, 10 ms at the rate, or a burst of your own',
        'interfaces.ethernet.100g-1.rate_limit.output, a burst: shape rate takes none. Write the rate alone, "1G"',
        "interfaces.ethernet.100g-2.rate_limit.output, two rates: EOS shapes to one rate, with no second rate or burst. Write one rate",
        "interfaces.ethernet.100g-3.rate_limit.per_prefix, EOS has no rate for each prefix: a policer is a class of an ACL, so each customer would need one. Write rate_limit on each customer's own interface",
        'interfaces.ethernet.100g-3.rate_limit.input 10M, EOS\'s police command takes a burst with the rate: write { cir: "10M", bc: 12500 }, 10 ms at the rate, or a burst of your own',
        "interfaces.ethernet.100g-3.rate_limit.output 4k, EOS shapes from 8k to 40G: write a rate in that range",
    ]);
});

test("two rates with a peak below the committed rate are refused", () => {
    const device = limited({ cir: "200M", bc: 1, pir: "100M", be: 1, exceed: { dscp: "af12" } });
    expect(EosQos.refused(device).slice(0, 1)).toEqual([
        "interfaces.ethernet.100g-1.rate_limit.input, pir 100M is below cir 200M: write a pir of at least the cir",
    ]);
});

test("marking that EOS can't keep is refused: beside a VLAN interface, by the port it leaves through, with a protocol not built, and beside an input limit", () => {
    const device = marked(
        [
            { if: { out_interface: "100g-2", out_interface_set: "uplinks" }, then: { dscp: "cs6" } },
            { if: { protocol: "gre" }, then: { dscp: "cs6" } },
            { if: { protocol: "icmp", dst_port: 53 }, then: { dscp: "cs6" } },
        ],
        {
            interfaces: {
                ethernet: { "100g-1": { addresses: ["198.51.100.1/31"], rate_limit: { input: { cir: "10M", bc: 12_500 } } } },
                vlan_interface: { servers: { vlan: "servers" } },
            },
        } as Partial<Device>
    );
    expect(EosQos.refused(device)).toEqual([
        "qos.marking, beside VLAN interfaces: EOS marks with an input policy on a port, which marks what the port switches too, and Arista lists QoS policies on an SVI for the DCS-7500E, 7280E, 7010, 7050X, 7250X, 7300X, and 7020TR, not the 7060X",
        "qos.marking[0].if.out_interface, which an input policy can't see: it runs where the packet arrives, before EOS picks the port it leaves through",
        "qos.marking[0].if.out_interface_set, which an input policy can't see: it runs where the packet arrives, before EOS picks the port it leaves through",
        "qos.marking[1].if.protocol gre, which Circuit doesn't build on EOS yet: write tcp, udp, or icmp",
        "qos.marking[2].if, ports with protocol icmp: only TCP and UDP have ports",
        "interfaces.ethernet.100g-1.rate_limit.input beside qos.marking: a port takes one input policy, and the policer of each class is a bucket of its own, so one rate can't hold across them",
    ]);
});

/** Follows a key pattern through the shape of a device's keys: a name is `*`, and a list's item is `[]`. */
function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

// A pattern with a typo would leave its key refused as not built, and nothing renders it.
test("every key EosQos renders is a key of the language", () => {
    const unknown = EosQos.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
