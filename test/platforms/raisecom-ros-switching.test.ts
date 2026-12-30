import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import type { Device } from "../../src/model";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("raisecom-ros");
const core = Fixtures.device("platforms--example-core-switch");

const tested = {
    ...core,
    switching: {
        ...core.switching,
        vlans: {
            ...core.switching?.vlans,
            primary: { id: 3990 },
            isolated: { id: 3991, private_vlan: { primary: "primary", type: "isolated" } },
            community: { id: 3992, private_vlan: { primary: "primary", type: "community" } },
            other: { id: 3993, private_vlan: { primary: "primary", type: "community" } },
            translated: { id: 3994 },
        },
        acls: {
            edge: [
                { if: { protocol: "tcp", src: "192.0.2.0/24", dst_port: [80, 443] }, then: "accept" },
                { if: { src: "192.0.2.0/24" }, then: "drop" },
                { if: { protocol: "udp", src_port: 53, dst: "198.51.100.1", dst_port: 53 }, then: "accept" },
                { if: { protocol: "esp" }, then: "drop" },
                { if: { protocol: "ah", family: "ipv4" }, then: "drop" },
                { if: { protocol: "gre", family: "ipv6" }, then: "drop" },
                { if: { protocol: "ospf" }, then: "accept" },
                { if: { protocol: "vrrp" }, then: "accept" },
                { if: { protocol: "icmp" }, then: "accept" },
                { if: { protocol: "tcp", src: "2001:db8::/32", dst_port: 443 }, then: "accept" },
                { if: { src: "2001:db8::/32" }, then: "drop" },
            ],
        },
    },
    interfaces: {
        ...core.interfaces,
        ethernet: {
            "10g-9": { description: "community", access_vlan: "community" },
            "10g-10": {
                description: "trunk",
                trunk_vlans: ["primary", "translated"],
                vlan_translation: [{ from: 3995, to: "translated" }],
                tpid: "0x88a8",
                ingress_acl: "edge",
            },
            "10g-11": { description: "promiscuous", access_vlan: "primary" },
            "10g-12": { description: "isolated", access_vlan: "isolated" },
        },
    },
} as Device;

const PRINTED = `create vlan 10,20,200,999,3990-3994 active
private-vlan primary vlan 3990
private-vlan isolated vlan 3991
private-vlan community vlan 3992-3993
private-vlan association 3990 3991-3993
!
access-list 2001 name edge-v4
  rule 10 permit tcp 192.0.2.0 255.255.255.0 any 80
  rule 20 permit tcp 192.0.2.0 255.255.255.0 any 443
  rule 30 deny ip 192.0.2.0 255.255.255.0 any
  rule 40 permit udp any 53 198.51.100.1 255.255.255.255 53
  rule 50 deny 50 any any
  rule 60 deny 51 any any
  rule 70 permit 89 any any
  rule 80 permit 112 any any
  rule 90 permit icmp any any
  rule 65535 permit ip any any
!
access-list 7001 name edge-v6
  rule 10 deny 50 any any
  rule 20 deny 47 any any
  rule 30 permit 89 any any
  rule 40 permit 112 any any
  rule 50 permit icmpv6 any any
  rule 60 permit tcp 2001:DB8::/32 any 443
  rule 70 deny ipv6 2001:DB8::/32 any
  rule 65535 permit ipv6 any any
!
interface tengigabitethernet 1/3/9
portswitch
description community
switchport access vlan 3992
switchport mode private-vlan host
switchport private-vlan host-association 3990 3992
!
interface tengigabitethernet 1/3/10
portswitch
description trunk
tpid 88a8
switchport trunk allowed vlan 3990,3994
switchport mode trunk
filter ingress access-list 2001
filter ingress access-list 7001
switchport vlan-mapping both outer 3995 translate 3994
switchport private-vlan mapping 3990 3991-3993
!
interface tengigabitethernet 1/3/11
portswitch
description promiscuous
switchport access vlan 3990
switchport mode private-vlan promiscuous
switchport private-vlan mapping 3990 3991-3993
!
interface tengigabitethernet 1/3/12
portswitch
description isolated
switchport access vlan 3991
switchport mode private-vlan host
speed auto
duplex auto
switchport private-vlan host-association 3990 3991
!
`;

