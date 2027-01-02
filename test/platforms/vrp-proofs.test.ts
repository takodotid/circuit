import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const switchDevice = Fixtures.device("platforms--example-switch");
const options = { secrets: false, rollback: 10 };

const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

const shown = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.show);

const logged: Device = {
    ...switchDevice,
    system: { ...switchDevice.system, logging: { local: { level: "warning", files: 5 } } },
    monitoring: {
        ...switchDevice.monitoring,
        snmp: { ...switchDevice.monitoring!.snmp, allow: ["192.0.2.82/32", "192.0.2.83/32"] },
        syslog: [
            { address: "192.0.2.81", level: "info" },
            { address: "192.0.2.84", level: "debug", port: 5514 },
        ],
    },
};

test("SNMP sources and logging render as the switch prints them", () => {
    const rendered = vrp.render(logged);
    const printed = [
        "info-center source default channel 9 log level warning",
        "info-center loghost 192.0.2.81 level informational",
        "info-center loghost 192.0.2.84 port 5514",
        "info-center max-logfile-number 5",
        "acl number 2001\n description SNMP access\n rule 5 permit source 192.0.2.82 0\n rule 10 permit source 192.0.2.83 0\n rule 15 deny\n#",
        "snmp-agent group v3 circuit privacy read-view all acl 2001",
    ];

    for (const line of printed) expect(rendered).toContain(line);
    expect(vrp.unsupported(logged)).toEqual([]);
});

test("VRP does not write the defaults that the switch does not print", () => {
    const quiet: Device = {
        ...switchDevice,
        system: { users: switchDevice.system!.users, logging: { local: { level: "debug", files: 200 } } },
        monitoring: { ...switchDevice.monitoring, syslog: [{ address: "192.0.2.81", level: "debug", port: 514 }] },
    };
    const rendered = vrp.render(quiet);

    expect(rendered).toContain("info-center loghost 192.0.2.81\n");
    expect(rendered).not.toContain("channel 9");
    expect(rendered).not.toContain("max-logfile-number");
});

test("VRP rejects the length of a log file in lines, or a number of files that the switch rejects", () => {
    const refused: Device = {
        ...switchDevice,
        system: { users: switchDevice.system!.users, logging: { local: { level: "info", files: 2, lines_per_file: 1000 } } },
    };

    expect(vrp.unsupported(refused)).toEqual([
        "system.logging.local.lines_per_file: The switch sets the maximum size of a log file in megabytes. Remove lines_per_file.",
        "system.logging.local.files: The switch accepts 3 to 500 files. Write a number in that range.",
    ]);
});

test("VRP removes an ACL that SNMP uses after SNMP uses the new ACL", () => {
    const current = [
        "acl number 2001",
        " description SNMP access",
        " rule 5 permit source 192.0.2.82 0",
        " rule 10 deny",
        "#",
        "snmp-agent group v3 circuit privacy read-view all acl 2001",
    ].join("\n");

    expect(sent("snmp-agent group v3 circuit privacy read-view all acl 2000\n", current)).toEqual([
        "snmp-agent group v3 circuit privacy read-view all acl 2000",
        "undo acl number 2001",
    ]);
});

test("VRP removes a changed ACL rule first, because the switch merges the new rule into the previous one", () => {
    const current = "acl number 2001\n rule 5 permit source 192.0.2.82 0\n rule 10 permit source 192.0.2.83 0\n rule 15 deny\n#\n";
    const desired = "acl number 2001\n rule 5 permit source 192.0.2.82 0\n rule 10 deny\n#\n";

    expect(sent(desired, current)).toEqual(["acl number 2001", "undo rule 15", "undo rule 10", "rule 10 deny", "quit"]);
});

