import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

const options = { secrets: false, rollback: 10 };
const platform = Platforms.get("junos");

const CLASSES = {
    voice: { dscp: ["ef"] },
    video: { dscp: ["af41", "af42", "af43"] },
    "best-effort": { dscp: ["cs0"] },
};

const QUEUES = [
    { class: "voice", priority: "strict", max: "100M" },
    { class: "video", share: 60 },
    { class: "best-effort", share: 40 },
];

function device(more: object = {}, qos: object = {}): Device {
    const written = {
        name: "tor-01",
        site: "lab",
        platform: "junos",
        model: "QFX5100-48S-6Q",
        connection: { host: "192.0.2.10", user: "netops" },
        system: {
            users: {
                root: { role: "admin", password: { secret: "ROOT" } },
                netops: { role: "admin", password: { secret: "NETOPS" } },
            },
        },
        switching: { vlans: { hosts: { id: 10 } } },
        interfaces: {
            ethernet: {
                "10g-1": { trunk_vlans: ["hosts"], scheduler: "uplink", qos_trust: ["dscp", "pcp"] },
                "10g-2": { access_vlan: "hosts", qos_trust: ["dscp", "pcp"] },
                "10g-3": { addresses: ["203.0.113.1/24", "2001:db8:3::1/64"], qos_trust: ["dscp", "pcp"] },
            },
            vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/24", "2001:db8:10::1/64"] } },
        },
        qos: { classes: CLASSES, default_class: "best-effort", schedulers: { uplink: { queues: QUEUES } }, ...qos },
        ...more,
    };
    return written as Device;
}

const qosLines = (text: string) => text.split("\n").filter((line) => /class-of-service|marking/.test(line));

test("Junos writes a forwarding class for each class, classifiers on the input ports, and a scheduler map, as a QFX5100 prints them", () => {
    const sample = device();
    expect(platform.unsupported(sample)).toEqual([]);

    const lines = qosLines(platform.render(sample));
    const classified = lines.filter((line) => line.includes("classifiers dscp circuit forwarding-class"));
    expect(classified).toHaveLength(64);
    expect(lines.filter((line) => line.includes("classifiers ieee-802.1 circuit forwarding-class best-effort"))).toHaveLength(8);
    for (const line of [
        "set class-of-service forwarding-classes class voice queue-num 0",
        "set class-of-service forwarding-classes class video queue-num 1",
        "set class-of-service forwarding-classes class best-effort queue-num 2",
        "set class-of-service classifiers dscp circuit forwarding-class voice loss-priority low code-points 101110",
        "set class-of-service classifiers dscp circuit forwarding-class video loss-priority low code-points 100010",
        "set class-of-service classifiers dscp circuit forwarding-class best-effort loss-priority low code-points 000000",
        "set class-of-service classifiers dscp circuit forwarding-class best-effort loss-priority low code-points 000001",
        "set class-of-service interfaces xe-0/0/0 unit 0 classifiers dscp circuit",
        "set class-of-service interfaces xe-0/0/0 unit 0 classifiers ieee-802.1 circuit",
        "set class-of-service interfaces xe-0/0/1 unit 0 classifiers dscp circuit",
        "set class-of-service interfaces xe-0/0/2 classifiers dscp circuit",
        "set class-of-service interfaces xe-0/0/2 classifiers ieee-802.1 circuit",
        "set class-of-service schedulers uplink-voice priority strict-high",
        "set class-of-service schedulers uplink-voice shaping-rate 100m",
        "set class-of-service schedulers uplink-video transmit-rate percent 60",
        "set class-of-service schedulers uplink-best-effort transmit-rate percent 40",
        "set class-of-service scheduler-maps uplink forwarding-class voice scheduler uplink-voice",
        "set class-of-service scheduler-maps uplink forwarding-class video scheduler uplink-video",
        "set class-of-service scheduler-maps uplink forwarding-class best-effort scheduler uplink-best-effort",
        "set class-of-service interfaces xe-0/0/0 scheduler-map uplink",
    ])
        expect(lines).toContain(line);
});

