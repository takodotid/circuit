import { expect, test } from "bun:test";
import type { Device, Ospf, OspfInterface } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const key = { secret: "OSPF_KEY" };

function withOspf(fixture: string, ospf: Ospf): Device {
    const device = Fixtures.device(fixture);
    return { ...device, routing: { ...device.routing, ospf } };
}

const abr = (backbone: string, other: string, algorithm: "md5" | "hmac-sha-256" = "md5"): Ospf => ({
    areas: {
        "0.0.0.0": { interfaces: { [backbone]: { hello_interval: 5, dead_interval: 20, authentication: { algorithm, key_id: 7, key } } } },
        "0.0.0.10": { type: "nssa", no_summaries: true, stub_default_cost: 15, interfaces: { [other]: { passive: true } } },
    },
});

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

const ROUTEROS_PRINTED = `/routing ospf instance
add name=ospf-v2 router-id=192.0.2.255
/routing ospf area
add instance=ospf-v2 name=ospf-v2-0.0.0.0
add area-id=0.0.0.10 default-cost=15 instance=ospf-v2 name=ospf-v2-0.0.0.10 no-summaries type=nssa
/routing ospf interface-template
add area=ospf-v2-0.0.0.0 auth=sha256 auth-id=7 dead-interval=20s hello-interval=5s interfaces=uplink
add area=ospf-v2-0.0.0.10 interfaces=management passive`;

const routerosOspf = (render: string) => render.replace(/\/routing ospf instance\n[\s\S]*?(?=\n\/(?!routing ospf))/, ROUTEROS_PRINTED);

test("RouterOS writes the area type and the timers and key of the template, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const desired = routeros.render(withOspf("platforms--example-router", abr("uplink", "management", "hmac-sha-256")));

    expect(desired).toContain("add no-summaries area-id=0.0.0.10 default-cost=15 instance=ospf-v2 name=ospf-v2-0.0.0.10 type=nssa");
    expect(desired).toContain('auth=sha256 auth-id=7 auth-key="<secret:OSPF_KEY>" dead-interval=20s hello-interval=5s interfaces=uplink');
    expect(routeros.plan(desired, routerosOspf(desired), options).steps).toEqual([]);
});

test("RouterOS changes a flag, unsets a default cost before the area gets the default type, and sends the key with a new auth", () => {
    const routeros = Platforms.get("routeros");
    const ospf: Ospf = {
        areas: {
            "0.0.0.0": { interfaces: { uplink: {} } },
            "0.0.0.10": { interfaces: { management: { authentication: { algorithm: "md5", key_id: 3, key } } } },
        },
    };
    const desired = routeros.render(withOspf("platforms--example-router", ospf));

    expect(sent("routeros", desired, routerosOspf(desired))).toEqual([
        "/routing ospf area unset [ find name=ospf-v2-0.0.0.10 ] default-cost",
        "/routing ospf area set [ find name=ospf-v2-0.0.0.10 ] !no-summaries type=default",
        "/routing ospf interface-template unset [ find area=ospf-v2-0.0.0.0 and interfaces=uplink ] auth",
        "/routing ospf interface-template unset [ find area=ospf-v2-0.0.0.0 and interfaces=uplink ] auth-id",
        "/routing ospf interface-template set [ find area=ospf-v2-0.0.0.0 and interfaces=uplink ] dead-interval=40s hello-interval=10s",
        '/routing ospf interface-template set [ find area=ospf-v2-0.0.0.10 and interfaces=management ] !passive auth=md5 auth-id=3 auth-key="<secret:OSPF_KEY>"',
    ]);
});

test("Junos writes the area type and the timers and key of the interface, and the plan against the printed config is empty", () => {
    const junos = Platforms.get("junos");
    const device = withOspf("platforms--example-aggregation-switch", abr("sfp-47", "loopback"));
    const desired = junos.render(device);

    for (const statement of [
        "set protocols ospf area 0.0.0.0 interface xe-0/0/47.0 hello-interval 5",
        "set protocols ospf area 0.0.0.0 interface xe-0/0/47.0 dead-interval 20",
        "set protocols ospf area 0.0.0.0 interface xe-0/0/47.0 authentication md5 7 key <secret:OSPF_KEY>",
        "set protocols ospf area 0.0.0.10 nssa no-summaries",
        "set protocols ospf area 0.0.0.10 nssa default-lsa default-metric 15",
    ])
        expect(desired).toContain(statement);

    const printed = desired
        .replace("key <secret:OSPF_KEY>", 'key "$9$DniP59Apu1Rk.Qn9A0OdbwYaZk"')
        .replace("set protocols ospf area 0.0.0.10 nssa\n", "");
    expect(junos.plan(desired, printed, options).steps).toEqual([]);

    const stub: Ospf = { areas: { "0.0.0.10": { type: "stub", stub_default_cost: 20, interfaces: { loopback: { passive: true } } } } };
    const changed = junos.render(withOspf("platforms--example-aggregation-switch", stub));
    expect(sent("junos", changed, printed)).toEqual(
        expect.arrayContaining(["delete protocols ospf area 0.0.0.10 nssa", "set protocols ospf area 0.0.0.10 stub default-metric 20"])
    );
});

