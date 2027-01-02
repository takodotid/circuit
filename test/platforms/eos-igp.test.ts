import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosIgp } from "../../src/platforms/eos/igp";
import { EosTunnels } from "../../src/platforms/eos/tunnels";

const core = {
    name: "core-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    interfaces: {
        ethernet: {
            "qsfp-1": { addresses: ["198.51.100.1/31", "2001:db8:1::1/64"] },
            "qsfp-2": { addresses: ["203.0.113.1/31"] },
            "qsfp-3": { trunk_vlans: ["servers"] },
        },
        loopback: { lo0: { addresses: ["192.0.2.1/32"] } },
    },
} as Device;

const withRouting = (routing: Device["routing"]): Device => ({ ...core, routing });

const OSPF_KEY = { secret: "OSPF_BACKBONE_KEY" };
const ISIS_KEY = { secret: "ISIS_L2_KEY" };

const area1 = {
    type: "nssa",
    no_summaries: true,
    stub_default_cost: 15,
    ranges: [
        { prefix: "198.51.100.0/24", advertise: true, cost: 100 },
        { prefix: "203.0.113.0/24", advertise: false },
    ],
    interfaces: { "qsfp-2": { passive: true } },
} as const;

const ospfV2 = withRouting({
    router_id: "192.0.2.1",
    ospf: {
        redistribute: ["connected", "static"],
        areas: {
            "0.0.0.0": {
                interfaces: {
                    lo0: { cost: 1, passive: true },
                    "qsfp-1": { cost: 20, network: "point-to-point", priority: 1, hello_interval: 10, dead_interval: 40 },
                },
            },
            "0.0.0.1": area1,
        },
    },
});

test("OSPFv2 has the type, default route, and ranges of an area in its instance, and a passive port by its EOS name", () => {
    expect(EosIgp.lines(ospfV2)).toEqual([
        "router ospf 1",
        "   router-id 192.0.2.1",
        "   area 0.0.0.1 nssa no-summary",
        "   area 0.0.0.1 default-cost 15",
        "   area 0.0.0.1 range 198.51.100.0/24 cost 100",
        "   area 0.0.0.1 range 203.0.113.0/24 not-advertise",
        "   passive-interface Ethernet2/1",
        "   redistribute connected",
        "   redistribute static",
        "   max-lsa 12000",
    ]);
    expect(EosIgp.refused(ospfV2)).toEqual([]);
});

test("an OSPF interface joins its area, and EOS prints no setting that has its default value", () => {
    expect(EosIgp.interfaceLines(ospfV2, "qsfp-1")).toEqual(["ip ospf area 0.0.0.0", "ip ospf cost 20", "ip ospf network point-to-point"]);
    expect(EosIgp.interfaceLines(ospfV2, "qsfp-2")).toEqual(["ip ospf area 0.0.0.1"]);
    expect(EosIgp.interfaceLines(ospfV2, "qsfp-3")).toEqual([]);
});

test("a cost of 10 prints only on an Ethernet port, because EOS calculates that cost from the reference bandwidth", () => {
    const lines = (name: string) =>
        EosIgp.interfaceLines(
            withRouting({ router_id: "192.0.2.1", ospf: { areas: { "0.0.0.0": { interfaces: { [name]: { cost: 10 } } } } } }),
            name
        );

    expect(lines("qsfp-1")).toEqual(["ip ospf area 0.0.0.0", "ip ospf cost 10"]);
    expect(lines("lo0")).toEqual(["ip ospf area 0.0.0.0"]);
});

const dual = withRouting({
    router_id: "192.0.2.1",
    vrfs: { terramix: {} },
    ospf: {
        address_families: ["ipv4", "ipv6"],
        vrf: "terramix",
        areas: {
            "0.0.0.0": {
                ranges: [{ prefix: "2001:db8:1::/48", advertise: true }],
                interfaces: { lo0: { passive: true }, "qsfp-1": { cost: 30, hello_interval: 5, dead_interval: 20 } },
            },
            "0.0.0.2": { type: "stub", no_summaries: false, interfaces: { "qsfp-2": {} } },
        },
    },
});