test("Junos sorts a packet by its PCP, and sorts a packet from a port without tags by PCP 0", () => {
    const sample = device({}, { classes: { voice: { pcp: [5] }, video: { pcp: [4] }, "best-effort": { dscp: ["cs0"], pcp: [0] } } });
    expect(platform.unsupported(sample)).toEqual([]);

    const lines = qosLines(platform.render(sample));
    expect(lines).toContain("set class-of-service classifiers ieee-802.1 circuit forwarding-class voice loss-priority low code-points 101");
    expect(lines).toContain("set class-of-service classifiers ieee-802.1 circuit forwarding-class video loss-priority low code-points 100");
    expect(lines.filter((line) => line.includes("classifiers dscp circuit forwarding-class best-effort"))).toHaveLength(64);
    expect(lines).not.toContain("set class-of-service interfaces xe-0/0/0 unit 0 classifiers dscp circuit");
    expect(lines).toContain("set class-of-service interfaces xe-0/0/1 unit 0 classifiers dscp circuit");
    expect(lines).toContain("set class-of-service interfaces xe-0/0/2 classifiers dscp circuit");
});

test("if a Junos port does not trust the DSCP or the PCP, its classifiers put each code point in the default class", () => {
    const ports = (dscp: readonly string[], pcp: readonly string[]) => ({
        interfaces: {
            ethernet: {
                "10g-1": { trunk_vlans: ["hosts"], qos_trust: dscp },
                "10g-2": { access_vlan: "hosts", qos_trust: pcp },
                "10g-3": { addresses: ["203.0.113.1/24"] },
            },
        },
    });
    const byDscp = qosLines(platform.render(device(ports(["dscp"], ["pcp"]), { schedulers: undefined })));
    expect(byDscp.filter((line) => line.includes("classifiers dscp circuit-untrusted forwarding-class best-effort"))).toHaveLength(64);
    expect(byDscp.filter((line) => line.includes("classifiers ieee-802.1 circuit-untrusted forwarding-class best-effort"))).toHaveLength(8);
    expect(byDscp.filter((line) => line.startsWith("set class-of-service interfaces"))).toEqual([
        "set class-of-service interfaces xe-0/0/0 unit 0 classifiers dscp circuit",
        "set class-of-service interfaces xe-0/0/0 unit 0 classifiers ieee-802.1 circuit",
        "set class-of-service interfaces xe-0/0/1 unit 0 classifiers dscp circuit-untrusted",
        "set class-of-service interfaces xe-0/0/1 unit 0 classifiers ieee-802.1 circuit-untrusted",
        "set class-of-service interfaces xe-0/0/2 classifiers dscp circuit-untrusted",
        "set class-of-service interfaces xe-0/0/2 classifiers ieee-802.1 circuit-untrusted",
    ]);

    const byPcp = qosLines(
        platform.render(
            device(ports(["dscp"], ["pcp"]), { schedulers: undefined, classes: { voice: { pcp: [5] }, "best-effort": { dscp: ["cs0"] } } })
        )
    );
    expect(byPcp.filter((line) => line.startsWith("set class-of-service interfaces"))).toEqual([
        "set class-of-service interfaces xe-0/0/0 unit 0 classifiers dscp circuit-untrusted",
        "set class-of-service interfaces xe-0/0/0 unit 0 classifiers ieee-802.1 circuit-untrusted",
        "set class-of-service interfaces xe-0/0/1 unit 0 classifiers dscp circuit",
        "set class-of-service interfaces xe-0/0/1 unit 0 classifiers ieee-802.1 circuit",
        "set class-of-service interfaces xe-0/0/2 classifiers dscp circuit-untrusted",
        "set class-of-service interfaces xe-0/0/2 classifiers ieee-802.1 circuit-untrusted",
    ]);

    expect(qosLines(platform.render(device())).some((line) => line.includes("circuit-untrusted"))).toBe(false);
});

test("Junos rejects qos_trust on a VLAN interface, and trust on a port is experimental", () => {
    const sample = device({
        interfaces: {
            ethernet: { "10g-1": { trunk_vlans: ["hosts"], qos_trust: ["dscp"] } },
            vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/24"], qos_trust: ["dscp"] } },
        },
    });
    expect(platform.unsupported(sample).filter((field) => field.includes("qos_trust"))).toEqual([
        "interfaces.vlan_interface.hosts.qos_trust on a VLAN interface: A QFX5100 classifies a packet on its input port, and an IRB interface accepts no classifier. Write it on the ports of the VLAN.",
    ]);
    expect(platform.experimental?.(sample)).toContain("interfaces.ethernet.10g-1.qos_trust");
});