test("VRP removes a log host by its address, and removes a host at the default level when a different host replaces it", () => {
    const current = "info-center loghost 192.0.2.81\ninfo-center loghost 192.0.2.84 port 5514\ninfo-center max-logfile-number 5\n";
    const desired = "info-center loghost 192.0.2.84 level error\ninfo-center loghost 192.0.2.85\n";

    expect(sent(desired, current).sort()).toEqual(
        [
            "info-center loghost 192.0.2.84 level error",
            "info-center loghost 192.0.2.85",
            "undo info-center loghost 192.0.2.81",
            "undo info-center loghost 192.0.2.84",
            "undo info-center max-logfile-number",
        ].sort()
    );
    expect(
        shown("info-center source default channel 9 log level warning\n", "info-center source default channel 9 log level warning\n")
    ).toEqual([]);
    expect(sent("", "info-center source default channel 9 log level informational\n")).toEqual([
        "undo info-center source default channel 9 log level",
    ]);
});

test("the severity of an alarm renders as the switch prints it, with an uppercase first letter", () => {
    const alarmed: Device = {
        ...switchDevice,
        system: { ...switchDevice.system, alarms: { hwOpticalUnAuthorized: { severity: "warning" } } },
    };

    expect(vrp.render(alarmed)).toContain("alarm\n alarm hwOpticalUnAuthorized severity Warning\n#");
    expect(vrp.unsupported(alarmed)).toEqual([]);
});

test("VRP changes the severity of an alarm with one command, and removes the alarm view line by line", () => {
    const printed = "alarm\n alarm hwOpticalUnAuthorized severity Warning\n#\n";

    expect(sent("alarm\n alarm hwOpticalUnAuthorized severity Minor\n#\n", printed)).toEqual([
        "alarm",
        "alarm hwOpticalUnAuthorized severity Minor",
        "quit",
    ]);
    expect(sent("", printed)).toEqual(["alarm", "undo alarm hwOpticalUnAuthorized severity", "quit"]);
});

const watched: Device = {
    ...switchDevice,
    routing: {
        ...switchDevice.routing,
        bfd: { interval: 300, multiplier: 3 },
        static_routes: [{ prefix: "198.51.100.0/24", next_hop: "192.0.2.1", bfd: true, distance: 70, description: "proof" }],
    },
};

test("BFD timers and a static route with BFD render as the switch prints them", () => {
    const rendered = vrp.render(watched);

    expect(rendered).toContain("ip route-static bfd 192.0.2.1 local-address 192.0.2.2 min-tx-interval 300 min-rx-interval 300\n");
    expect(rendered).toContain("ip route-static 198.51.100.0 255.255.255.0 192.0.2.1 preference 70 description proof bfd enable\n");
    expect(rendered).toContain(" ospf bfd enable\n ospf bfd min-tx-interval 300 min-rx-interval 300\n");
    expect(rendered).toContain("\nbfd\n#");
    expect(vrp.unsupported(watched)).toEqual([]);

    const five: Device = { ...watched, routing: { ...watched.routing, bfd: { interval: 500, multiplier: 5 } } };
    expect(vrp.render(five)).toContain(" ospf bfd min-tx-interval 500 min-rx-interval 500 detect-multiplier 5\n");
});

test("VRP rejects BFD timers that the switch rejects, and a BFD route that it cannot write", () => {
    const refused: Device = {
        ...switchDevice,
        routing: {
            bfd: { interval: 10, multiplier: 2 },
            static_routes: [{ prefix: "198.51.100.0/24", next_hop: "203.0.113.1", bfd: true }],
        },
    };

    expect(vrp.unsupported(refused)).toEqual([
        "routing.bfd.interval: The switch accepts 50 to 1000 ms. Write a number in that range.",
        "routing.bfd.multiplier: The switch accepts 3 to 50. Write a number in that range.",
        "routing.static_routes 198.51.100.0/24 bfd: The device has no address on the network of 203.0.113.1. Write a next hop on a network of the device, or remove bfd.",
    ]);
});