const blocks = (config: string) =>
    config
        .split("!\n")
        .filter((block) => /^(create vlan|access-list [27]001|interface tengigabitethernet 1\/3\/(9|1[012]))\b/.test(block.trimStart()))
        .map((block) => `${block.trimStart()}!\n`)
        .join("");

const sent = (desired: string, current: string) =>
    platform.plan(desired, current, { secrets: false, rollback: 0 }).steps.flatMap((step) => step.send);

test("the configuration of private VLANs, VLAN translation, the service tag, and an ACL agrees with the output of the switch", () => {
    expect(platform.unsupported(tested)).toEqual([]);
    expect(platform.experimental?.(tested)).toEqual([
        "switching.vlans.isolated.private_vlan",
        "switching.vlans.community.private_vlan",
        "switching.vlans.other.private_vlan",
    ]);

    const rendered = blocks(platform.render(tested));
    expect(rendered).toContain("private-vlan community vlan 3992-3993\n");
    expect(rendered).toContain("access-list 7001 name edge-v6\n");
    expect(sent(rendered, blocks(PRINTED))).toEqual([]);
});

test("Circuit removes the ports of a private VLAN first, then its secondary VLANs, and the VLANs last", () => {
    const steps = sent(blocks(platform.render(core)).replace(/\n$/, ""), blocks(PRINTED));

    const port = steps.indexOf("no switchport private-vlan host-association");
    expect(port).toBeGreaterThanOrEqual(0);
    expect(steps.slice(steps.indexOf("no access-list 7001"))).toEqual([
        "no access-list 7001",
        "no access-list 2001",
        "no private-vlan association 3990",
        "no private-vlan community vlan 3992-3993",
        "no private-vlan isolated vlan 3991",
        "no private-vlan primary vlan 3990",
        "no vlan 3990",
        "no vlan 3991",
        "no vlan 3992",
        "no vlan 3993",
        "no vlan 3994",
    ]);
    expect(steps).toContain("no switchport vlan-mapping both outer 3995");
    expect(steps).toContain("no tpid");
    expect(steps).toContain("switchport mode access");
});

test("Circuit removes an ACL from its port before a change, and a host port gets a different community VLAN", () => {
    const changed = {
        ...tested,
        switching: { ...tested.switching, acls: { edge: tested.switching!.acls!.edge!.filter((rule) => rule.if?.protocol !== "vrrp") } },
        interfaces: {
            ...tested.interfaces,
            ethernet: { ...tested.interfaces!.ethernet, "10g-9": { description: "community", access_vlan: "other" } },
        },
    } as Device;

    const steps = sent(blocks(platform.render(changed)), blocks(PRINTED));
    expect(steps.slice(0, 3)).toEqual(["interface tengigabitethernet 1/3/10", "no filter ingress access-list 2001", "exit"]);
    expect(steps).toContain("switchport private-vlan host-association 3990 3993");
    expect(steps).not.toContain("no switchport private-vlan host-association");
});

test("Circuit does not write a rule that has the same match as a rule before it", () => {
    const device = {
        ...tested,
        switching: {
            ...tested.switching,
            acls: {
                edge: [
                    { if: { family: "ipv4" }, then: "drop" },
                    { if: { family: "ipv4" }, then: "accept" },
                ],
            },
        },
    } as Device;

    expect(platform.render(device)).toContain("access-list 2001 name edge-v4\n  rule 10 deny ip any any\n!\n");
});

