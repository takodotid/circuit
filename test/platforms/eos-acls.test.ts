import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { EosAcls } from "../../src/platforms/eos/acls";

const edge = {
    name: "edge-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    switching: { vlans: { servers: { id: 10 } } },
    interfaces: {
        ethernet: {
            "qsfp-1": { access_vlan: "servers" },
            "qsfp-2": { addresses: ["198.51.100.1/31"], mtu: 1400 },
            "qsfp-3": { trunk_vlans: ["servers"] },
        },
        vlan_interface: { servers: { vlan: "servers", addresses: ["192.0.2.1/24"] } },
    },
} as Device;

const withKeys = (keys: Partial<Device>): Device => ({ ...edge, ...keys }) as Device;

const withPort = (name: string, port: object): Device =>
    withKeys({ interfaces: { ...edge.interfaces, ethernet: { ...edge.interfaces!.ethernet, [name]: port } } } as Partial<Device>);

const acls = {
    "terramix-edge": [
        {
            description: "Novaram management",
            if: { protocol: "tcp", src: ["192.0.2.0/24", "198.51.100.7"], dst_port: [22, { min: 8000, max: 8010 }] },
            then: "accept",
        },
        { if: { protocol: "icmp", family: "ipv6" }, then: "accept" },
        { if: { src: "203.0.113.0/24" }, then: "drop" },
    ],
} as const;

const filtered = withPort("qsfp-1", {
    access_vlan: "servers",
    ingress_acl: "terramix-edge",
    ethertypes: ["ipv4", "arp", "ipv6"],
});

const switched = { ...filtered, switching: { ...edge.switching, acls } } as Device;

test("a list has one EOS list for each family with a rule, numbered in steps of 10, with a `remark` for a description", () => {
    expect(EosAcls.lines(switched)).toEqual([
        "no service configuration access-list symbols",
        "mac access-list circuit-ethertypes-arp-ipv4-ipv6",
        "   10 permit any any arp",
        "   20 permit any any ip",
        "   30 permit any any ipv6",
        "ip access-list terramix-edge",
        "   10 remark Novaram management",
        "   20 permit tcp 192.0.2.0/24 any eq 22",
        "   30 permit tcp 192.0.2.0/24 any range 8000 8010",
        "   40 permit tcp host 198.51.100.7 any eq 22",
        "   50 permit tcp host 198.51.100.7 any range 8000 8010",
        "   60 deny ip 203.0.113.0/24 any",
        "   70 permit ip any any",
        "ipv6 access-list terramix-edge",
        "   10 permit icmpv6 any any",
        "   20 permit ipv6 any any",
    ]);
});

test("a port gets its MAC list and a list for each family in its rules, if it switches or routes", () => {
    expect(EosAcls.interfaceLines(switched, "qsfp-1")).toEqual([
        "mac access-group circuit-ethertypes-arp-ipv4-ipv6 in",
        "ip access-group terramix-edge in",
        "ipv6 access-group terramix-edge in",
    ]);

    const routed = withKeys({
        ...switched,
        interfaces: {
            ...switched.interfaces,
            ethernet: { ...switched.interfaces!.ethernet, "qsfp-2": { addresses: ["198.51.100.1/31"], ingress_acl: "terramix-edge" } },
        },
    } as Partial<Device>);
    expect(EosAcls.interfaceLines(routed, "qsfp-2")).toEqual(["ip access-group terramix-edge in", "ipv6 access-group terramix-edge in"]);
});

test("a list for one family puts no list on the packets of the other family", () => {
    const ipv4Only = withKeys({
        switching: { vlans: edge.switching!.vlans, acls: { "novaram-edge": [{ if: { dst: "198.51.100.0/24" }, then: "drop" }] } },
    } as Partial<Device>);

    expect(EosAcls.lines(ipv4Only)).toEqual([
        "ip access-list novaram-edge",
        "   10 deny ip any 198.51.100.0/24",
        "   20 permit ip any any",
    ]);
});

test("a rule for all packets is the last of the list, with no `permit` after it", () => {
    const closed = withKeys({
        switching: {
            vlans: edge.switching!.vlans,
            acls: { "aluxis-edge": [{ if: { protocol: "udp", dst_port: 53 }, then: "accept" }, { then: "drop" }] },
        },
    } as Partial<Device>);

    expect(EosAcls.lines(closed).filter((line) => line.startsWith("ip") || line.includes("deny"))).toEqual([
        "ip access-list aluxis-edge",
        "   20 deny ip any any",
        "ipv6 access-list aluxis-edge",
        "   20 deny ipv6 any any",
    ]);
});