test("Junos and FortiOS reject HMAC-SHA, and FortiOS and VRP reject a key ID of 0", () => {
    const sha = (fixture: string, backbone: string, other: string) => withOspf(fixture, abr(backbone, other, "hmac-sha-256"));

    expect(Platforms.get("junos").unsupported(sha("platforms--example-aggregation-switch", "sfp-47", "loopback"))).toContain(
        "routing.ospf.areas.0.0.0.0.interfaces.sfp-47.authentication.algorithm hmac-sha-256: Junos 21 signs OSPF only with md5. Write md5."
    );
    expect(Platforms.get("fortios").unsupported(sha("platforms--example-firewall", "management", "loopback"))).toContain(
        "routing.ospf.areas.0.0.0.0.interfaces.management.authentication.algorithm hmac-sha-256: FortiOS 6.2 has only md5 for OSPF. Write md5."
    );

    const zero: Ospf = { areas: { "0.0.0.0": { interfaces: { management: { authentication: { algorithm: "md5", key_id: 0, key } } } } } };
    expect(Platforms.get("fortios").unsupported(withOspf("platforms--example-firewall", zero))).toContain(
        "routing.ospf.areas.0.0.0.0.interfaces.management.authentication.key_id 0: The first key ID on FortiOS is 1. Write a different key ID."
    );
    expect(Platforms.get("vrp").unsupported(withOspf("platforms--example-switch", zero))).toContain(
        "routing.ospf.areas.0.0.0.0.interfaces.management.authentication.key_id 0: The switch numbers keys from 1. Write a different number."
    );
});

test("FortiOS announces the default route of an NSSA as a type-7 LSA, and the plan against the printed config is empty", () => {
    const fortios = Platforms.get("fortios");
    const nssa: Ospf = {
        areas: {
            "0.0.0.0": {
                interfaces: { management: { hello_interval: 5, dead_interval: 20, authentication: { algorithm: "md5", key_id: 7, key } } },
            },
            "0.0.0.10": { type: "nssa", stub_default_cost: 15, interfaces: { loopback: { passive: true } } },
        },
    };
    const section = /^config router ospf\n[\s\S]*?^end\n/m;
    const desired = fortios.render(withOspf("platforms--example-firewall", nssa)).match(section)![0];

    const printed = `config router ospf
    set router-id 198.51.100.255
    config area
        edit 0.0.0.0
        next
        edit 0.0.0.10
            set type nssa
            set nssa-default-information-originate always
            set nssa-default-information-originate-metric 15
        next
    end
    config ospf-interface
        edit "management"
            set interface "management"
            set authentication md5
            set dead-interval 20
            set hello-interval 5
            config md5-keys
                edit 7
                    set key-string ENC 1lddpZHv29p/0fNXvRQ46VKF1dS8kpujvZI9h5Eyy4HOqVN4
                next
            end
        next
    end
${desired.slice(desired.indexOf("    config network"), desired.lastIndexOf("end"))}    set passive-interface "loopback"
end
`;
    expect(sent("fortios", desired, printed)).toEqual([]);
});

