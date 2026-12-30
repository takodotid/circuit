import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("raisecom-ros");
const coreSwitch = Fixtures.device("platforms--example-core-switch");
const options = { secrets: false, rollback: 0 };
const sent = (desired: string, current: string) => platform.plan(desired, current, options).steps.flatMap((step) => step.send);

const blocks = (config: string, headers: readonly string[]) =>
    config
        .split("!\n")
        .map((block) => block.trimStart())
        .filter((block) => headers.some((header) => block.startsWith(header)))
        .map((block) => `${block}!\n`)
        .join("");

const routed: Device = {
    ...coreSwitch,
    switching: { ...coreSwitch.switching, vlans: { ...coreSwitch.switching?.vlans, test: { id: 3999 } } },
    interfaces: {
        ...coreSwitch.interfaces,
        ethernet: { ...coreSwitch.interfaces?.ethernet, "10g-24": { description: "circuit test", addresses: ["198.51.100.1/30"] } },
        vlan_interface: { ...coreSwitch.interfaces?.vlan_interface, test: { vlan: "test", addresses: ["192.0.2.129/25"] } },
        loopback: { main: { addresses: ["203.0.113.1/32"] } },
    },
    routing: {
        ...coreSwitch.routing,
        static_routes: [
            ...(coreSwitch.routing?.static_routes ?? []),
            { prefix: "203.0.113.128/25", next_hop: "198.51.100.2", interface: "10g-24" },
            { prefix: "203.0.113.64/26", next_hop: "192.0.2.130", interface: "test" },
        ],
    },
} as Device;

const PRINTED = `interface loopback 1
ip address 203.0.113.1 255.255.255.255
!
interface tengigabitethernet 1/3/24
description circuit test
ip address 198.51.100.1 255.255.255.252
!
interface vlan 3999
ip address 192.0.2.129 255.255.255.128
!
`;

test("the configuration of a routed port, a loopback, and a route through an interface agrees with the output of the switch", () => {
    const rendered = platform.render(routed);
    expect(platform.unsupported(routed)).toEqual([]);

    const headers = ["interface loopback", "interface tengigabitethernet 1/3/24", "interface vlan 3999"];
    expect(sent(blocks(rendered, headers), PRINTED)).toEqual([]);
    expect(rendered).toContain("ip route 203.0.113.128 255.255.255.128 198.51.100.2 tengigabitethernet 1/3/24\n");
    expect(rendered).toContain("ip route 203.0.113.64 255.255.255.192 192.0.2.130 vlan 3999\n");
    expect(sent(rendered, rendered.replace(/^(ip route .*)$/gm, "$1 "))).toEqual([]);
});

test("a switched port becomes routed before it gets an address, and the routes are after the interfaces", () => {
    const current = platform
        .render(coreSwitch)
        .replace("interface tengigabitethernet 1/3/24\nshutdown\n", "interface tengigabitethernet 1/3/24\nportswitch\nshutdown\n");
    const steps = sent(platform.render(routed), current);

    expect(
        steps.slice(steps.indexOf("interface tengigabitethernet 1/3/24"), steps.indexOf("interface tengigabitethernet 1/3/24") + 6)
    ).toEqual([
        "interface tengigabitethernet 1/3/24",
        "no shutdown",
        "no portswitch",
        "description circuit test",
        "ip address 198.51.100.1 255.255.255.252",
        "exit",
    ]);
    expect(steps.indexOf("ip route 203.0.113.64 255.255.255.192 192.0.2.130 vlan 3999")).toBeGreaterThan(
        steps.indexOf("interface vlan 3999")
    );
});

test("the command that removes an address contains no mask, and the command that removes a route contains its interface", () => {
    const printed = platform.render(routed).replace(/^(ip route .*)$/gm, "$1 ");
    const steps = sent(platform.render(coreSwitch), printed);

    expect(steps).toContain("no ip route 203.0.113.128 255.255.255.128 198.51.100.2 tengigabitethernet 1/3/24");
    expect(steps).toContain("no ip route 203.0.113.64 255.255.255.192 192.0.2.130 vlan 3999");
    expect(steps.slice(steps.indexOf("interface tengigabitethernet 1/3/24"))).toEqual(
        expect.arrayContaining(["no ip address 198.51.100.1", "no description", "shutdown"])
    );
    expect(steps).toContain("no interface loopback 1");
});