test("Junos rejects the classes and the schedulers that a QFX5100 cannot use", () => {
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`class-${index}`, { dscp: [`cs${index % 8}`] }]));
    const sample = device(
        {
            switching: { vlans: { hosts: { id: 10 }, carrier: { id: 20 } } },
            interfaces: {
                ethernet: { "10g-1": { in_lag: "uplink" }, "10g-2": { in_lag: "uplink" }, "10g-4": { qinq_vlan: "carrier" } },
                lag: { uplink: { trunk_vlans: ["hosts"], scheduler: "uplink" } },
                vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/24"], scheduler: "uplink" } },
            },
        },
        {
            classes: { ...CLASSES, voice: { dscp: ["ef"], pcp: [5] } },
            schedulers: {
                uplink: {
                    rate: "1G",
                    queues: [
                        { class: "voice", priority: "strict", max: "100M" },
                        { class: "video", priority: "strict", max: "100M" },
                        {
                            class: "best-effort",
                            share: 100,
                            depth_packets: 100,
                            red: { min_threshold_percent: 20, max_threshold_percent: 50 },
                        },
                    ],
                },
            },
        }
    );
    expect(platform.unsupported(sample).filter((field) => /qos\.|scheduler/.test(field))).toEqual([
        "qos.classes: The classes use DSCP and PCP. On a port with a DSCP classifier, a QFX5100 sorts an IP packet only by its DSCP, and does not use the PCP. Use only one of them.",
        "qos.classes together with a QinQ VLAN: The frames of a QinQ VLAN come in on units that the switch does not classify. It classifies only unit 0. Remove one of them.",
        "qos.schedulers.uplink.rate: On a QFX5100, Junos ignores the shaping-rate of a port. Remove rate, and the queues share the speed of the port.",
        "qos.schedulers.uplink.queues: The scheduler has more than one strict queue. Juniper does not tell if they are equal on a QFX5100. On a QFX5200, the higher queue goes first. Write one strict queue.",
        "qos.schedulers.uplink.queues[2].depth_packets: A QFX5100 cannot set this. It gives a queue a part of the port buffer in percent, not a number of packets. Remove it.",
        "qos.schedulers.uplink.queues[2].red: A QFX5100 cannot set this. Its RED uses percent of the queue buffer, not a number of packets. Remove it.",
        "interfaces.lag.uplink.scheduler: The scheduler has a strict queue with max. On a LAG, Junos shapes each member to the rate. Remove max, or use a different scheduler.",
        "interfaces.vlan_interface.hosts.scheduler on a VLAN interface: A QFX5100 has queues on a port or LAG. Write it on the ports of the VLAN.",
    ]);

    const crowded = device({}, { classes: many, default_class: "class-0", schedulers: undefined });
    expect(platform.unsupported(crowded)).toContain(
        "qos.classes: The config has 9 classes. A QFX5100 has 8 unicast queues, one for each class. Write a maximum of 8."
    );
});

test("Junos shows a warning that a QFX5100 sends flooded and multicast frames from a queue that no class has", () => {
    expect(platform.checks!(device())).toEqual([
        {
            level: "warning",
            device: "tor-01",
            message:
                "qos.schedulers: A QFX5100 sends broadcast, multicast, and flooded frames from a different queue, mcast. No class of a scheduler has this queue.",
        },
    ]);
    const unscheduled = device({ interfaces: { ethernet: { "10g-2": { access_vlan: "hosts" } } } }, { schedulers: undefined });
    expect(platform.checks!(unscheduled)).toEqual([]);
});

