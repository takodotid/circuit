import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosIgp } from "../../src/platforms/eos/igp";

/** A core router of Terramix: a loopback, and routed ports with addresses of both families. */
const core = {
    name: "core-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    interfaces: {
        ethernet: {
            "100g-1": { addresses: ["198.51.100.1/31", "2001:db8:1::1/64"] },
            "100g-2": { addresses: ["203.0.113.1/31"] },
            "100g-3": { trunk_vlans: ["servers"] },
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
    interfaces: { "100g-2": { passive: true } },
} as const;

const ospfV2 = withRouting({
    router_id: "192.0.2.1",
    ospf: {
        redistribute: ["connected", "static"],
        areas: {
            "0.0.0.0": {
                interfaces: {
                    lo0: { cost: 1, passive: true },
                    "100g-1": { cost: 20, network: "point-to-point", priority: 1, hello_interval: 10, dead_interval: 40 },
                },
            },
            "0.0.0.1": area1,
        },
    },
});

test("OSPFv2 puts an area's type, default route, and ranges in its instance, and a passive port there by its EOS name", () => {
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

test("an OSPF interface joins its area, and EOS prints no setting at its own default", () => {
    // A priority of 1 and a hello interval of 10 are EOS's own. A cost of 20 is not.
    expect(EosIgp.interfaceLines(ospfV2, "100g-1")).toEqual(["ip ospf area 0.0.0.0", "ip ospf cost 20", "ip ospf network point-to-point"]);
    expect(EosIgp.interfaceLines(ospfV2, "100g-2")).toEqual(["ip ospf area 0.0.0.1"]);
    expect(EosIgp.interfaceLines(ospfV2, "100g-3")).toEqual([]);
});

test("a cost of 10 prints on an Ethernet port, whose cost EOS takes from the reference bandwidth, and nowhere else", () => {
    const lines = (name: string) =>
        EosIgp.interfaceLines(
            withRouting({ router_id: "192.0.2.1", ospf: { areas: { "0.0.0.0": { interfaces: { [name]: { cost: 10 } } } } } }),
            name
        );

    expect(lines("100g-1")).toEqual(["ip ospf area 0.0.0.0", "ip ospf cost 10"]);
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
                interfaces: { lo0: { passive: true }, "100g-1": { cost: 30, hello_interval: 5, dead_interval: 20 } },
            },
            "0.0.0.2": { type: "stub", no_summaries: false, interfaces: { "100g-2": {} } },
        },
    },
});

