import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

const adapter = Platforms.get("eos");

const lab = {
    name: "lab-7060",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    system: {
        banner: "Lab switch\nAuthorized access only",
        users: { admin: { role: "admin", password: { secret: "LAB_ADMIN_PASSWORD" } } },
    },
    monitoring: { snmp: { community: { secret: "LAB_SNMP_COMMUNITY" } }, syslog: [{ address: "192.0.2.10", level: "info" }] },
    management: { ssh: {} },
    switching: { vlans: { default: { id: 1 }, servers: { id: 10 } }, stp: {}, lldp: true },
    interfaces: {
        ethernet: {
            "qsfp-1": { description: "uplink", addresses: ["198.51.100.1/31"] },
            "qsfp-2": { trunk_vlans: ["default", "servers"] },
        },
    },
} as Device;

function printed(device: Device): string {
    const body = adapter
        .render(device)
        .trim()
        .split("\n")
        .map((line) => line.replace(/secret sha512 \S+/, () => "secret sha512 $6$Lab$Hash").replace(/<secret:\w+>/, "lab-community"))
        .flatMap((line) => (line.startsWith("interface ") ? ["!", line] : [line]));
    const shown = ["! Command: show running-config", "no aaa root", "spanning-tree mode mstp", "no ip routing", ...body, "end"].join("\n");
    return adapter.scrubOutput!(shown);
}

test("the config that the switch prints after an apply gives an empty plan", () => {
    const plan = adapter.plan(adapter.render(lab), printed(lab), { secrets: false, rollback: 10 });
    expect(plan.steps).toEqual([]);
});

