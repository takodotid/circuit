import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import { RaisecomRosLldp } from "../../src/platforms/raisecom-ros/lldp";
import type { Device, Port } from "../../src/model";
import { Fixtures } from "../fixtures";

const coreSwitch = Fixtures.device("platforms--example-core-switch");

const LLDP_REMOTE_DETAIL = `hundredgige1/1/3 has  0 remotes:
hundredgige1/1/4 has  1 remotes:
Remote 1
--------------------------------------------------------------------------------
ChassisIdSubtype:             macAddress
ChassisId:                    0200.0000.0100
PortIdSubtype:                local
PortId:                       520
PortDesc:                     core uplink
SysName:                      tor-1
SysDesc:                      Juniper Networks, Inc. qfx5100-48s-6q Ethernet Switc
                              h, kernel JUNOS 21.4R3-S8.5, Build date: 2024-07-13
                              03:18:52 UTC Copyright (c) 1996-2024 Juniper Network
                              s, Inc.
SysCapSupported:              Bridge/Switch,Router
SysCapEnabled:                Bridge/Switch,Router
Mgt address type:             MAC
Mgt address:                  0200.0000.0101
Expired time:                 118(s)
LLDPDU TTL:                   120

Port VLAN ID(PVID):           998
VLAN name of VLAN  100:       vlan-100
Auto-negotiation supported:   No
Auto-negotiation enabled:     No
OperMau:                      Unknown

Maximum frame Size:           1514

hundredgige1/1/5 has  0 remotes:
twenty-fivegige1/2/24 has  0 remotes:
tengigabitethernet1/3/3 has  1 remotes:
Remote 1
--------------------------------------------------------------------------------
ChassisIdSubtype:             macAddress
ChassisId:                    0200.0000.0200
PortIdSubtype:                ifName
PortId:                       tengigabitethernet1/3/10
PortDesc:                     NNI-EXAMPLE[CUSTOMER]
SysName:                      PROVIDER-SWITCH-1
SysDesc:                      Raisecom Operating System Software,RAX721-C-6C48-AC_
                              DC,ROS,Copyright (c) 2006-2026 Raisecom Science & Te
                              chnology Development Co.,Ltd
Mgt address type:             IPv4
Mgt address:                  192.0.2.28
Expired time:                 102(s)
LLDPDU TTL:                   120

tengigabitethernet1/3/4 has  0 remotes:
`;

test("the LLDP neighbors have the port names of Circuit and the remote port that the neighbor sends", () => {
    expect(RaisecomRosLldp.remotes(LLDP_REMOTE_DETAIL.replace(/\n/g, "\r\n"), coreSwitch)).toEqual([
        { port: "qsfp-4", system: "tor-1", remote_port: "520" },
        { port: "sfp-3", system: "PROVIDER-SWITCH-1", remote_port: "tengigabitethernet1/3/10" },
    ]);
});

test("a port without remotes gives no neighbor", () => {
    expect(RaisecomRosLldp.remotes("hundredgige1/1/1 has  0 remotes:\n", coreSwitch)).toEqual([]);
});

const platform = Platforms.get("raisecom-ros");
const example: Device = coreSwitch;
const snmpUsers = example.monitoring?.snmp?.users;
const plain: Device = { ...example, monitoring: { ...example.monitoring, snmp: { users: snmpUsers } } };
const noLogs: Device = { ...plain, monitoring: { ...plain.monitoring, syslog: undefined } };
const withLogs: Device = {
    ...example,
    monitoring: {
        ...example.monitoring,
        syslog: [
            { address: "192.0.2.50", level: "info" },
            { address: "192.0.2.51", level: "warning", port: 5140 },
        ],
    },
};
const sent = (desired: string, current: string) =>
    platform.plan(desired, current, { secrets: false, rollback: 0 }).steps.flatMap((step) => step.send);

test("a log host prints its level and `udpport` only when they are not the default", () => {
    const rendered = platform.render(withLogs);

    expect(rendered).toContain("logging host 192.0.2.50\n");
    expect(rendered).toContain("logging host 192.0.2.51 4 udpport 5140\n");
    expect(sent(rendered, rendered)).toEqual([]);
});