test("Circuit rejects each switching field that the switch does not have, and tells the cause", () => {
    const device = {
        ...tested,
        switching: {
            ...tested.switching,
            ra_guard: true,
            acls: {
                edge: [{ description: "web", if: { protocol: "tcp", dst_port: { min: 80, max: 90 }, vlan: "primary" }, then: "accept" }],
            },
        },
        interfaces: {
            ...tested.interfaces,
            bridge: { lan: { member_interfaces: [] } },
            ethernet: {
                ...tested.interfaces!.ethernet,
                "10g-1": { access_vlan: "translated", bound_to: [{ mac: "02:00:00:00:00:01", addresses: ["192.0.2.10"] }] },
                "10g-2": { ingress_acl: "edge" },
            },
            lag: { uplink: { trunk_vlans: ["translated"], tpid: "0x88a8", vlan_translation: [{ from: 3995, to: "translated" }] } },
            vlan_interface: { customer: { vlan: "translated", inner_vlan_id: 100 } },
        },
        routing: undefined,
    } as Device;

    expect(platform.unsupported(device)).toEqual([
        "interfaces.bridge.lan: The switch has no bridge interface. Remove it.",
        "switching.ra_guard: ROS 6.5.2 has no RA guard. Its ND snooping checks router solicitations, not router advertisements. Remove this field.",
        "interfaces.ethernet.10g-1.bound_to: IP source guard on this platform is one setting for all ports of the switch. It drops IP packets without a binding on each port that is not trusted, and does not check ARP. Circuit did not test it on a switch in service. Remove bound_to.",
        "interfaces.lag.uplink.vlan_translation: Circuit tested VLAN translation only on a port. Remove vlan_translation.",
        "interfaces.lag.uplink.tpid: The switch sets a TPID only on a port. Remove tpid.",
        "interfaces.vlan_interface.customer.inner_vlan_id: A VLAN interface on this platform has only one VLAN ID. Remove inner_vlan_id.",
        "switching.acls.edge[0].description: A rule on this platform has no description. Remove description.",
        "switching.acls.edge[0].if.vlan: An IP access-list of the switch cannot match a VLAN. Remove vlan.",
        "switching.acls.edge[0].if.dst_port: A rule on this platform matches one port, not a range. Write a list of the ports.",
        "interfaces.ethernet.10g-2.ingress_acl on a port that does not switch: Circuit tested an ACL only on switched ports. Remove ingress_acl.",
    ]);
});

test("ARP inspection trusts the trusted ports of DHCP snooping, and Circuit enables it after them", () => {
    const device = {
        ...core,
        switching: { ...core.switching, dhcp_snooping: true, arp_inspection: true },
        interfaces: { ...core.interfaces, ethernet: { "10g-12": { access_vlan: "servers", dhcp_trusted: true } } },
    } as Device;

    const rendered = platform.render(device);
    expect(rendered).toContain("ip arp-inspection trust\nip dhcp snooping trust\n");
    expect(platform.experimental?.(device)).toContain("switching.arp_inspection");

    const steps = sent(rendered, platform.render(core));
    const on = steps.indexOf("ip dhcp snooping");
    expect(steps[on + 1]).toBe("ip arp-inspection dhcp-snooping");
    expect(steps.indexOf("ip arp-inspection trust")).toBeLessThan(on);
});

test("a QinQ port can have the service tag `tpid 88a8` together with `dot1q-tunnel`", () => {
    const device = {
        ...core,
        interfaces: { ...core.interfaces, ethernet: { "10g-12": { qinq_vlan: "servers", tpid: "0x88a8" } } },
        routing: undefined,
    } as Device;

    expect(platform.unsupported(device)).toEqual([]);
    expect(platform.render(device)).toContain("interface tengigabitethernet 1/3/12\nswitchport access vlan 20\ndot1q-tunnel\ntpid 88a8\n!");
});

test("an ACL rule with a port and no protocol becomes a TCP rule and a UDP rule, and Circuit rejects protocol 0", () => {
    const withRule = (match: Record<string, unknown>) =>
        ({ ...tested, switching: { ...tested.switching, acls: { edge: [{ if: { family: "ipv4", ...match }, then: "drop" }] } } }) as Device;

    expect(platform.render(withRule({ dst_port: 53 }))).toContain("  rule 10 deny tcp any any 53\n  rule 20 deny udp any any 53\n");
    expect(platform.unsupported(withRule({ protocol: 0 })).filter((field) => field.includes("if.protocol"))).toHaveLength(1);
});