const inVrf: Device = {
    ...routed,
    interfaces: {
        ...routed.interfaces,
        ethernet: {
            ...routed.interfaces?.ethernet,
            "10g-24": { description: "circuit test", vrf: "test", addresses: ["198.51.100.1/30"] },
        },
        vlan_interface: {
            ...routed.interfaces?.vlan_interface,
            test: { vlan: "test", vrf: "test", addresses: ["192.0.2.129/25"] },
        },
        loopback: { main: { vrf: "test", addresses: ["203.0.113.1/32"] } },
    },
    routing: {
        ...routed.routing,
        vrfs: { test: {} },
        static_routes: [
            ...(coreSwitch.routing?.static_routes ?? []),
            { prefix: "203.0.113.64/26", next_hop: "192.0.2.130", interface: "test", vrf: "test" },
            { prefix: "203.0.113.128/25", next_hop: "198.51.100.2", vrf: "test" },
        ],
    },
} as Device;

const PRINTED_IN_VRF = `ip vrf test
!
interface loopback 1
ip vrf forwarding test
ip address 203.0.113.1 255.255.255.255
!
interface tengigabitethernet 1/3/24
ip vrf forwarding test
description circuit test
ip address 198.51.100.1 255.255.255.252
!
interface vlan 3999
ip vrf forwarding test
ip address 192.0.2.129 255.255.255.128
!
`;

test("a VRF has its block, and its interfaces and routes contain its name", () => {
    const rendered = platform.render(inVrf);
    expect(platform.unsupported(inVrf)).toEqual([]);

    const headers = ["ip vrf", "interface loopback", "interface tengigabitethernet 1/3/24", "interface vlan 3999"];
    expect(sent(blocks(rendered, headers), PRINTED_IN_VRF)).toEqual([]);
    expect(rendered).toContain("ip route vrf test 203.0.113.64 255.255.255.192 192.0.2.130 vlan 3999\n");
    expect(rendered).toContain("ip route vrf test 203.0.113.128 255.255.255.128 198.51.100.2\n");
});

test("an interface with a new VRF gets its IP settings again, and Circuit removes a VRF after its interfaces", () => {
    const out = { ...inVrf, interfaces: { ...inVrf.interfaces, loopback: { main: { addresses: ["203.0.113.1/32"] } } } } as Device;
    expect(sent(platform.render(out), platform.render(inVrf))).toEqual([
        "interface loopback 1",
        "no ip vrf forwarding",
        "ip address 203.0.113.1 255.255.255.255",
        "exit",
    ]);

    const steps = sent(platform.render(coreSwitch), platform.render(inVrf));
    expect(steps.at(-1)).toBe("no ip vrf test");
    expect(steps).toContain("no ip route vrf test 203.0.113.64 255.255.255.192 192.0.2.130 vlan 3999");
});

test("Circuit rejects a description of a VRF", () => {
    const described = { ...inVrf, routing: { ...inVrf.routing, vrfs: { test: { description: "lab" } } } } as Device;
    expect(platform.unsupported(described)).toEqual([
        "routing.vrfs.test.description: The switch has no description for a VRF. Remove description.",
    ]);
});

const checked: Device = {
    ...routed,
    interfaces: {
        ...routed.interfaces,
        ethernet: {
            ...routed.interfaces?.ethernet,
            "10g-24": { description: "circuit test", addresses: ["198.51.100.1/30"], urpf: { ipv4: "loose" } },
        },
        vlan_interface: {
            ...routed.interfaces?.vlan_interface,
            test: { vlan: "test", addresses: ["192.0.2.129/25"], urpf: { ipv4: "strict" } },
        },
    },
} as Device;

const PRINTED_URPF = `interface tengigabitethernet 1/3/24
description circuit test
ip address 198.51.100.1 255.255.255.252
ip urpf loose
!
interface vlan 3999
ip address 192.0.2.129 255.255.255.128
ip urpf strict
!
`;