test("Circuit removes a log host with its address, also when a different host replaces it", () => {
    const current = `${platform.render(noLogs)}logging host 192.0.2.60\nlogging host 192.0.2.61 7 udpport 515\n`;

    expect(sent(platform.render(withLogs), current).filter((line) => line.includes("logging"))).toEqual([
        "no logging host 192.0.2.61",
        "no logging host 192.0.2.60",
        "logging host 192.0.2.50",
        "logging host 192.0.2.51 4 udpport 5140",
    ]);
});

test("SNMP with different sources uses access-list 1001, and Circuit binds it before it removes the previous binding", () => {
    const desired = platform.render(example);

    expect(desired).toContain("access-list 1001\n  description snmp\n  rule 10 permit 192.0.2.10 255.255.255.255\n  rule 100 deny any\n");
    expect(desired).toContain("snmp-server access-list 1001\n");
    expect(desired).not.toContain("snmp-server access-list 1000\n");
    expect(platform.unsupported(example)).toEqual([]);

    const steps = sent(desired, platform.render(plain));
    const created = steps.indexOf("exit", steps.indexOf("access-list 1001"));
    expect(steps.indexOf("snmp-server access-list 1001")).toBeGreaterThan(created);
    expect(steps.indexOf("no snmp-server access-list 1000")).toBeGreaterThan(steps.indexOf("snmp-server access-list 1001"));
});

test("Circuit removes the binding of an SNMP access-list before it changes the list, and removes the list last", () => {
    const current = platform.render(example);
    const moved: Device = { ...example, monitoring: { ...example.monitoring, snmp: { users: snmpUsers, allow: ["198.51.100.0/24"] } } };

    expect(sent(platform.render(moved), current)).toEqual([
        "no snmp-server access-list 1001",
        "access-list 1001",
        "no rule 10",
        "rule 10 permit 198.51.100.0 255.255.255.0",
        "exit",
        "snmp-server access-list 1001",
    ]);

    const back = sent(platform.render(plain), current);
    expect(back[0]).toBe("snmp-server access-list 1000");
    expect(back.indexOf("no snmp-server access-list 1001")).toBeGreaterThan(0);
    expect(back.at(-1)).toBe("no access-list 1001");
});

const PORT_PRINTED = `access-list 3007 
  rule 10 permit any any ethertype ip 
  rule 20 permit any any ethertype 86dd ffff 
  rule 30 permit any any ethertype arp 
  rule 100 deny any any 
!
interface twenty-fivegige 1/2/1
portswitch
description proof
filter ingress access-list 3007 
switchport port-security
switchport port-security maximum 1
!
`;

const portDevice = (settings: Port): Device => ({ ...plain, interfaces: { ...plain.interfaces, ethernet: { "sfp-25": settings } } });
const portBlocks = (config: string) =>
    config
        .split("!\n")
        .filter((block) => /^(access-list 3007|interface twenty-fivegige 1\/2\/1)\n/.test(block.trimStart()))
        .map((block) => `${block.trimStart()}!\n`)
        .join("");

test("a MAC limit is port security with a maximum, and an ethertype filter is a MAC access-list for one port", () => {
    const device = portDevice({ description: "proof", mac_limit: 1, ethertypes: ["ipv4", "ipv6", "arp"] });
    const rendered = platform.render(device);

    expect(platform.unsupported(device)).toEqual([]);
    const lines = (config: string) => config.replace(/ \n/g, "\n").replace("portswitch\n", "").split("\n").sort();
    expect(lines(portBlocks(rendered))).toEqual(lines(PORT_PRINTED));
    expect(sent(portBlocks(rendered), PORT_PRINTED)).toEqual([]);
});

test("Circuit removes an ethertype filter from the port before it changes the list", () => {
    const device = portDevice({ description: "proof", mac_limit: 2, ethertypes: ["ipv4", "arp"] });

    expect(sent(portBlocks(platform.render(device)), PORT_PRINTED)).toEqual([
        "interface twenty-fivegige 1/2/1",
        "no filter ingress access-list 3007",
        "exit",
        "access-list 3007",
        "no rule 30",
        "no rule 20",
        "rule 20 permit any any ethertype arp",
        "exit",
        "interface twenty-fivegige 1/2/1",
        "filter ingress access-list 3007",
        "exit",
        "interface twenty-fivegige 1/2/1",
        "portswitch",
        "switchport port-security maximum 2",
        "exit",
    ]);
});