test("OSPFv3 is a different instance in the same table, and has the IPv6 ranges", () => {
    expect(EosIgp.lines(dual)).toEqual([
        "router ospf 1 vrf terramix",
        "   router-id 192.0.2.1",
        "   area 0.0.0.2 stub",
        "   max-lsa 12000",
        "ipv6 router ospf 1 vrf terramix",
        "   router-id 192.0.2.1",
        "   area 0.0.0.0 range 2001:db8:1::/48",
        "   area 0.0.0.2 stub",
        "   passive-interface Loopback0",
    ]);
});

test("an interface joins the instance of each version with the commands of that version", () => {
    expect(EosIgp.interfaceLines(dual, "qsfp-1")).toEqual([
        "ip ospf area 0.0.0.0",
        "ip ospf cost 30",
        "ip ospf hello-interval 5",
        "ip ospf dead-interval 20",
        "ipv6 ospf 1 area 0.0.0.0",
        "ipv6 ospf cost 30",
        "ipv6 ospf hello-interval 5",
        "ipv6 ospf dead-interval 20",
    ]);
});

test("OSPFv3 starts only with a router ID, and the router ID of OSPF is an IPv4 address", () => {
    const routing = dual.routing!;
    expect(EosIgp.refused(withRouting({ ...routing, router_id: undefined }))).toEqual([
        "routing.ospf.address_families ipv6: EOS starts OSPFv3 only with a router ID. Write routing.router_id.",
    ]);
    expect(EosIgp.refused(withRouting({ ...routing, router_id: "2001:db8::1" }))).toEqual([
        "routing.router_id 2001:db8::1: OSPF and BGP accept a router ID of 32 bits. Write an IPv4 address, such as the address of the loopback.",
    ]);
});

const signed = withRouting({
    router_id: "192.0.2.1",
    ospf: {
        areas: {
            "0.0.0.0": {
                interfaces: { "qsfp-1": { authentication: { algorithm: "md5", key_id: 7, key: OSPF_KEY }, bfd: true } },
            },
        },
    },
});

test("an OSPF priority prints when it is not the default of EOS", () => {
    const priority = withRouting({
        router_id: "192.0.2.1",
        ospf: { areas: { "0.0.0.0": { interfaces: { "qsfp-1": { priority: 200 } } } } },
    });
    expect(EosIgp.interfaceLines(priority, "qsfp-1")).toEqual(["ip ospf area 0.0.0.0", "ip ospf priority 200"]);
});

test("Circuit rejects OSPF on the management port, and accepts a priority on a loopback that only OSPFv3 uses", () => {
    const managed = {
        ...withRouting({
            router_id: "192.0.2.1",
            ospf: {
                address_families: ["ipv6"],
                areas: { "0.0.0.0": { interfaces: { "mgmt-1": {}, lo0: { priority: 5, passive: true } } } },
            },
        }),
        interfaces: { ...core.interfaces, ethernet: { ...core.interfaces!.ethernet, "mgmt-1": { addresses: ["192.0.2.9/24"] } } },
    } as Device;

    expect(EosIgp.refused(managed)).toEqual([
        "routing.ospf.areas.0.0.0.0.interfaces.mgmt-1: mgmt-1 is the management port, which runs no routing protocol. Write a port that routes.",
    ]);
});

test("Circuit rejects BFD for IS-IS on a loopback", () => {
    const looped = withRouting({
        isis: {
            net: "49.0001.1920.0000.2001.00",
            level_capability: "level-2",
            address_families: ["ipv4"],
            interfaces: { lo0: { passive: true, bfd: true } },
        },
    } as Device["routing"]);

    expect(EosIgp.refused(looped)).toEqual(["routing.isis.interfaces.lo0.bfd: lo0 is a loopback, and has no adjacency. Remove bfd."]);
});

test("the render gives an OSPF key as a secret marker, with its key ID", () => {
    expect(EosIgp.interfaceLines(signed, "qsfp-1")).toEqual([
        "ip ospf area 0.0.0.0",
        "ip ospf authentication message-digest",
        "ip ospf message-digest-key 7 md5 0 <secret:OSPF_BACKBONE_KEY>",
        "ip ospf neighbor bfd",
    ]);
});