test("VRP removes OSPF BFD timers before they change, replaces the BFD template of a route directly, and removes a route by its next hop", () => {
    const current = [
        "interface Vlanif10",
        " ospf bfd enable",
        " ospf bfd min-tx-interval 300 min-rx-interval 300 detect-multiplier 50",
        "#",
        "ip route-static bfd 192.0.2.1 local-address 192.0.2.2 min-tx-interval 50 min-rx-interval 50 detect-multiplier 50",
        "ip route-static 198.51.100.0 255.255.255.0 192.0.2.1 preference 70 description proof bfd enable",
    ].join("\n");
    const desired = [
        "interface Vlanif10",
        " ospf bfd enable",
        " ospf bfd min-tx-interval 300 min-rx-interval 300",
        "#",
        "ip route-static bfd 192.0.2.1 local-address 192.0.2.2 min-tx-interval 300 min-rx-interval 300",
    ].join("\n");

    expect(sent(desired, current)).toEqual([
        "undo ip route-static 198.51.100.0 255.255.255.0 192.0.2.1",
        "ip route-static bfd 192.0.2.1 local-address 192.0.2.2 min-tx-interval 300 min-rx-interval 300",
        "interface Vlanif10",
        "undo ospf bfd min-tx-interval 300 min-rx-interval 300 detect-multiplier 50",
        "ospf bfd min-tx-interval 300 min-rx-interval 300",
        "quit",
    ]);
    expect(sent("", "ip route-static bfd 192.0.2.1 local-address 192.0.2.2\n")).toEqual(["undo ip route-static bfd 192.0.2.1"]);
});

const member: Device = {
    ...switchDevice,
    interfaces: {
        ...switchDevice.interfaces,
        ethernet: {
            ...switchDevice.interfaces!.ethernet,
            "sfp-4": { description: "Member", access_vlan: "servers", mac_limit: 1, ethertypes: ["ipv4", "ipv6", "arp"] },
            "sfp-5": { description: "Member", access_vlan: "servers", ethertypes: ["ipv4", "arp"] },
        },
    },
};

test("a MAC limit and an ethertype filter render as the switch prints them", () => {
    const rendered = vrp.render(member);

    expect(rendered).toContain(
        "acl number 4000\n rule 5 permit type ip\n rule 10 permit type ipv6\n rule 15 permit type arp\n rule 20 deny\n#"
    );
    expect(rendered).toContain("acl number 4001\n rule 5 permit type ip\n rule 10 permit type arp\n rule 15 deny\n#");
    expect(rendered).toContain(
        "interface 10GE1/0/4\n description Member\n port default vlan 20\n mac-address limit maximum 1\n traffic-filter acl 4000 inbound\n#"
    );
    expect(rendered).toContain("interface 10GE1/0/5\n description Member\n port default vlan 20\n traffic-filter acl 4001 inbound\n#");
    expect(vrp.unsupported(member)).toEqual([]);
});

test("VRP removes a MAC limit without its value, and rejects a filter on a LAG or a LAG member", () => {
    expect(sent("interface 10GE1/0/4\n#\n", "interface 10GE1/0/4\n mac-address limit maximum 1\n#\n")).toEqual([
        "interface 10GE1/0/4",
        "undo mac-address limit",
        "quit",
    ]);

    const ethernet = switchDevice.interfaces!.ethernet!;
    const onLag: Device = {
        ...switchDevice,
        interfaces: {
            ...switchDevice.interfaces,
            ethernet: { ...ethernet, "qsfp-1": { ...ethernet["qsfp-1"]!, mac_limit: 1 } },
            lag: { uplink: { mode: "lacp", trunk_vlans: ["management", "servers", "guests"], ethertypes: ["ipv4"] } },
        },
    };

    expect(vrp.unsupported(onLag)).toEqual([
        "interfaces.ethernet.qsfp-1.mac_limit on a LAG member: A port joins an Eth-Trunk only while it has no other setting. Remove mac_limit.",
        "interfaces.lag.uplink.ethertypes on a LAG: This is not tested on a switch. Remove ethertypes.",
    ]);
});

test("Circuit reads LLDP neighbors by the port names of the project", () => {
    const output = [
        "10GE1/0/2 has 1 neighbor(s):",
        "",
        "Neighbor index                     :1",
        "Chassis type                       :MAC Address",
        "Chassis ID                         :0000-5e00-5301",
        "Port ID subtype                    :Interface Name",
        "Port ID                            :XGigabitEthernet0/0/36",
        "Port description                   :Uplink   ",
        "System name                        :far-switch      ",
        "System description                 :Huawei Switch S6730-H48X6C",
        "Huawei Versatile Routing Platform Software",
        "Management address                 :192.0.2.29",
        "",
        "10GE1/0/3 has 0 neighbor(s)",
        "",
        "MEth0/0/0 has 1 neighbor(s):",
        "Port ID                            :ether1",
        "System name                        :lab-router",
        "",
        "40GE1/0/6 has 0 neighbor(s)",
    ].join("\r\n");

    expect(Vrp.neighborsOf(switchDevice, output)).toEqual([{ port: "sfp-2", system: "far-switch", remote_port: "XGigabitEthernet0/0/36" }]);
});