test("a port without a MAC limit and ethertypes removes port security and the filter, and the list is last", () => {
    const steps = sent("interface twenty-fivegige 1/2/1\nshutdown\n!\n", PORT_PRINTED);

    expect(steps).toEqual([
        "interface twenty-fivegige 1/2/1",
        "no switchport port-security maximum",
        "no switchport port-security",
        "no filter ingress access-list 3007",
        "no description",
        "shutdown",
        "exit",
        "no access-list 3007",
    ]);
});

test("port security accepts 1 to 1024, and the default 1024 prints no line", () => {
    expect(platform.render(portDevice({ mac_limit: 1024 }))).toContain("switchport port-security\n!\n");
    expect(platform.unsupported(portDevice({ mac_limit: 1025 }))).toEqual([
        "interfaces.ethernet.sfp-25.mac_limit 1025: Port security accepts 1 to 1024. Write a value in this range.",
    ]);
});

test("the hostname is the name of the device, and Circuit sends it at the privileged prompt", () => {
    const rendered = platform.render(example);
    expect(rendered).toContain("hostname example-core-switch\n");

    const unset = rendered.replace("hostname example-core-switch\n", "");
    expect(platform.plan(rendered, unset, { secrets: false, rollback: 0 }).steps).toEqual([
        { title: "hostname", show: ["+ hostname example-core-switch"], send: ["exit", "hostname example-core-switch", "config"] },
    ]);
    expect(sent(rendered, unset.replace("!\n", "!\nhostname old-name\n"))).toEqual(["exit", "hostname example-core-switch", "config"]);
    expect(sent(rendered, rendered)).toEqual([]);
});

test("the configuration of OSPF BFD and of a static route with BFD agrees with the output of the switch", () => {
    const platform = Platforms.get("raisecom-ros");
    const watched: Device = {
        ...coreSwitch,
        switching: { ...coreSwitch.switching, vlans: { ...coreSwitch.switching?.vlans, test: { id: 3999 } } },
        interfaces: {
            ...coreSwitch.interfaces,
            vlan_interface: { ...coreSwitch.interfaces?.vlan_interface, test: { vlan: "test", addresses: ["198.18.10.1/30"] } },
        },
        routing: {
            ...coreSwitch.routing,
            static_routes: [{ prefix: "198.51.100.0/24", next_hop: "198.18.10.2", bfd: true }],
            ospf: { areas: { "0.0.0.0": { interfaces: { test: { bfd: true } } } } },
        },
    } as Device;

    const rendered = platform.render(watched);
    expect(rendered).toContain("interface vlan 3999\nip address 198.18.10.1 255.255.255.252\nip ospf bfd\n!");
    expect(rendered).toContain("bfd 1 bind peer-ip 198.18.10.2 interface vlan 3999\nsession enable\n!");
    expect(rendered).toContain("ip route 198.51.100.0 255.255.255.0 198.18.10.2 track bfd 1");
    expect(platform.unsupported(watched)).toEqual([]);

    const printed = rendered.replace("session enable", "  session enable").replace("track bfd 1", "track bfd-session 1 ");
    expect(platform.plan(rendered, printed, { secrets: false, rollback: 10 }).steps).toEqual([]);

    const sent = platform.plan(platform.render(coreSwitch), printed, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);
    const route = sent.indexOf("no ip route 198.51.100.0 255.255.255.0 198.18.10.2");
    expect(route).toBeGreaterThanOrEqual(0);
    expect(sent.indexOf("no bfd 1")).toBeGreaterThan(route);
});

test("the next hop of a static route with BFD must be in the network of a VLAN interface", () => {
    const astray: Device = {
        ...coreSwitch,
        routing: { ...coreSwitch.routing, static_routes: [{ prefix: "198.51.100.0/24", next_hop: "203.0.113.1", bfd: true }] },
    } as Device;

    expect(Platforms.get("raisecom-ros").unsupported(astray)).toContain(
        "routing.static_routes 198.51.100.0/24 bfd: The next hop must be on the network of a VLAN interface. Write a different next hop, or remove bfd."
    );
});