test("Circuit rejects the OSPF settings that EOS cannot run, and tells the user the correction", () => {
    const rejected = withRouting({
        router_id: "192.0.2.1",
        ospf: {
            address_families: ["ipv4", "ipv6"],
            areas: {
                "0.0.0.0": {
                    interfaces: {
                        "qsfp-1": { network: "non-broadcast", neighbors: ["198.51.100.0"], hello_interval: 9000, bfd: true },
                        "qsfp-2": { authentication: { algorithm: "hmac-sha-256", key_id: 0, key: OSPF_KEY } },
                        "qsfp-3": {},
                        lo0: { network: "point-to-point", hello_interval: 5 },
                    },
                },
                "0.0.0.1": {
                    type: "stub",
                    no_summaries: true,
                    stub_default_cost: 70_000,
                    ranges: [{ prefix: "198.51.100.0/24", advertise: true, cost: 0 }],
                    interfaces: {},
                },
            },
        },
    });

    expect(EosIgp.refused(rejected)).toEqual([
        "routing.ospf.areas.0.0.0.0.interfaces.qsfp-1.network non-broadcast: EOS has no NBMA or point-to-multipoint links. Write broadcast or point-to-point.",
        "routing.ospf.areas.0.0.0.0.interfaces.qsfp-1.hello_interval 9000: OSPFv2 accepts 1 to 8192 seconds. Write a smaller number, or remove ipv4 from address_families.",
        "routing.ospf.areas.0.0.0.0.interfaces.qsfp-1.bfd: The EOS manual has no BFD command for OSPFv3. Remove bfd, or remove ipv6 from address_families.",
        "routing.ospf.areas.0.0.0.0.interfaces.qsfp-2.authentication.algorithm hmac-sha-256: EOS signs OSPFv2 with md5 keys only. Write md5.",
        "routing.ospf.areas.0.0.0.0.interfaces.qsfp-2.authentication.key_id 0: EOS accepts 1 to 255. Write a number in that range.",
        "routing.ospf.areas.0.0.0.0.interfaces.qsfp-3: qsfp-3 switches. A routing protocol runs on a port that routes, a LAG, or a VLAN interface. Remove its VLANs, or write the VLAN interface.",
        "routing.ospf.areas.0.0.0.0.interfaces.lo0.hello_interval: lo0 is a loopback, and has no adjacency. Remove hello_interval.",
        "routing.ospf.areas.0.0.0.0.interfaces.lo0.network: lo0 is a loopback, and has no adjacency. Remove network.",
        "routing.ospf.areas.0.0.0.1.no_summaries: EOS has no no-summary on an OSPFv3 area. Remove it, or remove ipv6 from address_families.",
        "routing.ospf.areas.0.0.0.1.stub_default_cost 70000: EOS accepts 1 to 65535. Write a cost in that range.",
        "routing.ospf.areas.0.0.0.1.ranges[0].cost 0: EOS accepts 1 to 65535. Write a cost in that range. If you remove it, EOS announces the largest cost of the networks in the area.",
    ]);
});

const isis = withRouting({
    isis: {
        net: "49.0001.0102.5500.1001.00",
        level_capability: "level-1-2",
        address_families: ["ipv4", "ipv6"],
        multi_topology: true,
        overload_bit: true,
        levels: { 2: { authentication: { algorithm: "hmac-md5", key: ISIS_KEY } } },
        interfaces: {
            lo0: { passive: true },
            "qsfp-1": { metric: 30, network: "point-to-point", bfd: true },
            "qsfp-2": { metric: 10 },
        },
    },
});

test("IS-IS prints its NET, the overload bit, one block for each family, and the IPv6 topology", () => {
    expect(EosIgp.lines(isis)).toEqual([
        "router isis circuit",
        "   net 49.0001.0102.5500.1001.00",
        "   set-overload-bit",
        "   authentication mode md5 level-2",
        "   authentication key 0 <secret:ISIS_L2_KEY> level-2",
        "   address-family ipv4 unicast",
        "   address-family ipv6 unicast",
        "      multi-topology",
    ]);
    expect(EosIgp.refused(isis)).toEqual([]);
});