test("uRPF is for IPv4 on a routed port and a VLAN interface, and Circuit removes it with its keyword", () => {
    expect(platform.unsupported(checked)).toEqual([]);
    expect(platform.experimental!(checked)).toEqual(["interfaces.ethernet.10g-24.urpf.ipv4", "interfaces.vlan_interface.test.urpf.ipv4"]);
    const headers = ["interface tengigabitethernet 1/3/24", "interface vlan 3999"];
    expect(sent(blocks(platform.render(checked), headers), PRINTED_URPF)).toEqual([]);
    expect(sent(blocks(platform.render(routed), headers), PRINTED_URPF)).toEqual([
        "interface vlan 3999",
        "no ip urpf",
        "exit",
        "interface tengigabitethernet 1/3/24",
        "no ip urpf",
        "exit",
    ]);

    const ipv6 = structuredClone(checked);
    ipv6.interfaces!.vlan_interface!.test!.urpf = { ipv6: "strict" };
    ipv6.interfaces!.lag = { uplink: { trunk_vlans: ["test"], urpf: { ipv4: "loose" } } };
    expect(platform.unsupported(ipv6)).toEqual([
        "interfaces.lag.uplink.urpf: A LAG on this platform only switches. Remove urpf.",
        "interfaces.vlan_interface.test.urpf.ipv6: This platform checks only IPv4. Remove ipv6.",
    ]);
});

const withOspf: Device = {
    ...routed,
    switching: { ...routed.switching, vlans: { ...routed.switching?.vlans, test2: { id: 3998 } } },
    interfaces: {
        ...routed.interfaces,
        ethernet: {
            ...routed.interfaces?.ethernet,
            "10g-24": { description: "circuit test", addresses: ["198.51.100.1/30"], urpf: { ipv4: "loose" } },
        },
        vlan_interface: {
            ...routed.interfaces?.vlan_interface,
            test: { vlan: "test", addresses: ["192.0.2.129/25"], urpf: { ipv4: "strict" } },
            test2: { vlan: "test2", addresses: ["198.51.100.9/30"] },
        },
    },
    routing: {
        ...routed.routing,
        router_id: "203.0.113.1",
        ospf: {
            areas: {
                "0.0.0.0": {
                    interfaces: {
                        "10g-24": { network: "point-to-point", hello_interval: 5, dead_interval: 20, cost: 100, bfd: true },
                        main: {},
                    },
                },
                "0.0.0.1": {
                    type: "nssa",
                    no_summaries: true,
                    stub_default_cost: 10,
                    ranges: [{ prefix: "192.0.2.128/25", advertise: true }],
                    interfaces: {
                        test: { network: "non-broadcast", neighbors: ["192.0.2.130"], priority: 5, hello_interval: 15, dead_interval: 60 },
                    },
                },
                "0.0.0.2": {
                    type: "stub",
                    ranges: [{ prefix: "198.51.100.8/29", advertise: false }],
                    interfaces: {
                        test2: {
                            hello_interval: 10,
                            dead_interval: 40,
                            priority: 1,
                            authentication: { algorithm: "md5", key_id: 7, key: { secret: "OSPF_KEY" } },
                        },
                    },
                },
            },
        },
    },
} as Device;

const PRINTED_OSPF = `interface tengigabitethernet 1/3/24
description circuit test
ip address 198.51.100.1 255.255.255.252
ip ospf network ptp
ip ospf hello-interval 5
ip ospf cost 100
ip ospf bfd
ip urpf loose
!
interface vlan 3998
ip address 198.51.100.9 255.255.255.252
ip ospf authentication md5
ip ospf authentication-key md5 7 0 ctestospfkey
!
interface vlan 3999
ip address 192.0.2.129 255.255.255.128
ip ospf network non-broadcast
ip ospf hello-interval 15
ip ospf priority 5
ip urpf strict
!
router ospf 1 router-id 203.0.113.1
 neighbor 192.0.2.130
 area 0.0.0.1 nssa no-summary
 area 0.0.0.2 stub
 area 0.0.0.1 default-cost 10
 network 192.0.2.128 0.0.0.127 area 0.0.0.1
 network 198.51.100.0 0.0.0.3 area 0.0.0.0
 network 198.51.100.8 0.0.0.3 area 0.0.0.2
 network 203.0.113.1 0.0.0.0 area 0.0.0.0
 area 0.0.0.1 range 192.0.2.128 255.255.255.128
 area 0.0.0.2 range 198.51.100.8 255.255.255.248 not-advertise
!
`;

