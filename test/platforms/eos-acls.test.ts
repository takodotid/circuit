import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { EosAcls } from "../../src/platforms/eos/acls";

/** An edge switch of Terramix: a switched port, a routed port, a LAG, and a VLAN interface. */
const edge = {
    name: "edge-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    switching: { vlans: { servers: { id: 10 } } },
    interfaces: {
        ethernet: {
            "100g-1": { access_vlan: "servers" },
            "100g-2": { addresses: ["198.51.100.1/31"], mtu: 1400 },
            "100g-3": { trunk_vlans: ["servers"] },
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

const filtered = withPort("100g-1", {
    access_vlan: "servers",
    ingress_acl: "terramix-edge",
    ethertypes: ["ipv4", "arp", "ipv6"],
});

const switched = { ...filtered, switching: { ...edge.switching, acls } } as Device;

test("a list has a list for each family that has a rule, numbered in steps of 10 with a remark for a description", () => {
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

test("a port takes its MAC list and a list for each family the list has rules of, whether it switches or routes", () => {
    expect(EosAcls.interfaceLines(switched, "100g-1")).toEqual([
        "mac access-group circuit-ethertypes-arp-ipv4-ipv6 in",
        "ip access-group terramix-edge in",
        "ipv6 access-group terramix-edge in",
    ]);

    const routed = withKeys({
        ...switched,
        interfaces: {
            ...switched.interfaces,
            ethernet: { ...switched.interfaces!.ethernet, "100g-2": { addresses: ["198.51.100.1/31"], ingress_acl: "terramix-edge" } },
        },
    } as Partial<Device>);
    expect(EosAcls.interfaceLines(routed, "100g-2")).toEqual(["ip access-group terramix-edge in", "ipv6 access-group terramix-edge in"]);
});

test("a list of one family leaves the other family's packets with no list at all", () => {
    const ipv4Only = withKeys({
        switching: { vlans: edge.switching!.vlans, acls: { "novaram-edge": [{ if: { dst: "198.51.100.0/24" }, then: "drop" }] } },
    } as Partial<Device>);

    expect(EosAcls.lines(ipv4Only)).toEqual([
        "ip access-list novaram-edge",
        "   10 deny ip any 198.51.100.0/24",
        "   20 permit ip any any",
    ]);
});

test("a rule for every packet ends the list, with no permit after it", () => {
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

test("a rule with ports and no protocol is a TCP rule and a UDP rule, and a protocol the lists name is written by name or by number", () => {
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

test("the input chain is the control plane's list for each family, in each VRF, with a set's members written out", () => {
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

test("a chain that accepts what no rule matches ends each list in a permit, even with no rule", () => {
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

test("the ARP limit is the shape of the control plane's ARP class", () => {
    const limited = withKeys({ system: { cpu_protection: { arp: { pps: 500 } } } } as Partial<Device>);

    expect(EosAcls.lines(limited)).toEqual(["policy-map type copp copp-system-policy", "   class copp-system-arp", "      shape pps 500"]);
});

test("a TCP MSS ceiling goes on the interface a SYN leaves through, with `path_mtu` as its MTU less the headers", () => {
    const clamped = withKeys({
        firewall: {
            tcp_mss: [
                { if: { out_interface: "100g-2" }, mss: "path_mtu" },
                { if: { out_interface: "servers", family: "ipv4" }, mss: 1360 },
            ],
        },
    } as Partial<Device>);

    expect(EosAcls.interfaceLines(clamped, "100g-2")).toEqual(["tcp mss ceiling ipv4 1360 ipv6 1340 egress"]);
    expect(EosAcls.interfaceLines(clamped, "servers")).toEqual(["tcp mss ceiling ipv4 1360 egress"]);
    expect(EosAcls.interfaceLines(clamped, "100g-1")).toEqual([]);
    expect(EosAcls.refused(clamped)).toEqual([]);
});

test("a clamp for every SYN goes on each routed interface, and the interfaces that switch have none", () => {
    const everywhere = withKeys({ firewall: { tcp_mss: [{ mss: 1400 }] } } as Partial<Device>);

    expect(EosAcls.interfaceLines(everywhere, "100g-2")).toEqual(["tcp mss ceiling ipv4 1400 ipv6 1400 egress"]);
    expect(EosAcls.interfaceLines(everywhere, "servers")).toEqual(["tcp mss ceiling ipv4 1400 ipv6 1400 egress"]);
    expect(EosAcls.interfaceLines(everywhere, "100g-1")).toEqual([]);
});

test("a clamp EOS can't place is refused, with what to write", () => {
    const wrong = withKeys({
        firewall: {
            tcp_mss: [
                { if: { out_interface: "100g-1" }, mss: 1400 },
                { if: { src: "192.0.2.0/24", out_interface: "100g-2" }, mss: 1400 },
                { if: { out_interface: "100g-2", family: "ipv4" }, mss: 1300 },
                { if: { out_interface: "servers" }, mss: 60 },
            ],
        },
    } as Partial<Device>);

    expect(EosAcls.refused(wrong)).toEqual([
        "firewall.tcp_mss[0], 100g-1 doesn't route: EOS clamps on routed ports, LAGs, and VLAN interfaces only",
        "firewall.tcp_mss[1].if.src, EOS clamps by the interface a SYN leaves through: write out_interface",
        "firewall.tcp_mss[2], 100g-2 has a clamp for ipv4 already: EOS keeps one on an interface",
        "firewall.tcp_mss[3].mss, 60 bytes on servers for ipv4: EOS takes 64 to 65515",
        "firewall.tcp_mss[3].mss, 60 bytes on servers for ipv6: EOS takes 64 to 65495",
    ]);
});

test("a rule EOS's lists can't hold is refused with what to write instead", () => {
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
        "switching.acls.circuit-ix, a name starting with circuit-: Circuit names its own lists so",
        "switching.acls.novaram-edge[0].rate, an EOS list only permits or denies: a rate is a QoS policy, which Circuit doesn't build there",
        "switching.acls.novaram-edge[0].if.vlan, a VLAN match in an EOS list is documented for QoS and mirror lists only: match the VLAN's prefixes",
        "switching.acls.novaram-edge[1].if, ports with protocol icmp: only TCP and UDP have ports",
        "switching.acls.novaram-edge[2].if.protocol 0, which EOS may take as any protocol: leave protocol out",
        "switching.acls.novaram-edge[3].description, a question mark or a line break: EOS's CLI takes it as help or the end of the line",
    ]);
});

test("protocol 4 in an IPv4 list and 41 in an IPv6 list are refused, as EOS may spell any packet of the family so", () => {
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
        "switching.acls.novaram-edge[0].if.protocol 4, which EOS's ip stands for in an ipv4 list: not proven to match only that protocol",
        "switching.acls.novaram-edge[2].if.protocol 41, which EOS's ipv6 stands for in an ipv6 list: not proven to match only that protocol",
    ]);
});

test("the input chain refuses what the control plane's list can't see, and says what to write", () => {
    const device = withKeys({
        firewall: {
            address_sets: { "aluxis-feed": "external" },
            filter: {
                input: {
                    rules: [
                        { if: { connection_state: ["established"] }, then: "accept" },
                        { if: { connection_nat_state: ["dstnat"] }, then: "accept" },
                        { if: { in_interface: "100g-1" }, then: "drop", fast_path: true },
                        { if: { src_address_set: "aluxis-feed", src: "192.0.2.0/24" }, then: "reject" },
                        { if: { protocol: "tcp", tcp_flags: { unset: ["ack"] } }, then: "accept" },
                    ],
                },
            },
        },
    } as Partial<Device>);

    expect(EosAcls.refused(device)).toEqual([
        "firewall.filter.input.rules[0].if.connection_state, EOS's lists are stateless: match protocol, ports, and tcp_flags instead",
        "firewall.filter.input.rules[1].if.connection_nat_state, EOS has no connection tracking: leave it out",
        "firewall.filter.input.rules[2].fast_path, EOS's lists have no flows: a flow's rest is matched rule by rule",
        "firewall.filter.input.rules[2].if.in_interface, the control plane's list sees no interface: match src, or write ingress_acl on the port",
        "firewall.filter.input.rules[3].then reject, an EOS list only permits or denies: write drop",
        "firewall.filter.input.rules[3].if, src with src_address_set: write the prefixes in one of them",
        "firewall.filter.input.rules[3].if.src_address_set aluxis-feed, a set filled outside Circuit: an EOS list holds its addresses and has no set to fill",
        "firewall.filter.input.rules[4].if.tcp_flags.unset, EOS matches the flags that are set: write the ones that must be set",
        "firewall.address_sets.aluxis-feed, a set filled outside Circuit: an EOS list holds its addresses and has no set to fill",
    ]);
});

test("a list, an ethertype filter, and an ARP limit on a port or a CPU kind EOS can't take are refused", () => {
    const member = withPort("100g-1", { in_lag: "uplink", ingress_acl: "terramix-edge", ethertypes: ["ipv4"] });
    const routedPort = withPort("100g-4", { addresses: ["203.0.113.1/31"], ethertypes: ["arp"] });
    const managed = withPort("1g-1", { addresses: ["192.0.2.9/24"], ingress_acl: "terramix-edge", ethertypes: ["arp"] });
    const limited = withKeys({ system: { cpu_protection: { arp: { pps: 500 }, udp: { pps: 100 } } } } as Partial<Device>);

    expect(EosAcls.refused(member).filter((line) => line.startsWith("interfaces"))).toEqual([
        "interfaces.ethernet.100g-1.ingress_acl, on a LAG's member: a LAG has no ingress_acl, and EOS lists one for each interface",
        "interfaces.ethernet.100g-1.ethertypes, on a LAG's member: write it on the LAG",
    ]);
    expect(EosAcls.refused(routedPort)).toEqual([
        "interfaces.ethernet.100g-4.ethertypes, on a port that doesn't switch: EOS's manual gives MAC lists to switched ports",
    ]);
    expect(EosAcls.refused(managed)).toEqual([
        "interfaces.ethernet.1g-1.ingress_acl, the management port takes no list: use firewall.filter.input",
        "interfaces.ethernet.1g-1.ethertypes, the management port only routes",
    ]);
    expect(EosAcls.refused(limited)).toEqual([
        "system.cpu_protection.udp, EOS limits the CPU by function (copp-system-*), not by protocol: drop what you don't want in firewall.filter.input",
    ]);
});

test("the firewall's other keys are refused with a reason of their own", () => {
    const device = withKeys({
        firewall: { filter: { forward: { default_action: "drop" }, output: {} }, nat: { source: [] }, malformed: "drop", flood_limits: [] },
    } as Partial<Device>);

    expect(EosAcls.refused(device).map((line) => line.split(",")[0])).toEqual([
        "firewall.filter.forward",
        "firewall.filter.output",
        "firewall.nat",
        "firewall.flood_limits",
        "firewall.malformed",
    ]);
});
