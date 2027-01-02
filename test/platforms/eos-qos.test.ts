import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosQos } from "../../src/platforms/eos/qos";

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

const range = (first: number, last: number): number[] => Array.from({ length: last - first + 1 }, (_, at) => first + at);

test("a device without QoS has no line, no interface line, and no error", () => {
    const plain = withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"] } }, { qos: undefined });
    expect(EosQos.lines(plain)).toEqual([]);
    expect(EosQos.interfaceLines(plain, "qsfp-1")).toEqual([]);
    expect(EosQos.refused(plain)).toEqual([]);
});

test("each class has a traffic class, the default class is first, and only different code points print", () => {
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

test("a code point without a class goes to the default class, thus classes with only DSCPs send each PCP there", () => {
    const only = device({ qos: { default_class: "best-effort", classes: { "best-effort": { dscp: ["cs0"] } } } } as Partial<Device>);
    expect(EosQos.lines(only).filter((line) => line.startsWith("qos map cos"))).toEqual(["qos map cos 0 2 3 4 5 6 7 to traffic-class 0"]);
});

test("a port trusts the CoS, the DSCP, or none, and its default CoS or DSCP is in the default class", () => {
    const device = withPorts(
        {
            "qsfp-1": { addresses: ["198.51.100.1/31"], qos_trust: ["dscp"] },
            "qsfp-2": { addresses: ["203.0.113.1/31"], qos_trust: ["pcp"] },
            "qsfp-3": { addresses: ["192.0.2.1/31"] },
        },
        {
            qos: {
                default_class: "best-effort",
                classes: { "best-effort": { dscp: ["cs1"], pcp: [1] }, voice: { dscp: ["cs0", "ef"], pcp: [0, 5] } },
            },
        } as Partial<Device>
    );

    expect(EosQos.interfaceLines(device, "qsfp-1")).toEqual(["qos trust dscp", "qos dscp 1"]);
    expect(EosQos.interfaceLines(device, "qsfp-2")).toEqual(["qos trust cos"]);
    expect(EosQos.interfaceLines(device, "qsfp-3")).toEqual(["no qos trust", "qos cos 1"]);
    expect(EosQos.refused(device)).toEqual([]);
});

test("if the port default of 0 is in the default class, the port has no line for it", () => {
    const lines = EosQos.interfaceLines(withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"] } }), "qsfp-1");
    expect(lines).toEqual(["no qos trust"]);
});

test("EOS writes a new CoS when the port does not trust the CoS, thus the render sets this to off", () => {
    const trusting = (trust: object) => withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"], ...trust } });
    expect(EosQos.lines(trusting({ qos_trust: ["dscp"] }))).toContain("no qos rewrite cos");
    expect(EosQos.lines(trusting({}))).toContain("no qos rewrite cos");
    expect(EosQos.lines(trusting({ qos_trust: ["pcp"] }))).not.toContain("no qos rewrite cos");
});

test("a LAG has its trust, and a port in the LAG has none", () => {
    const lag = withPorts({ "qsfp-1": { in_lag: "to-novaram" } }, {
        interfaces: {
            ethernet: { "qsfp-1": { in_lag: "to-novaram" } },
            lag: { "to-novaram": { id: 1, mode: "lacp", qos_trust: ["pcp"] } },
        },
    } as Partial<Device>);
    expect(EosQos.interfaceLines(lag, "to-novaram")).toEqual(["qos trust cos"]);
    expect(EosQos.interfaceLines(lag, "qsfp-1")).toEqual([]);
});

test("a scheduler has a queue for each class, with the strict queue at the top and weights for the other queues", () => {
    const device = withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"], scheduler: "uplink", qos_trust: ["dscp"] } });
    expect(EosQos.interfaceLines(device, "qsfp-1")).toEqual([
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

test("a strict queue without max has no block, and a scheduler without a rate has no port shape rate", () => {
    const loose = withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"], scheduler: "uplink", qos_trust: ["dscp"] } }, {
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
    expect(EosQos.interfaceLines(loose, "qsfp-1")).toEqual([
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

test("an output rate limit is the shape rate of the port", () => {
    const device = withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"], qos_trust: ["dscp"], rate_limit: { output: "500M" } } });
    expect(EosQos.interfaceLines(device, "qsfp-1")).toEqual(["qos trust dscp", "shape rate 500000"]);
    expect(EosQos.refused(device)).toEqual([]);
});

const limited = (input: object): Device =>
    device({
        interfaces: {
            ethernet: {
                "qsfp-1": { addresses: ["198.51.100.1/31"], rate_limit: { input } },
                "qsfp-2": { trunk_vlans: ["servers"], rate_limit: { input } },
                "qsfp-3": { addresses: ["203.0.113.1/31"], rate_limit: { input: { cir: "50M", bc: 62_500 } } },
            },
        },
    } as Partial<Device>);

test("an input rate limit is a policer in the one class of a policy, and interfaces with the same limit share it", () => {
    const device = limited({ cir: "200M", bc: 250_000 });
    expect(EosQos.lines(device)).toEqual([
        "policy-map type quality-of-service circuit-input-1",
        "   class class-default",
        "      police rate 200000000 bps burst-size 250000 bytes",
        "policy-map type quality-of-service circuit-input-2",
        "   class class-default",
        "      police rate 50000000 bps burst-size 62500 bytes",
    ]);
    expect(EosQos.interfaceLines(device, "qsfp-1")).toEqual(["service-policy type qos input circuit-input-1"]);
    expect(EosQos.interfaceLines(device, "qsfp-2")).toEqual(["service-policy type qos input circuit-input-1"]);
    expect(EosQos.interfaceLines(device, "qsfp-3")).toEqual(["service-policy type qos input circuit-input-2"]);
    expect(EosQos.refused(device)).toEqual([]);
});

test("two rates are one policer, which writes the DSCP of the packets between the two rates", () => {
    const device = limited({ cir: "100M", bc: 125_000, pir: "200M", be: 250_000, exceed: { dscp: "af12" } });
    expect(EosQos.lines(device)[2]).toBe(
        "      police rate 100000000 bps burst-size 125000 bytes action set dscp 12 rate 200000000 bps burst-size 250000 bytes"
    );
    expect(EosQos.refused(device)).toEqual([]);
});

test("Circuit rejects the classes, schedulers, limits, and rules that EOS cannot accept, each with the correction", () => {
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
        "qos.classes: The config has 9 classes. The switch has 8 traffic classes, one for each class. Write a maximum of 8.",
        "qos.schedulers.two.queues: The scheduler has 2 strict queues. EOS sends the strict queue of the higher rank first, but the strict queues of Circuit are equal. Write one strict queue.",
        "qos.schedulers.low.queues: The strict class best-effort is below a weighted queue. EOS makes each queue below a round robin queue round robin too. Write best-effort last in qos.classes.",
        "qos.schedulers.deep.queues[0].depth_packets: EOS cannot set this. Its queue limits are in segments of the buffer, not in packets. Remove it.",
        "qos.schedulers.deep.queues[0].red: EOS cannot set this. Its random-detect marks ECN on a transmit queue, and does not drop packets before the queue is full. Remove it.",
        "qos.schedulers.deep.rate 1.5k: EOS shapes in steps of 1 kbit/s. Write a rate in those steps.",
        "qos.schedulers.fast.queues[0].max 4k: EOS shapes from 8k to 40G. Write a rate in that range.",
        "qos.schedulers.fast.rate 50G: EOS shapes from 8k to 40G. Write a rate in that range.",
    ]);
});

test("a port cannot trust the two marks, and there must be a default mark in the default class", () => {
    const both = withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"], qos_trust: ["dscp", "pcp"] } });
    expect(EosQos.refused(both)).toEqual([
        "interfaces.ethernet.qsfp-1.qos_trust dscp and pcp: EOS trusts the DSCP or the CoS of a port. If a port trusts the DSCP, a packet without one gets the default DSCP of the port. Write one of them.",
    ]);
    expect(EosQos.interfaceLines(both, "qsfp-1")).toEqual([]);

    const full = withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"] } }, {
        qos: {
            default_class: "best-effort",
            classes: { "best-effort": {}, all: { pcp: range(0, 7), dscp: range(0, 63).map(() => "cs0") } },
        },
    } as unknown as Partial<Device>);
    expect(EosQos.refused(full)).toEqual([
        "interfaces.ethernet.qsfp-1: If a port has no trust, each packet gets the class of the default CoS. But each PCP is in a class other than best-effort. Remove one PCP from the classes.",
    ]);
});

test("a VLAN interface has no trust, scheduler, or shaper", () => {
    const device = withPorts({}, {
        interfaces: {
            ethernet: {},
            vlan_interface: {
                servers: { vlan: "servers", scheduler: "uplink", qos_trust: ["dscp"], rate_limit: { input: "10M", output: "10M" } },
            },
        },
    } as Partial<Device>);
    expect(EosQos.refused(device)).toEqual([
        "interfaces.vlan_interface.servers.scheduler: EOS has queues on a port or a LAG. Write it on the ports of the VLAN.",
        "interfaces.vlan_interface.servers.qos_trust: EOS trusts the CoS or the DSCP on a port or a LAG. Write it on the ports of the VLAN.",
        "interfaces.vlan_interface.servers.rate_limit.input on a VLAN interface: Arista gives QoS policies on an SVI to the DCS-7500E, 7280E, 7010, 7050X, 7250X, 7300X, and 7020TR. The 7060X does not have them. Write it on the ports of the VLAN.",
        "interfaces.vlan_interface.servers.rate_limit.output on a VLAN interface: EOS shapes a port or a LAG. Write it on the ports of the VLAN.",
    ]);
    expect(EosQos.interfaceLines(device, "servers")).toEqual([]);
});

test("the management port and a port in a LAG have no QoS", () => {
    const wired = device({
        qos,
        interfaces: {
            ethernet: {
                "mgmt-1": { addresses: ["192.0.2.2/24"], qos_trust: ["dscp"], rate_limit: { input: { cir: "10M", bc: 12_500 } } },
                "qsfp-1": { in_lag: "to-novaram", scheduler: "uplink", qos_trust: ["pcp"] },
            },
            lag: { "to-novaram": { id: 1, mode: "lacp" } },
        },
    } as Partial<Device>);
    expect(EosQos.refused(wired)).toEqual([
        "interfaces.ethernet.mgmt-1.qos_trust: The management port only routes packets. Remove it.",
        "interfaces.ethernet.mgmt-1.rate_limit: The management port only routes packets. Remove it.",
        "interfaces.ethernet.qsfp-1.scheduler: The LAG has this setting. Write it on the LAG.",
        "interfaces.ethernet.qsfp-1.qos_trust: The LAG has this setting. Write it on the LAG.",
    ]);
});

test("Circuit rejects CAKE, and an output limit together with the rate of the scheduler", () => {
    const device = withPorts({
        "qsfp-1": { addresses: ["198.51.100.1/31"], shaping: { algorithm: "cake", mbps: 500 } },
        "qsfp-2": { addresses: ["203.0.113.1/31"], scheduler: "uplink", rate_limit: { output: "1G" } },
    });
    expect(EosQos.refused(device)).toEqual([
        "interfaces.ethernet.qsfp-2.rate_limit.output with the rate of the scheduler: EOS has one shape rate for a port. Write one of the two.",
        "interfaces.ethernet.qsfp-1.shaping.algorithm cake: EOS has no CAKE. Shape the rate with rate_limit.output, which uses the queues.",
    ]);
});

test("Circuit rejects a policer without a burst, a shaper with a burst or a second rate, and a rate for each prefix", () => {
    const device = withPorts({
        "qsfp-1": { addresses: ["198.51.100.1/31"], rate_limit: { input: "200M", output: { cir: "1G", bc: 125_000 } } },
        "qsfp-2": {
            addresses: ["203.0.113.1/31"],
            rate_limit: { output: { cir: "1G", bc: 1, pir: "2G", be: 1, exceed: { dscp: "af12" } } },
        },
        "qsfp-3": {
            addresses: ["192.0.2.1/31"],
            rate_limit: { input: "10M", output: "4k", per_prefix: { ipv4: 32, ipv6: 64, input: "5M" } },
        },
    });
    expect(EosQos.refused(device)).toEqual([
        `interfaces.ethernet.qsfp-1.rate_limit.input 200M: The police command of EOS needs a burst with the rate. Write { cir: "200M", bc: 250000 }, which is 10 ms at the rate, or use a different burst.`,
        `interfaces.ethernet.qsfp-1.rate_limit.output: The limit has a burst, and shape rate accepts none. Write only the rate, "1G".`,
        "interfaces.ethernet.qsfp-2.rate_limit.output: The limit has two rates. EOS shapes to one rate, without a second rate or a burst. Write one rate.",
        "interfaces.ethernet.qsfp-3.rate_limit.per_prefix: EOS has no rate for each prefix. A policer is a class of an ACL, thus each customer needs one. Write rate_limit on the interface of each customer.",
        `interfaces.ethernet.qsfp-3.rate_limit.input 10M: The police command of EOS needs a burst with the rate. Write { cir: "10M", bc: 12500 }, which is 10 ms at the rate, or use a different burst.`,
        "interfaces.ethernet.qsfp-3.rate_limit.output 4k: EOS shapes from 8k to 40G. Write a rate in that range.",
    ]);
});

test("Circuit rejects a policer with a part of 1 bit/s, and renders no line for it", () => {
    const where = "interfaces.ethernet.qsfp-1.rate_limit.input";
    const committed = limited({ cir: "1.0005k", bc: 1500 });
    const peak = limited({ cir: "1k", bc: 1500, pir: "2.0005k", be: 1500, exceed: { dscp: "af12" } });

    expect(EosQos.refused(committed)[0]).toBe(`${where} 1.0005k: EOS polices in steps of 1 bit/s. Write a rate in those steps.`);
    expect(EosQos.refused(peak)[0]).toBe(`${where} 2.0005k: EOS polices in steps of 1 bit/s. Write a rate in those steps.`);
    for (const device of [committed, peak])
        expect(EosQos.lines(device).filter((line) => line.includes("police"))).toEqual([
            "      police rate 50000000 bps burst-size 62500 bytes",
        ]);
});

test("Circuit rejects two rates when the peak rate is below the committed rate", () => {
    const device = limited({ cir: "200M", bc: 1, pir: "100M", be: 1, exceed: { dscp: "af12" } });
    expect(EosQos.refused(device).slice(0, 1)).toEqual([
        "interfaces.ethernet.qsfp-1.rate_limit.input: The pir 100M is below the cir 200M. Write a pir that is equal to the cir or more.",
    ]);
});

test("Circuit rejects marking and renders no line for it, because the TCAM of the switch has no space", () => {
    const device = withPorts({ "qsfp-1": { addresses: ["198.51.100.1/31"] } }, {
        qos: { ...qos, marking: [{ if: { protocol: "udp", dst_port: 5060 }, then: { dscp: "ef" } }] },
    } as Partial<Device>);

    expect(EosQos.refused(device)).toEqual([
        "qos.marking: The TCAM of the switch has no space for an input policy that matches packets. Circuit does not change the TCAM profile on EOS. Remove it.",
    ]);
    expect(EosQos.lines(device).some((line) => line.includes("circuit-marking"))).toBe(false);
});

function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

test("each key that EosQos renders is a key of the language", () => {
    const unknown = EosQos.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