test("the configuration of OSPF and uRPF agrees with the output of the switch", () => {
    const rendered = platform.render(withOspf);
    expect(platform.unsupported(withOspf)).toEqual([]);

    const read = platform.scrubOutput!(PRINTED_OSPF);
    expect(read).toContain("ip ospf authentication-key md5 7 0 <redacted>\n");
    expect(read).not.toContain("ctestospfkey");

    const headers = ["interface tengigabitethernet 1/3/24", "interface vlan 3998", "interface vlan 3999", "router ospf"];
    expect(sent(blocks(rendered, headers), read)).toEqual([]);
    expect(blocks(rendered, ["interface vlan 3998"])).not.toContain("interval");

    expect(platform.experimental!(withOspf)).toEqual([
        "interfaces.ethernet.10g-24.urpf.ipv4",
        "interfaces.vlan_interface.test.urpf.ipv4",
        "routing.ospf.areas.0.0.0.0.interfaces.10g-24.hello_interval",
        "routing.ospf.areas.0.0.0.0.interfaces.10g-24.dead_interval",
        "routing.ospf.areas.0.0.0.1.type",
        "routing.ospf.areas.0.0.0.1.no_summaries",
        "routing.ospf.areas.0.0.0.1.stub_default_cost",
        "routing.ospf.areas.0.0.0.1.ranges",
        "routing.ospf.areas.0.0.0.1.interfaces.test.hello_interval",
        "routing.ospf.areas.0.0.0.1.interfaces.test.dead_interval",
        "routing.ospf.areas.0.0.0.1.interfaces.test.priority",
        "routing.ospf.areas.0.0.0.1.interfaces.test.neighbors",
        "routing.ospf.areas.0.0.0.1.interfaces.test.network",
        "routing.ospf.areas.0.0.0.2.type",
        "routing.ospf.areas.0.0.0.2.ranges",
        "routing.ospf.areas.0.0.0.2.interfaces.test2.hello_interval",
        "routing.ospf.areas.0.0.0.2.interfaces.test2.dead_interval",
        "routing.ospf.areas.0.0.0.2.interfaces.test2.priority",
        "routing.ospf.areas.0.0.0.2.interfaces.test2.authentication",
    ]);
});

test("Circuit rejects OSPF in a VRF, because the switch started again after the removal of one", () => {
    const inVrfOspf = structuredClone(withOspf);
    inVrfOspf.routing!.ospf!.vrf = "test";

    expect(platform.unsupported(inVrfOspf)).toContain(
        "routing.ospf.vrf: Circuit does not build OSPF in a VRF on Raisecom ROS. A RAX721 restarted some minutes after the removal of one, and the cause is not known. Remove vrf."
    );
});

test("Circuit sends the timers of the link again after a new OSPF network type", () => {
    const changed = structuredClone(withOspf);
    changed.routing!.ospf!.areas["0.0.0.1"]!.interfaces.test = { hello_interval: 15, dead_interval: 60 };

    expect(
        sent(blocks(platform.render(changed), ["interface vlan 3999"]), blocks(platform.render(withOspf), ["interface vlan 3999"]))
    ).toEqual(["interface vlan 3999", "no ip ospf priority", "no ip ospf network", "ip ospf hello-interval 15", "exit"]);
});