test("VRP and Raisecom ROS write the new OSPF settings only with `--experimental`", () => {
    const vrp = Platforms.get("vrp");
    const device = withOspf("platforms--example-switch", {
        areas: {
            "0.0.0.0": { interfaces: { management: { hello_interval: 5, authentication: { algorithm: "hmac-sha-256", key_id: 7, key } } } },
            "0.0.0.10": { type: "nssa", stub_default_cost: 15, interfaces: {} },
        },
    });
    const desired = vrp.render(device);

    expect(desired).toContain(" ospf authentication-mode hmac-sha256 7 cipher <secret:OSPF_KEY>");
    expect(desired).toContain(" area 0.0.0.10\n  nssa default-route-advertise\n  default-cost 15");
    expect(vrp.experimental!(device)).toEqual([
        "routing.ospf.areas.0.0.0.0.interfaces.management.hello_interval",
        "routing.ospf.areas.0.0.0.0.interfaces.management.authentication",
        "routing.ospf.areas.0.0.0.10.type",
        "routing.ospf.areas.0.0.0.10.stub_default_cost",
    ]);

    const raisecom = withOspf("platforms--example-core-switch", {
        areas: { "0.0.0.10": { type: "stub", interfaces: { management: { dead_interval: 60 } } } },
    });
    expect(
        Platforms.get("raisecom-ros")
            .unsupported(raisecom)
            .filter((field) => field.includes("ospf"))
    ).toEqual([]);
    expect(Platforms.get("raisecom-ros").render(raisecom)).toContain("\narea 0.0.0.10 stub\n");
    expect(Platforms.get("raisecom-ros").experimental!(raisecom)).toEqual([
        "routing.ospf.areas.0.0.0.10.type",
        "routing.ospf.areas.0.0.0.10.interfaces.management.dead_interval",
    ]);
});

const designed: Ospf = {
    areas: {
        "0.0.0.0": {
            interfaces: {
                uplink: { network: "point-to-multipoint", neighbors: ["203.0.113.1"] },
                "mgmt-1": { network: "non-broadcast", priority: 0, neighbors: ["198.51.100.1"] },
            },
        },
        "0.0.0.1": {
            ranges: [
                { prefix: "198.51.100.64/26", advertise: true },
                { prefix: "192.0.2.0/24", advertise: false },
            ],
            interfaces: { servers: { priority: 200 }, management: { passive: true } },
        },
    },
};

const DESIGNED_PRINTED = `/routing ospf area range
add area=ospf-v2-0.0.0.1 prefix=198.51.100.64/26
add advertise=no area=ospf-v2-0.0.0.1 prefix=192.0.2.0/24
/routing ospf interface-template
add area=ospf-v2-0.0.0.0 interfaces=uplink type=ptmp
add area=ospf-v2-0.0.0.0 interfaces=ether1 priority=0 type=nbma
add area=ospf-v2-0.0.0.1 interfaces=servers priority=200
add area=ospf-v2-0.0.0.1 interfaces=management passive
/routing ospf static-neighbor
add address=203.0.113.1%uplink area=ospf-v2-0.0.0.0
add address=198.51.100.1%ether1 area=ospf-v2-0.0.0.0`;

const designedPrinted = () =>
    Platforms.get("routeros")
        .render(withOspf("platforms--example-router", designed))
        .replace(/\/routing ospf area range\n[\s\S]*?(?=\n\/(?!routing ospf))/, DESIGNED_PRINTED);

test("RouterOS writes ranges, priorities, and point-to-multipoint and NBMA links with their neighbors, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const desired = routeros.render(withOspf("platforms--example-router", designed));

    for (const line of [
        "add advertise=yes area=ospf-v2-0.0.0.1 prefix=198.51.100.64/26",
        "add advertise=no area=ospf-v2-0.0.0.1 prefix=192.0.2.0/24",
        "add area=ospf-v2-0.0.0.0 interfaces=uplink type=ptmp",
        "add area=ospf-v2-0.0.0.0 interfaces=ether1 priority=0 type=nbma",
        "add area=ospf-v2-0.0.0.1 interfaces=servers priority=200",
        'add address="198.51.100.1%ether1" area=ospf-v2-0.0.0.0',
    ])
        expect(desired).toContain(line);

    expect(routeros.plan(desired, designedPrinted(), options).steps).toEqual([]);
});

test("RouterOS sets the default advertise, priority, and type because it rejects unset for them, and it removes a static neighbor", () => {
    const plain: Ospf = {
        areas: {
            "0.0.0.0": { interfaces: { uplink: {}, "mgmt-1": {} } },
            "0.0.0.1": {
                ranges: [
                    { prefix: "198.51.100.64/26", advertise: true },
                    { prefix: "192.0.2.0/24", advertise: true },
                ],
                interfaces: { servers: {}, management: { passive: true } },
            },
        },
    };
    const desired = Platforms.get("routeros").render(withOspf("platforms--example-router", plain));

    expect(sent("routeros", desired, designedPrinted())).toEqual([
        '/routing ospf area range set [ find area=ospf-v2-0.0.0.1 and prefix="192.0.2.0/24" ] advertise=yes',
        "/routing ospf interface-template set [ find area=ospf-v2-0.0.0.0 and interfaces=uplink ] type=broadcast",
        "/routing ospf interface-template set [ find area=ospf-v2-0.0.0.0 and interfaces=ether1 ] priority=128 type=broadcast",
        "/routing ospf interface-template set [ find area=ospf-v2-0.0.0.1 and interfaces=servers ] priority=128",
        '/routing ospf static-neighbor remove [ find area=ospf-v2-0.0.0.0 and address="203.0.113.1%uplink" ]',
        '/routing ospf static-neighbor remove [ find area=ospf-v2-0.0.0.0 and address="198.51.100.1%ether1" ]',
    ]);
});