test("Circuit deletes only the changed code point or class of a Junos classifier, and deletes the classifier of a port by its type", () => {
    const before = platform.render(device());
    const sent = (classes: object) =>
        platform.plan(platform.render(device({}, { classes })), before, options).steps.flatMap((step) => step.send);

    expect(sent({ ...CLASSES, video: { dscp: ["af41"] } })).toEqual([
        "delete class-of-service classifiers dscp circuit forwarding-class video loss-priority low code-points 100100",
        "delete class-of-service classifiers dscp circuit forwarding-class video loss-priority low code-points 100110",
        "set class-of-service classifiers dscp circuit forwarding-class best-effort loss-priority low code-points 100100",
        "set class-of-service classifiers dscp circuit forwarding-class best-effort loss-priority low code-points 100110",
    ]);

    const byPcp = sent({ voice: { pcp: [5] }, video: { pcp: [4] }, "best-effort": { dscp: ["cs0"] } });
    expect(byPcp).toContain("delete class-of-service classifiers dscp circuit forwarding-class voice");
    expect(byPcp).toContain("delete class-of-service interfaces xe-0/0/0 unit 0 classifiers dscp circuit");
    expect(byPcp).toContain("set class-of-service classifiers ieee-802.1 circuit forwarding-class voice loss-priority low code-points 101");

    const removed = platform.render(device({}, { classes: undefined, default_class: undefined, schedulers: undefined }));
    expect(platform.plan(removed, before, options).steps.flatMap((step) => step.send)).toEqual(["delete class-of-service"]);
});

test("Junos marks packets with a filter for each family on each routed interface, and gives a new DSCP its class", () => {
    const sample = device(
        {},
        {
            schedulers: undefined,
            marking: [
                { description: "calls", if: { protocol: "udp", dst_port: 5060 }, then: { dscp: "ef" } },
                { if: { src: ["198.51.100.128/25", "2001:db8:10::/64"], dscp: ["cs1", "af11"] }, then: { class: "video" } },
                { if: { family: "ipv6", dst_port: [443, { min: 10000, max: 20000 }] }, then: { dscp: "af41", class: "voice" } },
            ],
        }
    );
    expect(platform.unsupported(sample)).toEqual([]);

    const lines = qosLines(platform.render(sample)).filter((line) => line.includes("marking"));
    expect(lines).toEqual([
        'set firewall family inet filter circuit-marking term "1 calls" from protocol udp',
        'set firewall family inet filter circuit-marking term "1 calls" from destination-port 5060',
        'set firewall family inet filter circuit-marking term "1 calls" then dscp 46',
        'set firewall family inet filter circuit-marking term "1 calls" then forwarding-class voice',
        'set firewall family inet filter circuit-marking term "1 calls" then loss-priority low',
        'set firewall family inet filter circuit-marking term "1 calls" then accept',
        "set firewall family inet filter circuit-marking term 2 from source-address 198.51.100.128/25",
        "set firewall family inet filter circuit-marking term 2 from dscp 8",
        "set firewall family inet filter circuit-marking term 2 from dscp 10",
        "set firewall family inet filter circuit-marking term 2 then forwarding-class video",
        "set firewall family inet filter circuit-marking term 2 then loss-priority low",
        "set firewall family inet filter circuit-marking term 2 then accept",
        "set firewall family inet filter circuit-marking term circuit-default then accept",
        "set interfaces xe-0/0/2 unit 0 family inet filter input circuit-marking",
        "set interfaces irb unit 10 family inet filter input circuit-marking",
        'set firewall family inet6 filter circuit-marking-v6 term "1 calls" from next-header udp',
        'set firewall family inet6 filter circuit-marking-v6 term "1 calls" from destination-port 5060',
        'set firewall family inet6 filter circuit-marking-v6 term "1 calls" then traffic-class 46',
        'set firewall family inet6 filter circuit-marking-v6 term "1 calls" then forwarding-class voice',
        'set firewall family inet6 filter circuit-marking-v6 term "1 calls" then loss-priority low',
        'set firewall family inet6 filter circuit-marking-v6 term "1 calls" then accept',
        "set firewall family inet6 filter circuit-marking-v6 term 2 from source-address 2001:db8:10::/64",
        "set firewall family inet6 filter circuit-marking-v6 term 2 from traffic-class 8",
        "set firewall family inet6 filter circuit-marking-v6 term 2 from traffic-class 10",
        "set firewall family inet6 filter circuit-marking-v6 term 2 then forwarding-class video",
        "set firewall family inet6 filter circuit-marking-v6 term 2 then loss-priority low",
        "set firewall family inet6 filter circuit-marking-v6 term 2 then accept",
        "set firewall family inet6 filter circuit-marking-v6 term 3 from next-header tcp",
        "set firewall family inet6 filter circuit-marking-v6 term 3 from next-header udp",
        "set firewall family inet6 filter circuit-marking-v6 term 3 from destination-port 443",
        "set firewall family inet6 filter circuit-marking-v6 term 3 from destination-port 10000-20000",
        "set firewall family inet6 filter circuit-marking-v6 term 3 then traffic-class 34",
        "set firewall family inet6 filter circuit-marking-v6 term 3 then forwarding-class voice",
        "set firewall family inet6 filter circuit-marking-v6 term 3 then loss-priority low",
        "set firewall family inet6 filter circuit-marking-v6 term 3 then accept",
        "set firewall family inet6 filter circuit-marking-v6 term circuit-default then accept",
        "set interfaces xe-0/0/2 unit 0 family inet6 filter input circuit-marking-v6",
        "set interfaces irb unit 10 family inet6 filter input circuit-marking-v6",
    ]);
});