test("text that contains the words password, key, or secret stays as the switch prints it, thus the plan is empty", () => {
    const worded = {
        ...lab,
        system: { ...lab.system, banner: "Lab switch\nYour password and activity are logged" },
        monitoring: { ...lab.monitoring, snmp: { ...lab.monitoring!.snmp, location: "Rack 4, key room" } },
        interfaces: {
            ethernet: { ...lab.interfaces!.ethernet, "qsfp-1": { description: "to the key server", addresses: ["198.51.100.1/31"] } },
        },
    } as Device;

    expect(printed(worded)).toContain("   description to the key server\n");
    expect(printed(worded)).not.toContain("lab-community");
    expect(adapter.plan(adapter.render(worded), printed(worded), { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("a change shows only the lines that are different, and sends the full config", () => {
    const changed = {
        ...lab,
        interfaces: {
            ethernet: { ...lab.interfaces!.ethernet, "qsfp-1": { description: "core-01 Ethernet1/1", addresses: ["198.51.100.1/31"] } },
        },
    } as Device;
    const desired = adapter.render(changed);
    const plan = adapter.plan(desired, printed(lab), { secrets: false, rollback: 10 });

    expect(plan.steps.flatMap((step) => step.show).filter((line) => !line.startsWith("="))).toEqual(["+ description core-01 Ethernet1/1"]);
    expect(plan.steps.flatMap((step) => step.send)).toEqual(desired.trim().split("\n"));
});

test("with --secrets, a password is enough to send the full config", () => {
    expect(adapter.plan(adapter.render(lab), printed(lab), { secrets: true, rollback: 10 }).steps.flatMap((step) => step.send)).not.toEqual(
        []
    );
});

const licensed = {
    ...lab,
    system: {
        ...lab.system,
        unsupported_transceivers: { licensee: { secret: "LAB_LICENSEE" }, key: { secret: "LAB_TRANSCEIVER_KEY" } },
    },
} as Device;
const LICENSE = "service unsupported-transceiver <secret:LAB_LICENSEE> <secret:LAB_TRANSCEIVER_KEY>";

test("a switch that holds the license for unsupported transceivers gives an empty plan, and each apply sends it again", () => {
    const held = printed(licensed);

    expect(adapter.render(licensed).split("\n")).toContain(LICENSE);
    expect(held).toContain("\nservice unsupported-transceiver <redacted>\n");
    expect(adapter.plan(adapter.render(licensed), held, { secrets: false, rollback: 10 }).steps).toEqual([]);

    const fromLab = adapter.plan(adapter.render(licensed), printed(lab), { secrets: false, rollback: 10 }).steps;
    expect(fromLab[0]!.show).toEqual([`+ ${LICENSE}`]);
    expect(fromLab.at(-1)!.send).toContain(LICENSE);
});

test("with --secrets, the plan contains the license that the switch has", () => {
    const { steps } = adapter.plan(adapter.render(licensed), printed(licensed), { secrets: true, rollback: 10 });
    expect(steps[0]!.show).toContain(`+ ${LICENSE}`);
});

test("a config without the license for unsupported transceivers plans its removal, and does not show its values", () => {
    const shown = adapter.plan(adapter.render(lab), printed(licensed), { secrets: false, rollback: 10 }).steps[0]!.show;
    expect(shown).toEqual(["- service unsupported-transceiver <redacted>"]);
});

test("a banner is one setting, thus a different line in it plans its change", () => {
    const changed = { ...lab, system: { ...lab.system, banner: "Lab switch\nNo entry" } } as Device;
    const shown = adapter.plan(adapter.render(changed), printed(lab), { secrets: false, rollback: 10 }).steps.flatMap((step) => step.show);

    expect(shown).toContain('+ banner login "Lab switch\\nNo entry"');
    expect(shown).not.toContain("+ No entry");
});

test("a config without a user admin removes the factory user admin, which has no password", () => {
    const users = { noc: { role: "admin", password: { secret: "LAB_NOC_PASSWORD" } } };
    const withoutAdmin = { ...lab, connection: { ...lab.connection, user: "noc" }, system: { ...lab.system, users } } as Device;

    expect(adapter.render(withoutAdmin)).toContain("\nno username admin\n");
    expect(adapter.render(lab)).not.toContain("no username admin");
});

test("a trunk with VLAN 1 keeps the tag on its frames", () => {
    expect(adapter.render(lab)).toContain(
        "interface Ethernet2/1\n   switchport trunk native vlan tag\n   switchport trunk allowed vlan 1,10\n"
    );
});

const trunks = {
    ...lab,
    switching: {
        ...lab.switching,
        vlans: { mgmt: { id: 99 }, prov: { id: 100 }, transit: { id: 1000 }, sync: { id: 1001 }, a: { id: 2000 }, b: { id: 2001 } },
    },
    interfaces: {
        ethernet: {
            "qsfp-1": { in_lag: "core" },
            "qsfp-2": { trunk_vlans: ["b", "a", "sync", "transit", "prov", "mgmt"] },
        },
        lag: { core: { id: 7, trunk_vlans: ["mgmt", "transit", "sync"] } },
    },
} as Device;

test("the VLANs of a trunk that are in sequence print as a range, also when the range has only two", () => {
    expect(adapter.render(trunks)).toContain("   switchport trunk allowed vlan 99-100,1000-1001,2000-2001\n");
    expect(adapter.render(trunks)).toContain("   switchport trunk allowed vlan 99,1000-1001\n");
    expect(adapter.plan(adapter.render(trunks), printed(trunks), { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("the VLANs of a trunk are a set, thus a different sequence plans no change, and one more VLAN plans a change", () => {
    const shown = (list: string) => {
        const current = printed(trunks).replace("99-100,1000-1001,2000-2001", list);
        const { steps } = adapter.plan(adapter.render(trunks), current, { secrets: false, rollback: 10 });
        return steps.flatMap((step) => step.show).filter((line) => !line.startsWith("="));
    };

    expect(shown("99,100,1000,1001,2000,2001")).toEqual([]);
    expect(shown("99-101,1000-1001,2000-2001")).toEqual(["+ switchport trunk allowed vlan 99-100,1000-1001,2000-2001"]);
});

const withLag = {
    ...lab,
    switching: { ...lab.switching, lldp: { interfaces: ["core"] } },
    interfaces: {
        ethernet: {
            "qsfp-1": { in_lag: "core" },
            "qsfp-2": { in_lag: "core" },
            "qsfp-3": { access_vlan: "servers", mac_limit: 2, storm_control: { broadcast: { percent: 100 }, multicast: { pps: 500 } } },
        },
        lag: { core: { id: 7, trunk_vlans: ["servers"] } },
    },
} as Device;

test("the members of a LAG join it by its number, and the LAG has their VLANs", () => {
    const rendered = adapter.render(withLag);

    expect(rendered).toContain("interface Ethernet1/1\n   channel-group 7 mode active\ninterface Ethernet2/1\n");
    expect(rendered).toContain("interface Port-Channel7\n   switchport trunk allowed vlan 10\n   switchport mode trunk\n");
});

test("a MAC limit drops the frames above it, and the port stays up", () => {
    expect(adapter.render(withLag)).toContain(
        "   switchport port-security violation protect\n   switchport port-security mac-address maximum 2\n"
    );
});

test("LLDP on a LAG runs only on its members, and the switch keeps it on", () => {
    const rendered = adapter.render(withLag);

    expect(rendered).not.toContain("no lldp run");
    expect(rendered).toContain("interface Ethernet3/1\n   switchport access vlan 10\n");
    expect(rendered).toMatch(/interface Ethernet3\/1\n(   .*\n)*   no lldp transmit\n   no lldp receive\n/);
    expect(rendered).not.toMatch(/interface Ethernet1\/1\n(   .*\n)*   no lldp transmit/);
});

test("Circuit rejects a storm-control percent that EOS rounds, and tells the user the correction", () => {
    const rounded = {
        ...withLag,
        interfaces: {
            ...withLag.interfaces,
            ethernet: { "qsfp-3": { access_vlan: "servers", storm_control: { broadcast: { percent: 0.125 } } } },
        },
    } as Device;

    expect(adapter.unsupported(rounded)).toContain(
        "interfaces.ethernet.qsfp-3.storm_control.broadcast 0.125: EOS keeps 2 decimals of a percent. Write 0.13."
    );
    expect(adapter.unsupported(withLag)).toEqual([]);
});

test("a switch without spanning tree in its config disables it, because EOS starts MSTP from the factory default", () => {
    const { stp: _stp, ...withoutStp } = withLag.switching!;
    const device = { ...withLag, switching: withoutStp } as Device;
    const config = adapter.render(device);

    expect(adapter.unsupported(device)).toEqual([]);
    expect(adapter.experimental!(device)).toEqual(["switching without switching.stp"]);
    expect(config.split("\n")).toContain("spanning-tree mode none");
    expect(adapter.plan(config, adapter.render(withLag), { secrets: false, rollback: 10 }).steps[0]!.show).toContain(
        "+ spanning-tree mode none"
    );
    expect(adapter.render(withLag)).not.toContain("spanning-tree mode none");
    expect(adapter.render({ ...routed, switching: undefined } as Device)).not.toContain("spanning-tree");
});

test('Circuit rejects a "?" or a line break in text, because a "?" opens the help of the EOS CLI', () => {
    const asked = {
        ...lab,
        system: { ...lab.system, banner: "Lab switch\nQuestions? Call the NOC" },
        routing: {
            vrfs: { novaram: { description: "Which tenant?" } },
            static_routes: [{ prefix: "203.0.113.0/24", next_hop: "198.51.100.0", description: "lab?" }],
        },
        monitoring: { ...lab.monitoring, snmp: { ...lab.monitoring!.snmp, contact: "NOC\nfloor 2", location: "Rack 4?" } },
        interfaces: {
            ethernet: { ...lab.interfaces!.ethernet, "qsfp-1": { description: "Uplink to core?", addresses: ["198.51.100.1/31"] } },
        },
    } as Device;
    const refused = (where: string) =>
        `${where}: The EOS CLI reads a "?" as help, and a line break as the end of the line. Write it on one line without "?".`;

    expect(adapter.unsupported(asked)).toEqual([
        refused("interfaces.ethernet.qsfp-1.description"),
        refused("routing.vrfs.novaram.description"),
        refused("routing.static_routes[0].description"),
        refused("monitoring.snmp.contact"),
        refused("monitoring.snmp.location"),
        `system.banner: The EOS CLI can read a "?" as help. Write it without "?".`,
    ]);
});

test("a LAG member has only its description, speed, LLDP, and LAG, thus Circuit rejects its other settings", () => {
    const member = {
        ...withLag,
        routing: { vrfs: { novaram: {} } },
        interfaces: {
            ...withLag.interfaces,
            ethernet: {
                "qsfp-1": { in_lag: "core", mtu: 9000, stp: { edge: true }, storm_control: { broadcast: { percent: 5 } }, mac_limit: 2 },
                "qsfp-2": { in_lag: "core", vrf: "novaram", urpf: { ipv4: "loose" }, ipv6_ra: true, stp: false },
            },
        },
    } as Device;
    const refused = (port: string, key: string) =>
        `interfaces.ethernet.${port}.${key}: ${port} is in LAG core, and on EOS the LAG has this setting. Write it on the LAG.`;

    expect(adapter.unsupported(member)).toEqual([
        ...["mtu", "stp", "storm_control", "mac_limit"].map((key) => refused("qsfp-1", key)),
        ...["stp", "vrf", "urpf", "ipv6_ra"].map((key) => refused("qsfp-2", key)),
    ]);
});

test("Circuit rejects a DHCP relay on a LAG member or on a GRE tunnel", () => {
    const relayed = {
        ...withLag,
        interfaces: {
            ...withLag.interfaces,
            ethernet: { ...withLag.interfaces!.ethernet, "qsfp-4": { addresses: ["198.51.100.1/31"] } },
            gre: { "novaram-office": { local_address: "198.51.100.1", remote_address: "203.0.113.20", addresses: ["198.51.100.9/30"] } },
        },
        services: {
            dhcp_relay: {
                member: { interface: "qsfp-1", servers: ["192.0.2.53"] },
                office: { interface: "novaram-office", servers: ["192.0.2.53"] },
            },
        },
    } as Device;

    expect(adapter.unsupported(relayed)).toEqual([
        "services.dhcp_relay.member.interface: qsfp-1 is in LAG core, and the LAG routes for it. Write core.",
        "services.dhcp_relay.office.interface: novaram-office is a GRE tunnel, and Circuit does not build a relay there on EOS at this time. Write a port that routes, a LAG, or a VLAN interface.",
    ]);
});

const routed = {
    ...lab,
    routing: {
        vrfs: { novaram: {} },
        static_routes: [{ prefix: "2001:db8:ff::/48", interface: "qsfp-1", next_hop: "fe80::1", vrf: "novaram" }],
    },
    interfaces: {
        ethernet: {
            "qsfp-1": { addresses: ["2001:db8:1::1/64"], vrf: "novaram" },
            "qsfp-2": { addresses: ["2001:db8:2::1/64"], ipv6_ra: { interval: 30, prefixes: [{ prefix: "2001:db8:2::/64" }] } },
        },
    },
} as Device;

test("a link with IPv6 sends no router advertisement unless the config has it", () => {
    const rendered = adapter.render(routed);

    expect(rendered).toMatch(/interface Ethernet1\/1\n(   .*\n)*   ipv6 nd ra disabled\n/);
    expect(rendered).toContain("   ipv6 address 2001:db8:2::1/64\n   ipv6 nd ra interval msec 30000\n   ipv6 nd prefix 2001:db8:2::/64\n");
});

test("a VRF routes its family, and its routes have the interface name of the switch", () => {
    const rendered = adapter.render(routed);

    expect(rendered).toContain("interface Ethernet1/1\n   no switchport\n   vrf novaram\n   ipv6 address 2001:db8:1::1/64\n");
    expect(rendered).toContain("\nipv6 unicast-routing vrf novaram\n");
    expect(rendered).toContain("\nipv6 route vrf novaram 2001:db8:ff::/48 Ethernet1/1 fe80::1\n");
});

const blockOf = (device: Device, name: string) => {
    const lines = adapter.render(device).split("\n");
    const start = lines.indexOf(`interface ${name}`) + 1;
    const length = lines.slice(start).findIndex((line) => !line.startsWith("   "));
    return lines.slice(start, start + length).map((line) => line.trim());
};

const gateway = {
    ...lab,
    switching: { ...lab.switching, vlans: { ...lab.switching!.vlans, guests: { id: 20 } } },
    routing: { vrfs: { novaram: {} } },
    services: {
        dhcp_relay: { servers: { interface: "servers", servers: ["203.0.113.53", "2001:DB8::53"], relay_agent_information: true } },
    },
    interfaces: {
        ...lab.interfaces,
        loopback: {
            core: { description: "Router ID", addresses: ["192.0.2.1/32", "2001:DB8::1/128"] },
            guests: { addresses: ["192.0.2.2/32"], vrf: "novaram" },
        },
        vlan_interface: {
            servers: { vlan: "servers", description: "Server gateway", mtu: 9000, addresses: ["198.51.100.65/26"] },
            guests: { vlan: "guests", addresses: ["198.51.100.129/26"], vrf: "novaram" },
        },
    },
} as Device;

test("a loopback has its number in the config, and a VLAN interface has the ID of its VLAN", () => {
    expect(blockOf(gateway, "Loopback0")).toEqual(["description Router ID", "ip address 192.0.2.1/32", "ipv6 address 2001:db8::1/128"]);
    expect(blockOf(gateway, "Loopback1")).toEqual(["vrf novaram", "ip address 192.0.2.2/32"]);
    expect(blockOf(gateway, "Vlan20")).toEqual(["vrf novaram", "ip address 198.51.100.129/26"]);
});

test("a DHCP relay has its servers on the interface, by family, and Option 82 is one setting of the switch", () => {
    expect(blockOf(gateway, "Vlan10")).toEqual([
        "description Server gateway",
        "mtu 9000",
        "ip address 198.51.100.65/26",
        "ip helper-address 203.0.113.53",
        "ipv6 dhcp relay destination 2001:db8::53",
    ]);
    expect(adapter.render(gateway).split("\n")).toContain("ip dhcp relay information option");
    expect(adapter.unsupported(gateway)).toEqual([]);
});

const withPort = (port: object, rest: object = {}) =>
    ({ ...lab, ...rest, interfaces: { ethernet: { "qsfp-1": port } } }) as unknown as Device;

test("a port that routes has its MTU, its addresses with IPv4 first, and uRPF for each family", () => {
    const port = {
        mtu: 9000,
        addresses: ["2001:db8:1::1/64", "198.51.100.1/31", "198.51.100.9/30"],
        urpf: { ipv4: "strict", ipv6: "loose" },
        ipv6_ra: true,
    };

    expect(blockOf(withPort(port), "Ethernet1/1")).toEqual([
        "mtu 9000",
        "no switchport",
        "ip address 198.51.100.1/31",
        "ip address 198.51.100.9/30 secondary",
        "ipv6 address 2001:db8:1::1/64",
        "ip verify unicast source reachable-via rx",
        "ipv6 verify unicast source reachable-via any",
    ]);
});

test("router advertisements and VRRP print only the values that are not the default of EOS", () => {
    const address = "2001:db8:1::1/64";
    const vrrp = { id: 7, address: "198.51.100.3" };
    const lines = (ipv6_ra: object, group: object) =>
        blockOf(withPort({ addresses: ["198.51.100.1/29", address], ipv6_ra, vrrp: [{ ...vrrp, ...group }] }), "Ethernet1/1").slice(3);
    const always = ["no vrrp 7 peer authentication", "vrrp 7 ipv4 198.51.100.3"];

    expect(lines({ interval: 200, lifetime: 1800 }, { priority: 100, interval: 1, preempt: true })).toEqual(always);
    expect(
        lines(
            {
                interval: 30,
                lifetime: 90,
                managed: true,
                other_config: true,
                dns_servers: ["2001:db8::53"],
                dns_search_list: ["terramix.example"],
            },
            { priority: 200, interval: 5 }
        )
    ).toEqual([
        "ipv6 nd ra interval msec 30000",
        "ipv6 nd ra lifetime 90",
        "ipv6 nd managed-config-flag",
        "ipv6 nd other-config-flag",
        "ipv6 nd ra dns-server 2001:db8::53",
        "ipv6 nd ra dns-suffix terramix.example",
        "vrrp 7 priority-level 200",
        "vrrp 7 advertisement interval 5",
        "no vrrp 7 preempt",
        ...always,
    ]);
});

test("the spanning tree of a port prints only the settings that are not the default of EOS", () => {
    const lines = (stp: unknown) => blockOf(withPort({ access_vlan: "servers", stp }), "Ethernet1/1").slice(1);

    expect(lines(true)).toEqual([]);
    expect(lines({ priority: 128 })).toEqual([]);
    expect(lines(false)).toEqual(["spanning-tree bpdufilter enable"]);
    expect(lines({ edge: false, guard: "root" })).toEqual(["no spanning-tree portfast auto", "spanning-tree guard root"]);
    expect(lines({ edge: true, bpdu_guard: true, cost: 2000, priority: 64 })).toEqual([
        "spanning-tree portfast",
        "spanning-tree bpduguard enable",
        "spanning-tree cost 2000",
        "spanning-tree port-priority 64",
    ]);
});

test("a port that is not in the config is down, and VLAN 1 of the factory does not print", () => {
    expect(blockOf(lab, "Ethernet3/1")).toEqual(["shutdown"]);
    expect(blockOf(withPort({ access_vlan: "default" }), "Ethernet1/1")).toEqual([]);
    expect(adapter.render(lab)).not.toContain("\nvlan 1\n");
    expect(adapter.render(lab)).toContain("\nvlan 10\n   name servers\n");
});

test("LLDP is off on the full switch when no port runs it", () => {
    expect(adapter.render(lab)).not.toContain("lldp");
    expect(adapter.render({ ...lab, switching: { ...lab.switching, lldp: undefined } } as Device)).toContain("\nno lldp run\n");
});

test("an address on only the management port does not start IP routing", () => {
    const managed = { ...lab, interfaces: { ethernet: { "mgmt-1": { addresses: ["192.0.2.60/24"] } } } } as unknown as Device;

    expect(adapter.render(managed)).not.toContain("ip routing");
    expect(adapter.render(lab)).toContain("\nip routing\n");
});

test("MSTP sets its priority on instance 0, and RSTP on the switch", () => {
    const line = (stp: object) =>
        adapter
            .render({ ...lab, switching: { ...lab.switching, stp } } as Device)
            .split("\n")
            .find((text) => text.includes("priority"));

    expect(line({ priority: 4096 })).toBe("spanning-tree mst 0 priority 4096");
    expect(line({ mode: "rstp", priority: 4096 })).toBe("spanning-tree priority 4096");
});

test("Circuit rejects values that EOS cannot use on a port, a LAG, a banner, and a route", () => {
    const rejected = {
        ...lab,
        system: { banner: "Lab switch\nEOF" },
        switching: { ...lab.switching, stp: { mode: "stp" }, lldp: { interfaces: ["servers"] } },
        routing: { static_routes: [{ prefix: "2001:db8:ff::/48", next_hop: "fe80::1", description: "to novaram" }] },
        interfaces: {
            ethernet: {
                "qsfp-1": { speed: "10g", mtu: 9000, access_vlan: "servers" },
                "qsfp-2": { addresses: ["2001:db8:1::1/64"], ipv6_ra: { prefixes: [{ prefix: "2001:db8:1::/64", valid_lifetime: 600 }] } },
                "mgmt-1": { mtu: 9000 },
            },
            lag: { core: { id: 7, mode: "round_robin", mtu: 9000, trunk_vlans: ["servers"] } },
        },
    } as unknown as Device;

    expect(adapter.unsupported(rejected).map((message) => message.split(": ")[0])).toEqual([
        "system.banner",
        "switching.stp.mode stp",
        "switching.lldp.interfaces",
        "interfaces.lag.core.mode round_robin",
        "interfaces.lag.core.mtu",
        "interfaces.ethernet.qsfp-1.speed 10g",
        "interfaces.ethernet.qsfp-1.mtu",
        "interfaces.ethernet.mgmt-1.mtu",
        "interfaces.ethernet.qsfp-2.ipv6_ra.prefixes[0]",
        "routing.static_routes[0].next_hop",
        "routing.static_routes[0].description",
    ]);
});