test("an IS-IS level prints when it is not the two levels together, which is the default", () => {
    const level2 = withRouting({ isis: { ...isis.routing!.isis!, level_capability: "level-2", overload_bit: undefined } });
    expect(EosIgp.lines(level2)[2]).toBe("   is-type level-2");
    expect(EosIgp.lines(isis)).not.toContain("   is-type level-1-2");
});

test("an IS-IS interface joins the instance, signs hellos at the level of its key, and does not print a metric of 10", () => {
    expect(EosIgp.interfaceLines(isis, "qsfp-1")).toEqual([
        "isis enable circuit",
        "isis metric 30",
        "isis ipv6 metric 30",
        "isis network point-to-point",
        "isis bfd",
        "isis authentication mode md5 level-2",
        "isis authentication key 0 <secret:ISIS_L2_KEY> level-2",
    ]);
    expect(EosIgp.interfaceLines(isis, "qsfp-2").slice(0, 2)).toEqual(["isis enable circuit", "isis authentication mode md5 level-2"]);
});

test("two keys, one for each level, have one mode line, as EOS prints it", () => {
    const both = withRouting({
        isis: {
            ...isis.routing!.isis!,
            levels: {
                1: { authentication: { algorithm: "hmac-md5", key: { secret: "ISIS_L1_KEY" } } },
                2: { authentication: { algorithm: "hmac-md5", key: ISIS_KEY } },
            },
        },
    });

    expect(EosIgp.interfaceLines(both, "qsfp-2")).toEqual([
        "isis enable circuit",
        "isis authentication mode md5",
        "isis authentication key 0 <secret:ISIS_L1_KEY> level-1",
        "isis authentication key 0 <secret:ISIS_L2_KEY> level-2",
    ]);
});

test("a passive IS-IS interface sends no hello, thus it has no key and no BFD", () => {
    expect(EosIgp.interfaceLines(isis, "lo0")).toEqual(["isis enable circuit", "isis passive"]);
});

test("one IS-IS key for all levels has no level, and IPv6 has no metric without its topology", () => {
    const shared = withRouting({
        isis: {
            net: "49.0001.0102.5500.1001.00",
            level_capability: "level-1-2",
            address_families: ["ipv4", "ipv6"],
            authentication: { algorithm: "hmac-md5", key: ISIS_KEY },
            interfaces: { "qsfp-1": { metric: 30 } },
        },
    });

    expect(EosIgp.lines(shared)).toContain("   authentication key 0 <secret:ISIS_L2_KEY>");
    expect(EosIgp.interfaceLines(shared, "qsfp-1")).toEqual([
        "isis enable circuit",
        "isis metric 30",
        "isis authentication mode md5",
        "isis authentication key 0 <secret:ISIS_L2_KEY>",
    ]);
});

test("Circuit rejects an IS-IS key that EOS does not accept, BFD without IPv4, and a port that switches", () => {
    const rejected = withRouting({
        isis: {
            net: "49.0001.0102.5500.1001.00",
            level_capability: "level-1-2",
            address_families: ["ipv6"],
            authentication: { algorithm: "hmac-sha-256", key_id: 1, key: ISIS_KEY },
            interfaces: { "qsfp-1": { bfd: true }, "qsfp-3": {} },
        },
    });

    expect(EosIgp.refused(rejected)).toEqual([
        "routing.isis.authentication.algorithm hmac-sha-256: The EOS manual signs IS-IS with md5 or text keys only. Write hmac-md5.",
        "routing.isis.interfaces.qsfp-1.bfd: EOS runs BFD only for the IPv4 routes of IS-IS. Remove bfd, or add ipv4 to address_families.",
        "routing.isis.interfaces.qsfp-3: qsfp-3 switches. A routing protocol runs on a port that routes, a LAG, or a VLAN interface. Remove its VLANs, or write the VLAN interface.",
    ]);
});