test("OSPFv3 is an instance of its own in the same table, and takes the ranges of IPv6", () => {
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

test("an interface joins each version's instance with that version's own commands", () => {
    expect(EosIgp.interfaceLines(dual, "100g-1")).toEqual([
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

test("OSPFv3 starts only with a router ID, and OSPF's is an IPv4 address", () => {
    const routing = dual.routing!;
    expect(EosIgp.refused(withRouting({ ...routing, router_id: undefined }))).toEqual([
        "routing.ospf.address_families ipv6, EOS starts OSPFv3 only with a router ID: write routing.router_id",
    ]);
    expect(EosIgp.refused(withRouting({ ...routing, router_id: "2001:db8::1" }))).toEqual([
        "routing.router_id 2001:db8::1, OSPF and BGP take a router ID of 32 bits: write an IPv4 address, such as the loopback's",
    ]);
});

const signed = withRouting({
    router_id: "192.0.2.1",
    ospf: {
        areas: {
            "0.0.0.0": {
                interfaces: { "100g-1": { authentication: { algorithm: "md5", key_id: 7, key: OSPF_KEY }, bfd: true } },
            },
        },
    },
});

test("an OSPF key is sent as a secret marker, with its message-digest key ID", () => {
    expect(EosIgp.interfaceLines(signed, "100g-1")).toEqual([
        "ip ospf area 0.0.0.0",
        "ip ospf authentication message-digest",
        "ip ospf message-digest-key 7 md5 0 <secret:OSPF_BACKBONE_KEY>",
        "ip ospf neighbor bfd",
    ]);
});

test("OSPF refuses what EOS can't run, and says what to write", () => {
    const rejected = withRouting({
        router_id: "192.0.2.1",
        ospf: {
            address_families: ["ipv4", "ipv6"],
            areas: {
                "0.0.0.0": {
                    interfaces: {
                        "100g-1": { network: "non-broadcast", neighbors: ["198.51.100.0"], hello_interval: 9000, bfd: true },
                        "100g-2": { authentication: { algorithm: "hmac-sha-256", key_id: 0, key: OSPF_KEY } },
                        "100g-3": {},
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
        "routing.ospf.areas.0.0.0.0.interfaces.100g-1.network non-broadcast, EOS has no NBMA or point-to-multipoint links: write broadcast or point-to-point",
        "routing.ospf.areas.0.0.0.0.interfaces.100g-1.hello_interval 9000, OSPFv2 takes 1 to 8192 seconds: write less, or remove ipv4 from address_families",
        "routing.ospf.areas.0.0.0.0.interfaces.100g-1.bfd, EOS's manual has no BFD command for OSPFv3: remove bfd, or remove ipv6 from address_families",
        "routing.ospf.areas.0.0.0.0.interfaces.100g-2.authentication.algorithm hmac-sha-256, EOS signs OSPFv2 with md5 keys only: write md5",
        "routing.ospf.areas.0.0.0.0.interfaces.100g-2.authentication.key_id 0, EOS takes 1 to 255: write one in that range",
        "routing.ospf.areas.0.0.0.0.interfaces.100g-3, 100g-3 switches, and a protocol runs on a routed port, a LAG, or a VLAN interface: remove its VLANs, or write the VLAN interface",
        "routing.ospf.areas.0.0.0.0.interfaces.lo0.hello_interval, lo0 is a loopback, which forms no adjacency: remove hello_interval",
        "routing.ospf.areas.0.0.0.0.interfaces.lo0.network, lo0 is a loopback, which forms no adjacency: remove network",
        "routing.ospf.areas.0.0.0.1.no_summaries, EOS has no no-summary on an OSPFv3 area: remove it, or remove ipv6 from address_families",
        "routing.ospf.areas.0.0.0.1.stub_default_cost 70000, EOS takes 1 to 65535: write a cost in that range",
        "routing.ospf.areas.0.0.0.1.ranges[0].cost 0, EOS takes 1 to 65535: write a cost in that range, or remove it to announce the largest cost of the area's networks",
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
            "100g-1": { metric: 30, network: "point-to-point", bfd: true },
            "100g-2": { metric: 10 },
        },
    },
});

test("IS-IS prints its NET, the overload bit, one block for each family, and IPv6's own topology", () => {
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

test("an IS-IS level other than both is named, and a router on both levels prints none", () => {
    const level2 = withRouting({ isis: { ...isis.routing!.isis!, level_capability: "level-2", overload_bit: undefined } });
    expect(EosIgp.lines(level2)[2]).toBe("   is-type level-2");
    expect(EosIgp.lines(isis)).not.toContain("   is-type level-1-2");
});

test("an IS-IS interface joins the instance, signs hellos at the level of its key, and keeps a metric of 10 unwritten", () => {
    expect(EosIgp.interfaceLines(isis, "100g-1")).toEqual([
        "isis enable circuit",
        "isis metric 30",
        "isis ipv6 metric 30",
        "isis network point-to-point",
        "isis bfd",
        "isis authentication mode md5 level-2",
        "isis authentication key 0 <secret:ISIS_L2_KEY> level-2",
    ]);
    expect(EosIgp.interfaceLines(isis, "100g-2").slice(0, 2)).toEqual(["isis enable circuit", "isis authentication mode md5 level-2"]);
});

test("a key on each level shares one mode line, as EOS prints it", () => {
    const both = withRouting({
        isis: {
            ...isis.routing!.isis!,
            levels: {
                1: { authentication: { algorithm: "hmac-md5", key: { secret: "ISIS_L1_KEY" } } },
                2: { authentication: { algorithm: "hmac-md5", key: ISIS_KEY } },
            },
        },
    });

    expect(EosIgp.interfaceLines(both, "100g-2")).toEqual([
        "isis enable circuit",
        "isis authentication mode md5",
        "isis authentication key 0 <secret:ISIS_L1_KEY> level-1",
        "isis authentication key 0 <secret:ISIS_L2_KEY> level-2",
    ]);
});

test("a passive IS-IS interface sends no hello, so it takes no key and no BFD", () => {
    expect(EosIgp.interfaceLines(isis, "lo0")).toEqual(["isis enable circuit", "isis passive"]);
});

test("one IS-IS key for every level signs without a level, and IPv6 has no metric of its own without a topology", () => {
    const shared = withRouting({
        isis: {
            net: "49.0001.0102.5500.1001.00",
            level_capability: "level-1-2",
            address_families: ["ipv4", "ipv6"],
            authentication: { algorithm: "hmac-md5", key: ISIS_KEY },
            interfaces: { "100g-1": { metric: 30 } },
        },
    });

    expect(EosIgp.lines(shared)).toContain("   authentication key 0 <secret:ISIS_L2_KEY>");
    expect(EosIgp.interfaceLines(shared, "100g-1")).toEqual([
        "isis enable circuit",
        "isis metric 30",
        "isis authentication mode md5",
        "isis authentication key 0 <secret:ISIS_L2_KEY>",
    ]);
});

test("IS-IS refuses a key EOS doesn't take, BFD without IPv4, and a port that switches", () => {
    const rejected = withRouting({
        isis: {
            net: "49.0001.0102.5500.1001.00",
            level_capability: "level-1-2",
            address_families: ["ipv6"],
            authentication: { algorithm: "hmac-sha-256", key_id: 1, key: ISIS_KEY },
            interfaces: { "100g-1": { bfd: true }, "100g-3": {} },
        },
    });

    expect(EosIgp.refused(rejected)).toEqual([
        "routing.isis.authentication.algorithm hmac-sha-256, EOS's manual signs IS-IS with md5 or text keys only: write hmac-md5",
        "routing.isis.interfaces.100g-1.bfd, EOS runs BFD for IS-IS IPv4 routes only: remove bfd, or add ipv4 to address_families",
        "routing.isis.interfaces.100g-3, 100g-3 switches, and a protocol runs on a routed port, a LAG, or a VLAN interface: remove its VLANs, or write the VLAN interface",
    ]);
});

test("OSPF and IS-IS on a GRE tunnel are refused, as no switch has printed them on a Tunnel interface", () => {
    const tunneled = {
        ...core,
        interfaces: {
            ...core.interfaces,
            gre: { "novaram-office": { addresses: ["198.51.100.9/30"], local_address: "198.51.100.1", remote_address: "203.0.113.20" } },
        },
        routing: {
            router_id: "192.0.2.1",
            ospf: { areas: { "0.0.0.0": { interfaces: { "novaram-office": { cost: 20 } } } } },
            isis: {
                net: "49.0001.0102.5500.1001.00",
                level_capability: "level-2",
                address_families: ["ipv4"],
                interfaces: { "novaram-office": {} },
            },
        },
    } as Device;
    const reason =
        "novaram-office is a GRE tunnel, where OSPF and IS-IS are not built on EOS yet: remove novaram-office here, and route through the tunnel with routing.static_routes";

    expect(EosIgp.refused(tunneled)).toEqual([
        `routing.ospf.areas.0.0.0.0.interfaces.novaram-office, ${reason}`,
        `routing.isis.interfaces.novaram-office, ${reason}`,
    ]);
});

test("OSPF and IS-IS on a VXLAN segment are refused, as the segment bridges a VLAN", () => {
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
        "routing.ospf.areas.0.0.0.0.interfaces.servers-segment, servers-segment is a VXLAN segment, which bridges a VLAN and routes nothing on EOS: write the VLAN interface of its access_vlan",
    ]);
});

test("BFD's timers are one default for the device, and one for its multihop sessions, and nothing at EOS's own", () => {
    const bfd = withRouting({ bfd: { interval: 100, multiplier: 5 } });

    expect(EosIgp.lines(bfd)).toEqual([
        "router bfd",
        "   interval 100 min-rx 100 multiplier 5 default",
        "   multihop interval 100 min-rx 100 multiplier 5",
    ]);
    expect(EosIgp.lines(withRouting({ bfd: { interval: 300, multiplier: 3 } }))).toEqual([]);
    expect(EosIgp.refused(withRouting({ bfd: { interval: 20, multiplier: 2 } }))).toEqual([
        "routing.bfd.interval 20, EOS takes 50 to 60000 milliseconds: write one in that range",
        "routing.bfd.multiplier 2, EOS takes 3 to 50: write one in that range",
    ]);
});

test("a router ID needs a protocol to take it", () => {
    expect(EosIgp.refused(withRouting({ router_id: "192.0.2.1" }))).toEqual([
        "routing.router_id 192.0.2.1, EOS takes a router ID inside OSPF or BGP, and this device runs neither: remove it",
    ]);
});

test("a device with no routing has no block and no setting on its ports", () => {
    expect(EosIgp.lines(core)).toEqual([]);
    expect(EosIgp.interfaceLines(core, "100g-1")).toEqual([]);
    expect(EosIgp.refused(core)).toEqual([]);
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
test("every key EosIgp renders is a key of the language", () => {
    const unknown = EosIgp.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
