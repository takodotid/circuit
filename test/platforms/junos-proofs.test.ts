import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Junos } from "../../src/platforms/junos";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("junos");
const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");
const ports = aggregationSwitch.interfaces!.ethernet!;

const LLDP_DETAIL = `<rpc-reply xmlns:junos="http://xml.juniper.net/junos/21.4R0/junos">
    <lldp-neighbors-information xmlns="http://xml.juniper.net/junos/21.4R0/lldp-mtx" junos:style="detail">
        <lldp-neighbor-information>
            <lldp-index>16</lldp-index>
            <lldp-ttl>120</lldp-ttl>
            <lldp-local-interface>et-0/0/52</lldp-local-interface>
            <lldp-local-parent-interface-name>-</lldp-local-parent-interface-name>
            <lldp-local-port-id>520</lldp-local-port-id>
            <lldp-local-port-ageout-count>0</lldp-local-port-ageout-count>
            <lldp-remote-chassis-id-subtype>Mac address</lldp-remote-chassis-id-subtype>
            <lldp-remote-chassis-id>02:00:00:00:00:01</lldp-remote-chassis-id>
            <lldp-remote-port-id-subtype>Interface name</lldp-remote-port-id-subtype>
            <lldp-remote-port-id>hundredgige1/1/4</lldp-remote-port-id>
            <lldp-remote-port-description>switch uplink</lldp-remote-port-description>
            <lldp-remote-system-name>Raisecom</lldp-remote-system-name>
            <lldp-system-description>
                <lldp-remote-system-description>Raisecom Operating System Software,RAX721-C-6C48,ROS,Copyright (c) 2006-2026 Raisecom Science &amp; Technology Development Co.,Ltd</lldp-remote-system-description>
            </lldp-system-description>
            <lldp-remote-management-address>192.0.2.10</lldp-remote-management-address>
        </lldp-neighbor-information>
    </lldp-neighbors-information>
    <cli>
        <banner>{master:0}</banner>
    </cli>
</rpc-reply>
`;

test("Circuit reads the LLDP neighbors from the detail XML, with the port names of Circuit", () => {
    expect(Junos.neighborsOf(aggregationSwitch, LLDP_DETAIL)).toEqual([
        { port: "qsfp-52", system: "Raisecom", remote_port: "hundredgige1/1/4" },
    ]);
});

test("a neighbor on a 1G optic has the port of its 10G cage, and a neighbor without a system name has its chassis ID", () => {
    const xml = LLDP_DETAIL.replace("et-0/0/52", "ge-0/0/1").replace("<lldp-remote-system-name>Raisecom</lldp-remote-system-name>", "");

    expect(Junos.neighborsOf(aggregationSwitch, xml)).toEqual([
        { port: "sfp-1", system: "02:00:00:00:00:01", remote_port: "hundredgige1/1/4" },
    ]);
});

const BFD_DEFAULT = [
    "set routing-options static route 198.51.100.0/24 next-hop 192.0.2.1",
    "set routing-options static route 198.51.100.0/24 bfd-liveness-detection minimum-interval 300",
    "set protocols bgp group multihop-1 multihop",
    "set protocols bgp group multihop-1 bfd-liveness-detection minimum-interval 300",
    "set protocols ospf area 0.0.0.0 interface lo0.0 bfd-liveness-detection minimum-interval 300",
];

const BFD_TIMERS = [
    "set routing-options static route 198.51.100.0/24 bfd-liveness-detection minimum-interval 500",
    "set routing-options static route 198.51.100.0/24 bfd-liveness-detection multiplier 4",
    "set protocols bgp group multihop-1 bfd-liveness-detection minimum-interval 500",
    "set protocols bgp group multihop-1 bfd-liveness-detection multiplier 4",
    "set protocols ospf area 0.0.0.0 interface lo0.0 bfd-liveness-detection minimum-interval 500",
    "set protocols ospf area 0.0.0.0 interface lo0.0 bfd-liveness-detection multiplier 4",
];

const withBfd: Device = {
    ...aggregationSwitch,
    routing: {
        ...aggregationSwitch.routing,
        bfd: undefined,
        static_routes: [...aggregationSwitch.routing!.static_routes!, { prefix: "198.51.100.0/24", next_hop: "192.0.2.1", bfd: true }],
        ospf: { areas: { "0.0.0.0": { interfaces: { loopback: { passive: true, bfd: true } } } } },
        bgp: {
            ...aggregationSwitch.routing!.bgp!,
            neighbors: {
                ...aggregationSwitch.routing!.bgp!.neighbors,
                "multihop-1": { address: "192.0.2.99", remote_as: 64512, multihop: true, bfd: true },
            },
        },
    },
};

test("BFD without timers renders an interval of 300 ms, as the device prints it", () => {
    const rendered = platform.render(withBfd).split("\n");

    expect(rendered).toEqual(expect.arrayContaining(BFD_DEFAULT));
    expect(rendered.filter((line) => line.includes("bfd-liveness-detection multiplier"))).toEqual([]);
    expect(platform.unsupported(withBfd)).toEqual([]);
});