test("Circuit rejects the OSPF and uRPF values that the switch does not accept", () => {
    const astray = structuredClone(withOspf);
    const areas = astray.routing!.ospf!.areas;
    areas["0.0.0.0"]!.interfaces.main = { passive: true };
    areas["0.0.0.0"]!.interfaces["10g-24"] = { network: "point-to-multipoint" };
    areas["0.0.0.2"]!.interfaces.test2 = { authentication: { algorithm: "hmac-sha-256", key_id: 0, key: { secret: "OSPF_KEY" } } };
    astray.interfaces!.vlan_interface!.test = { vlan: "test", addresses: ["192.0.2.129/25"], urpf: { ipv6: "strict" } };

    expect(platform.unsupported(astray)).toEqual([
        "interfaces.vlan_interface.test.urpf.ipv6: This platform checks only IPv4. Remove ipv6.",
        "routing.ospf.areas.0.0.0.0.interfaces.10g-24.network point-to-multipoint: The switch does not have this network type. Write a different type.",
        "routing.ospf.areas.0.0.0.0.interfaces.main: A loopback makes no adjacency and accepts no OSPF setting on this platform. Write {}.",
        "routing.ospf.areas.0.0.0.2.interfaces.test2.authentication.algorithm hmac-sha-256: The switch signs OSPF only with MD5. Write algorithm md5.",
        "routing.ospf.areas.0.0.0.2.interfaces.test2.authentication.key_id 0: The switch accepts 1 to 255. Write a value in this range.",
    ]);
});

test("Circuit rejects the routed port, loopback, and route values that the switch does not accept", () => {
    const astray = {
        ...routed,
        interfaces: {
            ...routed.interfaces,
            ethernet: {
                ...routed.interfaces?.ethernet,
                "10g-24": { addresses: ["198.51.100.1/30", "2001:db8::1/64"], stp: false },
            },
            lag: { uplink: { trunk_vlans: ["test"] } },
            loopback: { main: { description: "router ID", addresses: ["203.0.113.1/32"] } },
        },
        routing: { ...routed.routing, static_routes: [{ prefix: "203.0.113.0/24", next_hop: "192.0.2.130", interface: "uplink" }] },
    } as Device;

    expect(platform.unsupported(astray)).toEqual([
        "interfaces.ethernet.10g-24.addresses 2001:db8::1/64: Circuit writes only IPv4 addresses on Raisecom ROS. Remove this address.",
        "interfaces.ethernet.10g-24.stp on a routed port: Circuit tested this only on switched ports. Remove stp.",
        "interfaces.loopback.main.description: A loopback on this platform does not have this. Remove description.",
        "routing.static_routes 203.0.113.0/24 interface uplink: A route on this platform goes through a routed port or a VLAN interface. Write one of them.",
    ]);
});

test("Circuit sends exit after an empty VRF block, and removes an OSPF key with its ID", () => {
    expect(sent("ip vrf test\n!\n", "")).toEqual(["ip vrf test", "exit"]);

    const key = "interface vlan 3998\nip ospf authentication-key md5 7 0 <secret:OSPF_KEY>\n!\n";
    expect(sent("interface vlan 3998\n!\n", key)).toContain("no ip ospf authentication-key md5 7");
});

test("Circuit rejects an IPv6 route, a blackhole route with a next hop, and more than 1024 loopbacks", () => {
    const loopback = Object.fromEntries(Array.from({ length: 1025 }, (_, index) => [`lo-${index + 1}`, {}]));
    const astray = {
        ...routed,
        interfaces: { ...routed.interfaces, loopback },
        routing: {
            static_routes: [
                { prefix: "2001:db8::/32", next_hop: "2001:db8::1" },
                { prefix: "203.0.113.0/24", blackhole: true, next_hop: "192.0.2.130" },
            ],
        },
    } as Device;

    expect(platform.unsupported(astray)).toEqual([
        "interfaces.loopback.lo-1025: The switch accepts a maximum of 1024 loopbacks. Remove this loopback.",
        "routing.static_routes 2001:db8::/32: A static route on this platform has only an IPv4 next_hop or blackhole. Write one of them, or remove this route.",
        "routing.static_routes 203.0.113.0/24 blackhole with next_hop, interface, or bfd: A blackhole route drops all its packets. Remove blackhole or the other fields.",
    ]);
});

test("Circuit writes the dead interval of OSPF only if it is not four hello intervals", () => {
    const withDead = (dead_interval: number) => {
        const device = structuredClone(withOspf);
        device.routing!.ospf!.areas["0.0.0.2"]!.interfaces.test2 = { hello_interval: 15, dead_interval };
        return platform.render(device);
    };

    expect(withDead(45)).toContain("ip ospf hello-interval 15\nip ospf dead-interval 45\n");
    expect(withDead(60)).not.toContain("ip ospf dead-interval 60");
});