test("VRP rejects IPFIX, and sFlow with a sample rate that the switch does not accept", () => {
    const collectors = [{ address: "192.0.2.81" }] as const;
    const gaps = (flow_export: NonNullable<Device["monitoring"]>["flow_export"]) =>
        vrp
            .unsupported({ ...switchDevice, monitoring: { ...switchDevice.monitoring, flow_export } })
            .filter((gap) => gap.startsWith("monitoring.flow_export"));

    expect(gaps({ protocol: "ipfix", collectors })).toContain(
        "monitoring.flow_export.protocol ipfix: IPFIX is not tested on a switch. Write sflow or netflow-v9."
    );
    expect(gaps({ protocol: "sflow", collectors, sampling: 1000 })).toEqual([
        "monitoring.flow_export.sampling: The switch samples a maximum of one packet in 4096. Write a number from 4096 to 4294967295.",
    ]);
    expect(gaps({ protocol: "sflow", collectors, sampling: 4096 })).toEqual([]);
});

test("VRP rejects the port settings that Circuit cannot write, and a setting on a LAG member", () => {
    const [name] = Object.keys(switchDevice.interfaces?.ethernet ?? {});
    const ethernet = {
        ...switchDevice.interfaces?.ethernet,
        [name!]: { ...switchDevice.interfaces?.ethernet?.[name!], mtu: 9000, in_lag: "uplink", mac_limit: 4 },
    };
    const found = vrp.unsupported({
        ...switchDevice,
        interfaces: { ...switchDevice.interfaces, ethernet, bridge: { lan: {} } },
    } as unknown as Device);

    expect(found).toEqual(
        expect.arrayContaining([
            "interfaces.bridge.lan, a bridge: A bridge domain on a CloudEngine binds one VLAN without a VLAN interface. Remove the bridge.",
            `interfaces.ethernet.${name}.mtu: Circuit cannot set this on a VRP port at this time. Remove mtu.`,
            `interfaces.ethernet.${name}.mac_limit on a LAG member: A port joins an Eth-Trunk only while it has no other setting. Remove mac_limit.`,
        ])
    );
});

test("VRP rejects a receiver and a source with an IPv6 address, which we did not test", () => {
    const refused: Device = {
        ...switchDevice,
        system: { users: switchDevice.system!.users },
        monitoring: {
            syslog: [{ address: "2001:db8::81", level: "info" }],
            snmp: { ...switchDevice.monitoring?.snmp, allow: ["2001:db8::/48"], traps: [{ address: "2001:db8::82", user: "monitoring" }] },
        },
    };

    expect(vrp.unsupported(refused).filter((gap) => gap.includes("IPv6"))).toEqual([
        "monitoring.syslog 2001:db8::81: IPv6 is not tested on a switch. Write an IPv4 address.",
        "monitoring.snmp.allow 2001:db8::/48: IPv6 is not tested on a switch. Write an IPv4 prefix.",
        "monitoring.snmp.traps[0].address: IPv6 is not tested on a switch. Write an IPv4 address.",
    ]);
});

test("VRP gives the console a password only when the config has one", () => {
    const consoleOf = (device: Device) => /user-interface con 0\n[^#]*/.exec(vrp.render(device))?.[0];
    const management = { ...switchDevice.management, console: { password: { secret: "EXAMPLE_CONSOLE_PASSWORD" } } };

    expect(consoleOf({ ...switchDevice, management })).toContain(
        " authentication-mode password\n set authentication password cipher <secret:EXAMPLE_CONSOLE_PASSWORD>\n"
    );
    expect(consoleOf({ ...switchDevice, management: { ...management, console: undefined } })).toContain(" authentication-mode aaa\n");
});