test("a rule with ports and no protocol becomes a TCP rule and a UDP rule, and each protocol has its name or its number", () => {
    const device = withKeys({
        switching: {
            vlans: edge.switching!.vlans,
            acls: {
                "novaram-edge": [
                    { if: { src_port: { min: 1024, max: 65535 }, dst_port: { min: 0, max: 65535 } }, then: "accept" },
                    { if: { protocol: "esp" }, then: "accept" },
                    { if: { protocol: "gre", family: "ipv4" }, then: "accept" },
                    { if: { protocol: 41 }, then: "drop" },
                ],
            },
        },
    } as Partial<Device>);

    expect(EosAcls.lines(device).filter((line) => line.startsWith("ip ") || line.includes("permit") || line.includes("deny"))).toEqual([
        "ip access-list novaram-edge",
        "   10 permit tcp any range 1024 65535 any",
        "   20 permit udp any range 1024 65535 any",
        "   30 permit esp any any",
        "   40 permit gre any any",
        "   50 deny 41 any any",
        "   60 permit ip any any",
        "   10 permit tcp any range 1024 65535 any",
        "   20 permit udp any range 1024 65535 any",
        "   30 permit 50 any any",
        "   40 deny 41 any any",
        "   50 permit ipv6 any any",
    ]);
});

const control = withKeys({
    routing: { vrfs: { mgmt: {} } },
    firewall: {
        address_sets: { "terramix-noc": ["192.0.2.0/24", "2001:db8:100::/48"] },
        filter: {
            input: {
                default_action: "drop",
                rules: [
                    { description: "BGP from Novaram", if: { protocol: "tcp", src: "198.51.100.1", dst_port: 179 }, then: "accept" },
                    {
                        if: { src_address_set: "terramix-noc", protocol: "tcp", dst_port: 22, tcp_flags: { set: ["ack", "syn"] } },
                        then: "accept",
                    },
                ],
            },
        },
    },
} as Partial<Device>);

test("the input chain is the control plane list for each family, in each VRF, with the members of each set", () => {
    expect(EosAcls.lines(control)).toEqual([
        "no service configuration access-list symbols",
        "ip access-list circuit-input",
        "   10 remark BGP from Novaram",
        "   20 permit tcp host 198.51.100.1 any eq 179",
        "   30 permit tcp 192.0.2.0/24 any eq 22 syn ack",
        "ipv6 access-list circuit-input",
        "   10 permit tcp 2001:db8:100::/48 any eq 22 syn ack",
        "system control-plane",
        "   ip access-group circuit-input in",
        "   ipv6 access-group circuit-input in",
        "   ip access-group circuit-input vrf mgmt in",
        "   ipv6 access-group circuit-input vrf mgmt in",
    ]);
});

test("a chain that accepts all other packets has a `permit` at the end of each list, also when it has no rules", () => {
    const open = withKeys({ firewall: { filter: { input: {} } } } as Partial<Device>);

    expect(EosAcls.lines(open)).toEqual([
        "ip access-list circuit-input",
        "   10 permit ip any any",
        "ipv6 access-list circuit-input",
        "   10 permit ipv6 any any",
        "system control-plane",
        "   ip access-group circuit-input in",
        "   ipv6 access-group circuit-input in",
    ]);
});

test("the ARP limit is the shape rate of the ARP class in the control plane", () => {
    const limited = withKeys({ system: { cpu_protection: { arp: { pps: 500 } } } } as Partial<Device>);

    expect(EosAcls.lines(limited)).toEqual(["policy-map type copp copp-system-policy", "   class copp-system-arp", "      shape pps 500"]);
});

test("the maximum TCP MSS is on the interface that transmits the SYN, and `path_mtu` is its MTU minus the headers", () => {
    const clamped = withKeys({
        firewall: {
            tcp_mss: [
                { if: { out_interface: "qsfp-2" }, mss: "path_mtu" },
                { if: { out_interface: "servers", family: "ipv4" }, mss: 1360 },
            ],
        },
    } as Partial<Device>);

    expect(EosAcls.interfaceLines(clamped, "qsfp-2")).toEqual(["tcp mss ceiling ipv4 1360 ipv6 1340 egress"]);
    expect(EosAcls.interfaceLines(clamped, "servers")).toEqual(["tcp mss ceiling ipv4 1360 egress"]);
    expect(EosAcls.interfaceLines(clamped, "qsfp-1")).toEqual([]);
    expect(EosAcls.refused(clamped)).toEqual([]);
});