test("BFD timers render as the device prints them, and a plan that adds timers changes only the timers", () => {
    const timed: Device = { ...withBfd, routing: { ...withBfd.routing, bfd: { interval: 500, multiplier: 4 } } };
    const rendered = platform.render(timed);

    expect(rendered.split("\n")).toEqual(expect.arrayContaining(BFD_TIMERS));
    expect(platform.unsupported(timed)).toEqual([]);

    const plan = platform.plan(rendered, platform.render(withBfd), { secrets: false, rollback: 10 });
    const sent = plan.steps.flatMap((step) => step.send);

    expect(sent.filter((line) => line.startsWith("set "))).toEqual(expect.arrayContaining(BFD_TIMERS));
    expect(sent.every((line) => line.includes("bfd-liveness-detection"))).toBe(true);
});

const MAC_AND_ETHERTYPES = [
    "set interfaces xe-0/0/2 unit 0 family ethernet-switching filter input circuit-ethertypes-ipv4-ipv6-arp",
    "set interfaces ae1 unit 0 family ethernet-switching filter input circuit-ethertypes-ipv4-ipv6-arp",
    "set firewall family ethernet-switching filter circuit-ethertypes-ipv4-ipv6-arp term allowed from ether-type ipv4",
    "set firewall family ethernet-switching filter circuit-ethertypes-ipv4-ipv6-arp term allowed from ether-type ipv6",
    "set firewall family ethernet-switching filter circuit-ethertypes-ipv4-ipv6-arp term allowed from ether-type arp",
    "set firewall family ethernet-switching filter circuit-ethertypes-ipv4-ipv6-arp term allowed then accept",
    "set firewall family ethernet-switching filter circuit-ethertypes-ipv4-ipv6-arp term others then discard",
    "set switch-options interface xe-0/0/2.0 interface-mac-limit 1",
    "set switch-options interface xe-0/0/2.0 interface-mac-limit packet-action drop",
    "set switch-options interface ae1.0 interface-mac-limit 1",
    "set switch-options interface ae1.0 interface-mac-limit packet-action drop",
];

const filtered = { mac_limit: 1, ethertypes: ["arp", "ipv6", "ipv4"] } as const;

const unfiltered: Device = {
    ...aggregationSwitch,
    interfaces: {
        ...aggregationSwitch.interfaces,
        ethernet: { ...ports, "sfp-1": { description: "Host on a 1G optic", access_vlan: "servers", speed: "1g", lldp: false } },
    },
};

const withFilters: Device = {
    ...unfiltered,
    interfaces: {
        ...unfiltered.interfaces,
        ethernet: { ...unfiltered.interfaces!.ethernet, "sfp-2": { ...ports["sfp-2"], ...filtered } },
        lag: { ...aggregationSwitch.interfaces!.lag, uplink: { ...aggregationSwitch.interfaces!.lag!.uplink!, ...filtered } },
    },
};

test("a MAC limit and an ethertype filter render as the device prints them, and Circuit deletes them if the config does not have them", () => {
    const rendered = platform.render(withFilters);

    expect(rendered.split("\n")).toEqual(expect.arrayContaining(MAC_AND_ETHERTYPES));
    expect(platform.unsupported(withFilters)).toEqual([]);

    const removal = platform.plan(platform.render(unfiltered), rendered, { secrets: false, rollback: 10 });
    const sent = removal.steps.flatMap((step) => step.send);

    expect(sent).toEqual(
        expect.arrayContaining([
            "delete switch-options",
            "delete firewall family ethernet-switching filter circuit-ethertypes-ipv4-ipv6-arp",
            "delete interfaces xe-0/0/2 unit 0 family ethernet-switching filter input",
            "delete interfaces ae1 unit 0 family ethernet-switching filter input",
        ])
    );
});

test("Junos rejects a MAC limit or an ethertype filter on a port that has no switching family", () => {
    const device: Device = {
        ...aggregationSwitch,
        interfaces: {
            ...aggregationSwitch.interfaces,
            ethernet: {
                ...ports,
                "sfp-0": { ...ports["sfp-0"], ethertypes: ["ipv4"] },
                "sfp-47": { ...ports["sfp-47"], mac_limit: 1 },
                "qsfp-48": { ...ports["qsfp-48"], mac_limit: 1 },
            },
        },
    };

    expect(platform.unsupported(device)).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.sfp-0.ethertypes: The port also has ingress_acl, and Junos accepts one filter on a port. Write only one of them.",
            "interfaces.ethernet.sfp-47.mac_limit: The port or LAG switches no VLAN. Remove it, or write a VLAN.",
            "interfaces.ethernet.qsfp-48.mac_limit: The port is in a LAG. Write it on the LAG.",
        ])
    );
});