test("Circuit rejects a private VLAN on a LAG and as a native VLAN, and ARP inspection trust on a LAG", () => {
    const device = {
        ...tested,
        switching: { ...tested.switching, dhcp_snooping: true, arp_inspection: true, reserved_vlans: { min: 3900, max: 3999 } },
        interfaces: {
            ...tested.interfaces,
            ethernet: { "10g-12": { trunk_vlans: ["translated"], native_vlan: "isolated" } },
            lag: { hosts: { access_vlan: "isolated" }, uplink: { trunk_vlans: ["translated"], dhcp_trusted: true } },
        },
    } as unknown as Device;

    expect(platform.unsupported(device)).toEqual([
        "switching.reserved_vlans: Raisecom ROS has no setting for them. It routes a port without reserved VLANs. Remove reserved_vlans.",
        "interfaces.lag.hosts with a private VLAN: Circuit tested private VLANs only on a port. Write the private VLAN on a port.",
        "interfaces.lag.uplink.dhcp_trusted with switching.arp_inspection: Circuit tested the trust of ARP inspection only on a port. Remove one of them.",
        "interfaces.ethernet.10g-12.native_vlan with a private VLAN: Circuit did not test a private VLAN as a native VLAN. Write a VLAN that is not private.",
    ]);
});

test("Circuit rejects a trunk with two primary VLANs, and a private VLAN as a QinQ VLAN", () => {
    const vlans = {
        ...tested.switching!.vlans,
        second: { id: 3994 },
        guest: { id: 3995, private_vlan: { primary: "second", type: "isolated" } },
    };
    const device = {
        ...tested,
        switching: { ...tested.switching, vlans },
        interfaces: {
            ...tested.interfaces,
            ethernet: { "10g-11": { trunk_vlans: ["primary", "second"] }, "10g-12": { qinq_vlan: "guest" } },
        },
    } as unknown as Device;

    expect(platform.unsupported(device)).toEqual([
        "interfaces.ethernet.10g-11.trunk_vlans, 2 primary VLANs: Circuit tested a trunk with only one primary VLAN. Write only one.",
        "interfaces.ethernet.10g-12.qinq_vlan with a private VLAN: Circuit does not build this on Raisecom ROS at this time. Write a VLAN that is not private.",
    ]);
});

test("Circuit rejects an ACL with a long name, with ports for ICMP, or together with a different filter", () => {
    const long = "guests-of-the-exhibition-halls";
    const device = {
        ...tested,
        switching: {
            ...tested.switching,
            acls: { [long]: [{ if: { protocol: "icmp", dst_port: 53 }, then: "drop", rate: "10 Mbps" }] },
        },
        interfaces: {
            ...tested.interfaces,
            ethernet: {
                "10g-11": { in_lag: "uplink", ingress_acl: long, mac_limit: 10 },
                "10g-12": { access_vlan: "translated", ingress_acl: long, ethertypes: ["ipv4"] },
            },
            lag: { uplink: { trunk_vlans: ["translated"] } },
        },
    } as unknown as Device;

    expect(platform.unsupported(device)).toEqual([
        "interfaces.ethernet.10g-11.mac_limit and ethertypes on a LAG member: Circuit tested them only on a port that is not in a LAG. Remove them.",
        `switching.acls.${long}: The name of an ACL on this platform has a maximum of 29 characters and no spaces, because Circuit adds -v4 or -v6 to it. Write a different name.`,
        `switching.acls.${long}[0].rate: An ACL on this platform only accepts or drops packets. Remove rate.`,
        `switching.acls.${long}[0].if, ports with protocol icmp: Only TCP and UDP have ports. Remove the ports, or write protocol tcp or udp.`,
        "interfaces.ethernet.10g-11.ingress_acl on a LAG member: Circuit tested an ACL only on a port that is not in a LAG. Remove ingress_acl.",
        "interfaces.ethernet.10g-12.ingress_acl with ethertypes: It is not known in which sequence the switch checks the two lists. Remove one of them.",
    ]);
});

test("the switch has 999 extended lists of each family", () => {
    const acls = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`list-${index}`, [{ then: "drop" }]]));
    const device = { ...tested, switching: { ...tested.switching, acls } } as Device;

    expect(platform.unsupported(device)).toEqual([
        "switching.acls, 1000 ACLs: The switch has 999 extended lists of each family. Remove the others.",
    ]);
});