test("Raisecom ROS writes ranges, priorities, and NBMA links with `--experimental`, and rejects point-to-multipoint, because it does not have it", () => {
    const found = Platforms.get("raisecom-ros").unsupported(withOspf("platforms--example-core-switch", designed));

    expect(found).toContain(
        "routing.ospf.areas.0.0.0.0.interfaces.uplink.network point-to-multipoint: The switch does not have this network type. Write a different type."
    );
    expect(found.filter((field) => /priority|non-broadcast|ranges|neighbors/.test(field))).toEqual([]);
});

const cutOff: Ospf = {
    areas: {
        "0.0.0.0": { virtual_links: [{ transit_area_id: "0.0.0.1", router_id: "192.0.2.1" }], interfaces: {} },
        "0.0.0.1": { interfaces: { uplink: { network: "point-to-point" } } },
        "0.0.0.2": {
            ranges: [{ prefix: "198.51.100.0/24", advertise: true, cost: 100 }],
            interfaces: { servers: { passive: true } },
        },
    },
};

const CUT_OFF_PRINTED = `/routing ospf instance
add name=ospf-v2 router-id=192.0.2.255
/routing ospf area
add instance=ospf-v2 name=ospf-v2-0.0.0.0
add area-id=0.0.0.1 instance=ospf-v2 name=ospf-v2-0.0.0.1
add area-id=0.0.0.2 instance=ospf-v2 name=ospf-v2-0.0.0.2
/routing ospf area range
add area=ospf-v2-0.0.0.2 cost=100 prefix=198.51.100.0/24
/routing ospf interface
add area=ospf-v2-0.0.0.0 type=virtual-link vlink-neighbor-id=192.0.2.1 vlink-transit-area=ospf-v2-0.0.0.1
/routing ospf interface-template
add area=ospf-v2-0.0.0.1 interfaces=uplink type=ptp
add area=ospf-v2-0.0.0.2 interfaces=servers passive`;

const cutOffPrinted = () =>
    Platforms.get("routeros")
        .render(withOspf("platforms--example-router", cutOff))
        .replace(/\/routing ospf instance\n[\s\S]*?(?=\n\/(?!routing ospf))/, CUT_OFF_PRINTED);

test("RouterOS writes a virtual link and the cost of a range, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const desired = routeros.render(withOspf("platforms--example-router", cutOff));

    expect(desired).toContain(
        "/routing ospf interface\nadd area=ospf-v2-0.0.0.0 type=virtual-link vlink-neighbor-id=192.0.2.1 vlink-transit-area=ospf-v2-0.0.0.1"
    );
    expect(desired).toContain("add advertise=yes area=ospf-v2-0.0.0.2 cost=100 prefix=198.51.100.0/24");
    expect(routeros.plan(desired, cutOffPrinted(), options).steps).toEqual([]);
    expect(routeros.unsupported(withOspf("platforms--example-router", cutOff)).filter((gap) => gap.startsWith("routing.ospf"))).toEqual([]);
});

test("RouterOS rejects virtual links when OSPF runs for IPv4 and IPv6", () => {
    const both: Ospf = { ...cutOff, address_families: ["ipv4", "ipv6"] };
    const gaps = Platforms.get("routeros").unsupported(withOspf("platforms--example-router", both));
    expect(gaps.filter((gap) => gap.startsWith("routing.ospf"))).toEqual([
        "routing.ospf.areas.0.0.0.0.virtual_links with OSPF for IPv4 and IPv6: If RouterOS 7.24 has an OSPFv2 and an OSPFv3 virtual link, it does not run them. Run OSPF for one family on this router.",
    ]);
});