const BOUND = [
    "set interfaces xe-0/0/3 unit 0 family ethernet-switching interface-mode access",
    "set interfaces xe-0/0/3 unit 0 family ethernet-switching vlan members servers",
    "set interfaces xe-0/0/3 unit 0 family ethernet-switching filter input circuit-bound-xe-0-0-3",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv4 from source-mac-address 02:00:00:00:00:01/48",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv4 from ip-source-address 192.0.2.10/32",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv4 from ip-source-address 0.0.0.0/32",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv4 then accept",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv6 from source-mac-address 02:00:00:00:00:01/48",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv6 from ip-version ipv6 ip6-source-address 2001:db8::10/128",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv6 from ip-version ipv6 ip6-source-address fe80::/10",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv6 from ip-version ipv6 ip6-source-address ::/128",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-ipv6 then accept",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-arp from source-mac-address 02:00:00:00:00:01/48",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-arp from ether-type arp",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-1-arp then accept",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv4 from source-mac-address 02:00:00:00:00:0a/48",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv4 from ip-source-address 198.51.100.8/29",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv4 from ip-source-address 0.0.0.0/32",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv4 then accept",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv6 from source-mac-address 02:00:00:00:00:0a/48",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv6 from ip-version ipv6 ip6-source-address fe80::/10",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv6 from ip-version ipv6 ip6-source-address ::/128",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-ipv6 then accept",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-arp from source-mac-address 02:00:00:00:00:0a/48",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-arp from ether-type arp",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term host-2-arp then accept",
    "set firewall family ethernet-switching filter circuit-bound-xe-0-0-3 term others then discard",
];

const bound: Device = {
    ...aggregationSwitch,
    interfaces: {
        ...aggregationSwitch.interfaces,
        ethernet: {
            ...ports,
            "sfp-3": {
                access_vlan: "servers",
                bound_to: [
                    { mac: "02:00:00:00:00:01", addresses: ["192.0.2.10", "2001:DB8:0::10"] },
                    { mac: "02:00:00:00:00:0A", addresses: ["198.51.100.8/29"] },
                ],
            },
        },
    },
};

test("the filter of bound_to renders as the device prints it, and Circuit deletes the filter if bound_to is removed", () => {
    const rendered = platform.render(bound);

    expect(rendered.split("\n").filter((line) => line.includes("xe-0/0/3 unit") || line.includes("circuit-bound-"))).toEqual(BOUND);
    expect(platform.unsupported(bound)).toEqual([]);

    const unbound: Device = {
        ...bound,
        interfaces: { ...bound.interfaces, ethernet: { ...bound.interfaces!.ethernet, "sfp-3": { access_vlan: "servers" } } },
    };
    const sent = platform.plan(platform.render(unbound), rendered, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);

    expect(sent).toEqual(
        expect.arrayContaining([
            "delete firewall family ethernet-switching filter circuit-bound-xe-0-0-3",
            "delete interfaces xe-0/0/3 unit 0 family ethernet-switching filter input",
        ])
    );
});

test("Junos rejects bound_to on a port that has a different filter, and on a member of a LAG", () => {
    const host = [{ mac: "02:00:00:00:00:01", addresses: ["192.0.2.10"] }] as const;
    const device: Device = {
        ...aggregationSwitch,
        interfaces: {
            ...aggregationSwitch.interfaces,
            ethernet: {
                ...ports,
                "sfp-0": { ...ports["sfp-0"], bound_to: host },
                "sfp-1": { ...ports["sfp-1"], bound_to: host },
                "qsfp-48": { ...ports["qsfp-48"], bound_to: host },
            },
        },
    };

    expect(platform.unsupported(device)).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.sfp-0.bound_to: The port also has ingress_acl, and Junos accepts one filter on a port. Write only one of them.",
            "interfaces.ethernet.sfp-1.bound_to: The port also has ethertypes, and Junos accepts one filter on a port. Write only one of them.",
            "interfaces.ethernet.qsfp-48.bound_to: The port is in a LAG. Write it on the LAG.",
        ])
    );
});

const PORT_ID_BY_NAME = "set protocols lldp port-id-subtype interface-name";

test("a device with LLDP sends the name of each port as its port ID, and a device without LLDP does not", () => {
    const { lldp: _lldp, ...switching } = aggregationSwitch.switching!;
    const withoutLldp: Device = { ...aggregationSwitch, switching };
    const onOnePort: Device = {
        ...withoutLldp,
        interfaces: { ...withoutLldp.interfaces, ethernet: { ...ports, "sfp-2": { ...ports["sfp-2"], lldp: true } } },
    };

    expect(platform.render(aggregationSwitch).split("\n")).toContain(PORT_ID_BY_NAME);
    expect(platform.render(onOnePort).split("\n")).toContain(PORT_ID_BY_NAME);
    expect(platform.render(withoutLldp)).not.toContain("port-id-subtype");

    const removal = platform.plan(platform.render(withoutLldp), platform.render(aggregationSwitch), { secrets: false, rollback: 10 });
    expect(removal.steps.flatMap((step) => step.send)).toEqual([
        "delete protocols lldp port-id-subtype",
        "delete protocols lldp interface all",
    ]);
});