test("a clamp for all SYN packets is on each interface that routes, and not on the interfaces that switch", () => {
    const everywhere = withKeys({ firewall: { tcp_mss: [{ mss: 1400 }] } } as Partial<Device>);

    expect(EosAcls.interfaceLines(everywhere, "qsfp-2")).toEqual(["tcp mss ceiling ipv4 1400 ipv6 1400 egress"]);
    expect(EosAcls.interfaceLines(everywhere, "servers")).toEqual(["tcp mss ceiling ipv4 1400 ipv6 1400 egress"]);
    expect(EosAcls.interfaceLines(everywhere, "qsfp-1")).toEqual([]);
});

test("Circuit rejects a clamp that EOS cannot apply, and tells the user the correction", () => {
    const wrong = withKeys({
        firewall: {
            tcp_mss: [
                { if: { out_interface: "qsfp-1" }, mss: 1400 },
                { if: { src: "192.0.2.0/24", out_interface: "qsfp-2" }, mss: 1400 },
                { if: { out_interface: "qsfp-2", family: "ipv4" }, mss: 1300 },
                { if: { out_interface: "servers" }, mss: 60 },
            ],
        },
    } as Partial<Device>);

    expect(EosAcls.refused(wrong)).toEqual([
        "firewall.tcp_mss[0]: qsfp-1 does not route. EOS sets the MSS only on ports, LAGs, and VLAN interfaces that route.",
        "firewall.tcp_mss[1].if.src: EOS sets the MSS on the interface that transmits the SYN. Write out_interface.",
        "firewall.tcp_mss[2]: qsfp-2 has a clamp for ipv4 before this rule. EOS keeps one on an interface. Remove one of them.",
        "firewall.tcp_mss[3].mss: The MSS on servers for ipv4 is 60 bytes. EOS accepts 64 to 65515.",
        "firewall.tcp_mss[3].mss: The MSS on servers for ipv6 is 60 bytes. EOS accepts 64 to 65495.",
    ]);
});

test("Circuit rejects a rule that the lists of EOS cannot contain, and tells the user the correction", () => {
    const device = withKeys({
        switching: {
            vlans: edge.switching!.vlans,
            acls: {
                "circuit-ix": [{ then: "accept" }],
                "novaram-edge": [
                    { if: { vlan: "servers" }, then: "accept", rate: "10M" },
                    { if: { protocol: "icmp", src_port: 80 }, then: "drop" },
                    { if: { protocol: 0 }, then: "drop" },
                    { description: "why?", then: "drop" },
                ],
            },
        },
    } as Partial<Device>);

    expect(EosAcls.refused(device)).toEqual([
        "switching.acls.circuit-ix: Circuit gives names that start with circuit- to its lists. Write a different name.",
        "switching.acls.novaram-edge[0].rate: An EOS list has only the actions permit and deny. A rate is part of a QoS policy, and Circuit does not build one there. Remove rate.",
        "switching.acls.novaram-edge[0].if.vlan: The EOS manual gives a VLAN match only to QoS lists and mirror lists. Match the prefixes of the VLAN.",
        "switching.acls.novaram-edge[1].if: Only TCP and UDP have ports, and the protocol is icmp. Remove the ports, or write tcp or udp.",
        "switching.acls.novaram-edge[2].if.protocol 0: EOS can read this as all protocols. Remove protocol.",
        "switching.acls.novaram-edge[3].description: The CLI of EOS reads a question mark as help, and a line break as the end of the line. Remove the two characters.",
    ]);
});

test("Circuit rejects protocol 4 in an IPv4 list and 41 in an IPv6 list, because EOS can match all packets with them", () => {
    const device = withKeys({
        switching: {
            vlans: edge.switching!.vlans,
            acls: {
                "novaram-edge": [
                    { if: { protocol: 4 }, then: "drop" },
                    { if: { protocol: 41, family: "ipv4" }, then: "drop" },
                    { if: { protocol: 41 }, then: "drop" },
                ],
            },
        },
    } as Partial<Device>);

    expect(EosAcls.refused(device)).toEqual([
        "switching.acls.novaram-edge[0].if.protocol 4: It is not known if ip matches only that protocol in an ipv4 list of EOS. Remove protocol, or write a different protocol.",
        "switching.acls.novaram-edge[2].if.protocol 41: It is not known if ipv6 matches only that protocol in an ipv6 list of EOS. Remove protocol, or write a different protocol.",
    ]);
});