test("an LLDP neighbor without a name has its chassis ID, and Circuit ignores a port that is not in the catalog", () => {
    const nameless = LLDP_REMOTE_DETAIL.replace(/^SysName: .*tor-1\n/m, "").replace("tengigabitethernet1/3/3 has", "fastethernet1/0/1 has");
    expect(RaisecomRosLldp.remotes(nameless, coreSwitch)).toEqual([{ port: "qsfp-4", system: "0200.0000.0100", remote_port: "520" }]);
});

const withSources = (count: number): Device => ({
    ...plain,
    management: { ...plain.management, allow: Array.from({ length: count }, (_, index) => `198.51.100.${index + 1}/32` as const) },
});
const rulesOf = (config: string) => {
    const lines = config.split("\n");
    const start = lines.indexOf("access-list 1000");
    return lines.slice(start + 2, lines.indexOf("!", start)).map((line) => line.trim());
};

test("the deny rule of the management access-list comes after all permit rules, also with 10 sources or more", () => {
    expect(rulesOf(platform.render(withSources(12)))).toEqual([
        "rule 10 permit 198.51.100.1 255.255.255.255",
        "rule 20 permit 198.51.100.2 255.255.255.255",
        "rule 30 permit 198.51.100.3 255.255.255.255",
        "rule 40 permit 198.51.100.4 255.255.255.255",
        "rule 50 permit 198.51.100.5 255.255.255.255",
        "rule 60 permit 198.51.100.6 255.255.255.255",
        "rule 70 permit 198.51.100.7 255.255.255.255",
        "rule 80 permit 198.51.100.8 255.255.255.255",
        "rule 90 permit 198.51.100.9 255.255.255.255",
        "rule 100 permit 198.51.100.10 255.255.255.255",
        "rule 110 permit 198.51.100.11 255.255.255.255",
        "rule 120 permit 198.51.100.12 255.255.255.255",
        "rule 130 deny any",
    ]);
    expect(rulesOf(platform.render(withSources(9))).slice(-2)).toEqual([
        "rule 90 permit 198.51.100.9 255.255.255.255",
        "rule 100 deny any",
    ]);
});

test("Circuit removes the deny rule before a permit rule gets its number, and adds a new deny rule last", () => {
    const steps = sent(platform.render(withSources(10)), platform.render(withSources(9)));
    const list = steps.slice(steps.indexOf("access-list 1000"), steps.indexOf("exit", steps.indexOf("access-list 1000")));

    expect(list).toEqual(["access-list 1000", "no rule 100", "rule 100 permit 198.51.100.10 255.255.255.255", "rule 110 deny any"]);
});

test("an SNMPv3 user authenticates only with SHA1", () => {
    const user = { ...snmpUsers!.monitor, auth: "sha256" };
    const device = { ...example, monitoring: { ...example.monitoring, snmp: { users: { monitor: user } } } } as Device;

    expect(platform.unsupported(device)).toEqual([
        'monitoring.snmp.users.monitor.auth sha256: Circuit writes only SHA1 on Raisecom ROS. Write auth: "sha1".',
    ]);
});

test("the lists of the permitted sources reject an IPv6 prefix, because their rules have an IPv4 mask", () => {
    const allow = ["198.51.100.0/24", "2001:db8::/32"];
    const mixed = { ...plain, management: { ...plain.management, allow }, monitoring: { snmp: { users: {}, allow } } } as unknown as Device;
    const found = platform.unsupported(mixed).filter((message) => message.includes("2001:db8::/32"));
    expect(found).toEqual(
        ["management.allow", "monitoring.snmp.allow"].map(
            (where) => `${where} 2001:db8::/32: Circuit writes only IPv4 rules in this list on Raisecom ROS. Remove this prefix.`
        )
    );
});

test("the remote login without encryption uses the management access-list, and an address set cannot be the list without its addresses", () => {
    const rendered = platform.render({ ...plain, management: { ...plain.management, telnet: {} } });
    expect(rendered).toContain("telnet-server enable\ntelnet-server access-list 1000\n");
    expect(rendered).not.toContain("telnet-server disable");

    const named = { ...plain, management: { ...plain.management, allow: "admins" } } as unknown as Device;
    expect(() => platform.render(named)).toThrow(
        `${plain.name}: \`management.allow\` is the address set admins, and not the addresses of the set`
    );
});