test("Junos marks packets without classes, and keeps the class that the PCP gives", () => {
    const plain = device({}, { classes: undefined, default_class: undefined, schedulers: undefined, marking: [{ then: { dscp: "cs1" } }] });
    expect(platform.unsupported(plain)).toEqual([]);
    expect(qosLines(platform.render(plain)).filter((line) => line.includes("term 1"))).toEqual([
        "set firewall family inet filter circuit-marking term 1 then dscp 8",
        "set firewall family inet filter circuit-marking term 1 then accept",
        "set firewall family inet6 filter circuit-marking-v6 term 1 then traffic-class 8",
        "set firewall family inet6 filter circuit-marking-v6 term 1 then accept",
    ]);

    const byPcp = device(
        {},
        { classes: { voice: { pcp: [5] }, "best-effort": { pcp: [0] } }, schedulers: undefined, marking: [{ then: { dscp: "ef" } }] }
    );
    expect(qosLines(platform.render(byPcp)).filter((line) => line.includes("forwarding-class voice") && line.includes("term 1"))).toEqual(
        []
    );
});

test("Junos rejects the rules that the marking filter of a QFX5100 cannot use", () => {
    const sample = device(
        {
            switching: { vlans: { hosts: { id: 10 } }, acls: { edge: [{ then: "accept" }] } },
            interfaces: {
                ethernet: { "10g-3": { addresses: ["203.0.113.1/24"], ingress_acl: "edge" } },
                vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/24"] } },
            },
        },
        {
            schedulers: undefined,
            marking: [
                { then: { pcp: 5 } },
                { if: { in_interface: "hosts" }, then: { dscp: "ef" } },
                { if: { out_interface: "hosts" }, then: { dscp: "ef" } },
                { if: { protocol: "icmp", dst_port: 7 }, then: { dscp: "ef" } },
            ],
        }
    );
    expect(platform.unsupported(sample).filter((field) => /marking/.test(field))).toEqual([
        "qos.marking[0].then.pcp: A QFX5100 sets the PCP only with a rewrite rule on the output port. That rule changes all packets of a class, also the packets that it switches. Remove it.",
        "qos.marking[1].if.in_interface: Circuit does not build this on Junos at this time. Remove it.",
        "qos.marking[2].if.out_interface: The filter examines a packet before the switch routes it, thus it cannot match the output interface. Remove it.",
        "qos.marking[3].if: Only TCP and UDP have ports, and the protocol is icmp. Remove the ports, or write tcp or udp.",
        "interfaces.ethernet.10g-3.ingress_acl: The device also has qos.marking, and a port that routes accepts one filter of each family. Write only one of them.",
    ]);
});

test("Junos rejects a rate for each prefix, because a QFX5100 ignores it", () => {
    const sample = device({
        interfaces: { ethernet: { "10g-2": { access_vlan: "hosts", rate_limit: { per_prefix: { ipv4: 32, ipv6: 64, output: "20M" } } } } },
    });
    expect(platform.unsupported(sample)).toContain(
        "interfaces.ethernet.10g-2.rate_limit.per_prefix: On a QFX5100, Junos ignores prefix-action, which is its policer for each prefix. Remove it."
    );
});

test("each QoS key of Junos is experimental, because Circuit tested the keys only with commit check", () => {
    const sample = device({}, { marking: [{ then: { dscp: "ef" } }] });
    expect(platform.experimental!(sample)).toEqual(
        expect.arrayContaining(["qos.classes", "qos.default_class", "qos.schedulers", "interfaces.ethernet.10g-1.scheduler", "qos.marking"])
    );
});