test("RouterOS unsets the cost of a range, and removes a virtual link before its transit area", () => {
    const joined: Ospf = {
        areas: {
            "0.0.0.0": { interfaces: { uplink: { network: "point-to-point" } } },
            "0.0.0.2": { ranges: [{ prefix: "198.51.100.0/24", advertise: true }], interfaces: { servers: { passive: true } } },
        },
    };
    const desired = Platforms.get("routeros").render(withOspf("platforms--example-router", joined));

    expect(sent("routeros", desired, cutOffPrinted())).toEqual([
        '/routing ospf area range unset [ find area=ospf-v2-0.0.0.2 and prefix="198.51.100.0/24" ] cost',
        "/routing ospf interface-template add area=ospf-v2-0.0.0.0 interfaces=uplink type=ptp",
        "/routing ospf interface remove [ find area=ospf-v2-0.0.0.0 and vlink-transit-area=ospf-v2-0.0.0.1 and vlink-neighbor-id=192.0.2.1 and !dynamic ]",
        "/routing ospf interface-template remove [ find area=ospf-v2-0.0.0.1 and interfaces=uplink ]",
        "/routing ospf area remove [ find name=ospf-v2-0.0.0.1 ]",
    ]);
});

test("Raisecom ROS rejects a virtual link and the cost of a range, because ROS 6.5.2 does not have them", () => {
    expect(Platforms.get("raisecom-ros").unsupported(withOspf("platforms--example-core-switch", cutOff))).toEqual(
        expect.arrayContaining([
            "routing.ospf.areas.0.0.0.0.virtual_links: ROS 6.5.2 has no virtual link. Remove virtual_links.",
            "routing.ospf.areas.0.0.0.2.ranges[0].cost: The switch has no cost for a range. Remove cost.",
        ])
    );
});

const FORTIOS_REDISTRIBUTE = ["connected", "static", "rip", "bgp", "isis"]
    .map((source) => `    config redistribute "${source}"\n    end\n`)
    .join("");

const fortiosNbma: Ospf = {
    areas: {
        "0.0.0.0": { interfaces: { loopback: {}, uplink: { network: "non-broadcast", neighbors: ["203.0.113.9"], priority: 200 } } },
        "0.0.0.1": {
            ranges: [
                { prefix: "198.51.100.0/25", advertise: true },
                { prefix: "192.0.2.128/25", advertise: false },
            ],
            interfaces: { servers: {}, management: { cost: 300 } },
        },
    },
};

const FORTIOS_NBMA_PRINTED = `config router ospf
    set router-id 198.51.100.255
    config area
        edit 0.0.0.0
        next
        edit 0.0.0.1
            config range
                edit 1
                    set prefix 198.51.100.0 255.255.255.128
                next
                edit 2
                    set prefix 192.0.2.128 255.255.255.128
                    set advertise disable
                next
            end
        next
    end
    config ospf-interface
        edit "uplink"
            set interface "uplink"
            set priority 200
            set network-type non-broadcast
        next
        edit "management"
            set interface "management"
            set cost 300
        next
    end
    config network
        edit 1
            set prefix 198.51.100.255 255.255.255.255
        next
        edit 2
            set prefix 203.0.113.8 255.255.255.252
        next
        edit 3
            set prefix 198.51.100.32 255.255.255.224
            set area 0.0.0.1
        next
        edit 4
            set prefix 192.0.2.128 255.255.255.192
            set area 0.0.0.1
        next
        edit 5
            set prefix 192.0.2.160 255.255.255.224
            set area 0.0.0.1
        next
    end
    config neighbor
        edit 1
            set ip 203.0.113.9
        next
    end
${FORTIOS_REDISTRIBUTE}end
`;

const fortiosOspf = (ospf: Ospf) =>
    Platforms.get("fortios")
        .render(withOspf("platforms--example-firewall", ospf))
        .match(/^config router ospf6?\n[\s\S]*?^end\n/gm)!
        .join("");

const fortiosGaps = (ospf: Ospf) =>
    Platforms.get("fortios")
        .unsupported(withOspf("platforms--example-firewall", ospf))
        .filter((gap) => gap.startsWith("routing.ospf"));

test("FortiOS writes ranges, a priority, and an NBMA link with its neighbor, and the plan against the printed config is empty", () => {
    const desired = fortiosOspf(fortiosNbma);

    expect(desired).toContain(
        "            config range\n                edit 1\n                    set prefix 198.51.100.0 255.255.255.128\n"
    );
    expect(fortiosGaps(fortiosNbma)).toEqual([]);
    expect(sent("fortios", desired, FORTIOS_NBMA_PRINTED)).toEqual([]);
});