test("OSPF and IS-IS on a GRE tunnel print the cost and the metric of 10, as EOS prints them, and must have `--experimental`", () => {
    const tunneled = {
        ...core,
        interfaces: {
            ...core.interfaces,
            gre: { "novaram-office": { addresses: ["198.51.100.9/30"], local_address: "198.51.100.1", remote_address: "203.0.113.20" } },
        },
        routing: {
            router_id: "192.0.2.1",
            ospf: {
                areas: { "0.0.0.0": { interfaces: { "novaram-office": { cost: 10, hello_interval: 10, network: "point-to-point" } } } },
            },
            isis: {
                net: "49.0001.0102.5500.1001.00",
                level_capability: "level-2",
                address_families: ["ipv4"],
                interfaces: { "novaram-office": { metric: 10 } },
            },
        },
    } as Device;
    const inOspf = "routing.ospf.areas.0.0.0.0.interfaces.novaram-office";

    expect(EosIgp.refused(tunneled)).toEqual([]);
    expect(EosIgp.experimental(tunneled)).toEqual([inOspf, "routing.isis.interfaces.novaram-office"]);
    expect(EosTunnels.lines(tunneled)).toEqual([
        "interface Tunnel1",
        "   ip address 198.51.100.9/30",
        "   ip ospf area 0.0.0.0",
        "   ip ospf cost 10",
        "   ip ospf network point-to-point",
        "   isis enable circuit",
        "   isis metric 10",
        "   tunnel mode gre",
        "   tunnel source 198.51.100.1",
        "   tunnel destination 203.0.113.20",
    ]);

    const v3 = { ...tunneled.routing!.ospf!, address_families: ["ipv4" as const, "ipv6" as const] };
    expect(EosIgp.refused({ ...tunneled, routing: { ...tunneled.routing, ospf: v3 } })).toEqual([
        `${inOspf}: Circuit does not build OSPFv3 on a GRE tunnel on EOS at this time. Remove ipv6 from address_families.`,
    ]);
});

test("Circuit rejects OSPF and IS-IS on a VXLAN segment, because the segment bridges a VLAN", () => {
    const segment = {
        vni: 10100,
        local_address: "192.0.2.1",
        access_vlan: "servers",
        evpn: { route_distinguisher: "192.0.2.1:10100", route_targets: { import: ["64500:10100"], export: ["64500:10100"] } },
    };
    const bridged = {
        ...core,
        switching: { vlans: { servers: { id: 10 } } },
        interfaces: { ...core.interfaces, vxlan: { "servers-segment": segment } },
        routing: { router_id: "192.0.2.1", ospf: { areas: { "0.0.0.0": { interfaces: { "servers-segment": { passive: true } } } } } },
    } as Device;

    expect(EosIgp.refused(bridged)).toEqual([
        "routing.ospf.areas.0.0.0.0.interfaces.servers-segment: servers-segment is a VXLAN segment. On EOS it bridges a VLAN and does not route. Write the VLAN interface of its access_vlan.",
    ]);
});

test("BFD has one line of timers for the device and one for multihop sessions, and prints no default", () => {
    const bfd = withRouting({ bfd: { interval: 100, multiplier: 5 } });

    expect(EosIgp.lines(bfd)).toEqual([
        "router bfd",
        "   interval 100 min-rx 100 multiplier 5 default",
        "   multihop interval 100 min-rx 100 multiplier 5",
    ]);
    expect(EosIgp.lines(withRouting({ bfd: { interval: 300, multiplier: 3 } }))).toEqual([]);
    expect(EosIgp.refused(withRouting({ bfd: { interval: 20, multiplier: 2 } }))).toEqual([
        "routing.bfd.interval 20: EOS accepts 50 to 60000 milliseconds. Write a number in that range.",
        "routing.bfd.multiplier 2: EOS accepts 3 to 50. Write a number in that range.",
    ]);
});

test("a router ID must have a protocol that uses it", () => {
    expect(EosIgp.refused(withRouting({ router_id: "192.0.2.1" }))).toEqual([
        "routing.router_id 192.0.2.1: EOS accepts a router ID in OSPF or BGP only, and this device runs neither. Remove it.",
    ]);
});

test("a device without routing has no block, and no setting on its ports", () => {
    expect(EosIgp.lines(core)).toEqual([]);
    expect(EosIgp.interfaceLines(core, "qsfp-1")).toEqual([]);
    expect(EosIgp.refused(core)).toEqual([]);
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

test("each key that EosIgp renders is a key of the language", () => {
    const unknown = EosIgp.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