test("Circuit rejects an input rule with a match that the control plane list does not have", () => {
    const device = withKeys({
        firewall: {
            address_sets: { "aluxis-feed": "external" },
            filter: {
                input: {
                    rules: [
                        { if: { connection_state: ["established"] }, then: "accept" },
                        { if: { connection_nat_state: ["dstnat"] }, then: "accept" },
                        { if: { in_interface: "qsfp-1" }, then: "drop", fast_path: true },
                        { if: { src_address_set: "aluxis-feed", src: "192.0.2.0/24" }, then: "reject" },
                        { if: { protocol: "tcp", tcp_flags: { unset: ["ack"] } }, then: "accept" },
                    ],
                },
            },
        },
    } as Partial<Device>);

    expect(EosAcls.refused(device)).toEqual([
        "firewall.filter.input.rules[0].if.connection_state: The lists of EOS are stateless. Match protocol, ports, and tcp_flags.",
        "firewall.filter.input.rules[1].if.connection_nat_state: EOS has no connection tracking. Remove it.",
        "firewall.filter.input.rules[2].fast_path: The lists of EOS have no flows, and examine each packet rule by rule. Remove fast_path.",
        "firewall.filter.input.rules[2].if.in_interface: The control plane list of EOS cannot match an interface. Match src, or write ingress_acl on the port.",
        "firewall.filter.input.rules[3].then reject: An EOS list has only the actions permit and deny. Write drop.",
        "firewall.filter.input.rules[3].if: The rule has src and src_address_set. Write the prefixes in one of them.",
        "firewall.filter.input.rules[3].if.src_address_set aluxis-feed: Circuit does not have the addresses of this set, and EOS cannot fill a list. Write the prefixes.",
        "firewall.filter.input.rules[4].if.tcp_flags.unset: EOS matches only the flags that a packet has. Use tcp_flags.set.",
        "firewall.address_sets.aluxis-feed: Circuit does not have the addresses of this set, and EOS cannot fill a list. Write the prefixes.",
    ]);
});

test("Circuit rejects a list with a name that the EOS CLI cannot read", () => {
    const rule = { then: "accept" };
    const named = withKeys({ switching: { ...edge.switching, acls: { "guest edge": [rule], "7060-edge": [rule] } } } as Partial<Device>);

    expect(EosAcls.refused(named)).toEqual(
        ["guest edge", "7060-edge"].map(
            (name) =>
                `switching.acls.${name}: EOS does not accept this name. A name starts with a letter, and has no space, quotation mark, or question mark.`
        )
    );
});

test("Circuit rejects a list, an ethertype filter, and a CPU limit that EOS cannot apply", () => {
    const member = withPort("qsfp-1", { in_lag: "uplink", ingress_acl: "terramix-edge", ethertypes: ["ipv4"] });
    const routedPort = withPort("qsfp-4", { addresses: ["203.0.113.1/31"], ethertypes: ["arp"] });
    const managed = withPort("mgmt-1", { addresses: ["192.0.2.9/24"], ingress_acl: "terramix-edge", ethertypes: ["arp"] });
    const limited = withKeys({ system: { cpu_protection: { arp: { pps: 500 }, udp: { pps: 100 } } } } as Partial<Device>);

    expect(EosAcls.refused(member).filter((line) => line.startsWith("interfaces"))).toEqual([
        "interfaces.ethernet.qsfp-1.ingress_acl: The port is in a LAG. EOS has a list for each interface, and a LAG has no ingress_acl. Remove it.",
        "interfaces.ethernet.qsfp-1.ethertypes: The port is in a LAG. Write it on the LAG.",
    ]);
    expect(EosAcls.refused(routedPort)).toEqual([
        "interfaces.ethernet.qsfp-4.ethertypes: The port does not switch. The EOS manual gives MAC lists only to ports that switch. Remove it.",
    ]);
    expect(EosAcls.refused(managed)).toEqual([
        "interfaces.ethernet.mgmt-1.ingress_acl: The management port accepts no list. Use firewall.filter.input.",
        "interfaces.ethernet.mgmt-1.ethertypes: The management port only routes packets. Remove it.",
    ]);
    expect(EosAcls.refused(limited)).toEqual([
        "system.cpu_protection.udp: EOS limits the packets to the CPU by function (copp-system-*), not by protocol. Drop the packets that you do not want in firewall.filter.input.",
    ]);
});

test("Circuit rejects the other keys of the firewall, each with its cause", () => {
    const device = withKeys({
        firewall: { filter: { forward: { default_action: "drop" }, output: {} }, nat: { source: [] }, malformed: "drop", flood_limits: [] },
    } as Partial<Device>);

    expect(EosAcls.refused(device).map((line) => line.split(": ")[0])).toEqual([
        "firewall.filter.forward",
        "firewall.filter.output",
        "firewall.nat",
        "firewall.flood_limits",
        "firewall.malformed",
    ]);
});