test("FortiOS changes a range, a priority, and a link type without a new entry, and deletes a neighbor and a range", () => {
    const changed: Ospf = {
        areas: {
            "0.0.0.0": { interfaces: { loopback: {}, uplink: { priority: 0 } } },
            "0.0.0.1": { ranges: [{ prefix: "192.0.2.128/25", advertise: true }], interfaces: { servers: {}, management: { cost: 300 } } },
        },
    };

    expect(sent("fortios", fortiosOspf(changed), FORTIOS_NBMA_PRINTED)).toEqual([
        "config router ospf",
        "config neighbor",
        "delete 1",
        "end",
        "config area",
        "edit 0.0.0.1",
        "config range",
        "edit 1",
        "set prefix 192.0.2.128 255.255.255.128",
        "next",
        "delete 2",
        "end",
        "next",
        "end",
        "config ospf-interface",
        'edit "uplink"',
        "unset network-type",
        "set priority 0",
        "next",
        "end",
        "end",
    ]);
});

test("FortiOS sends the hellos of a point-to-multipoint link only to its neighbors, at the cost of the link, and rejects neighbors without a cost", () => {
    const p2mp = (uplink: OspfInterface): Ospf => ({ areas: { "0.0.0.0": { interfaces: { uplink } } } });

    const unicast = fortiosOspf(p2mp({ network: "point-to-multipoint", neighbors: ["203.0.113.9"], cost: 10 }));
    expect(unicast).toContain(
        '        edit "uplink"\n            set interface "uplink"\n            set cost 10\n            set network-type point-to-multipoint-non-broadcast\n'
    );
    expect(unicast).toContain("    config neighbor\n        edit 1\n            set ip 203.0.113.9\n            set cost 10\n");
    expect(fortiosOspf(p2mp({ network: "point-to-multipoint", cost: 10 }))).toContain("set network-type point-to-multipoint\n");

    expect(fortiosGaps(p2mp({ network: "point-to-multipoint", neighbors: ["203.0.113.9"] }))).toEqual([
        "routing.ospf.areas.0.0.0.0.interfaces.uplink.neighbors on a point-to-multipoint link without cost: On such a link, FortiOS 6.2 must have a cost for each neighbor. Write cost on uplink.",
    ]);
});

const fortiosVirtual: Ospf = {
    address_families: ["ipv4", "ipv6"],
    areas: {
        "0.0.0.0": { virtual_links: [{ transit_area_id: "0.0.0.1", router_id: "192.0.2.2" }], interfaces: { loopback: {} } },
        "0.0.0.1": {
            ranges: [
                { prefix: "198.51.100.0/25", advertise: true },
                { prefix: "2001:db8:40::/47", advertise: true },
            ],
            interfaces: { uplink: { priority: 200 }, servers: {} },
        },
    },
};

const FORTIOS_VIRTUAL_PRINTED6 = `config router ospf6
    set router-id 198.51.100.255
    config area
        edit 0.0.0.0
        next
        edit 0.0.0.1
            config range
                edit 1
                    set prefix6 2001:db8:40::/47
                next
            end
            config virtual-link
                edit "192.0.2.2"
                    set peer 192.0.2.2
                next
            end
        next
    end
    config ospf6-interface
        edit "loopback"
            set interface "loopback"
        next
        edit "uplink"
            set area-id 0.0.0.1
            set interface "uplink"
            set priority 200
        next
        edit "servers"
            set area-id 0.0.0.1
            set interface "servers"
        next
    end
${FORTIOS_REDISTRIBUTE}end
`;

test("FortiOS writes a virtual link below its transit area, for OSPF and OSPFv3, and the plan against the printed config is empty", () => {
    const desired = fortiosOspf(fortiosVirtual);

    expect(desired).toContain(
        '            config virtual-link\n                edit "192.0.2.2"\n                    set peer 192.0.2.2\n'
    );
    expect(fortiosGaps(fortiosVirtual)).toEqual([]);
    expect(sent("fortios", desired, `${desired.slice(0, desired.indexOf("config router ospf6"))}${FORTIOS_VIRTUAL_PRINTED6}`)).toEqual([]);
});

test("FortiOS rejects the cost of a range, because its ranges have no setting for it", () => {
    expect(fortiosGaps(cutOff)).toContain(
        "routing.ospf.areas.0.0.0.2.ranges[0].cost: FortiOS 6.2 has no cost setting for a range, and uses the largest cost in the range. Remove cost."
    );
});
