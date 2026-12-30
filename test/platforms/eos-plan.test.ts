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
            "100g-1": { description: "uplink", addresses: ["198.51.100.1/31"] },
            "100g-2": { trunk_vlans: ["default", "servers"] },
        },
    },
} as Device;

// The config as the DCS-7060CX-32S printed it after an apply, with its secrets hidden as a read hides them. It has a header, a `!` before each block, and the factory lines. The password is hashed with a salt of its own, and the community is in clear.
function printed(device: Device): string {
    const body = adapter
        .render(device)
        .trim()
        .split("\n")
        // A replacer function, as a replacement string would take `$6` for a group.
        .map((line) => line.replace(/secret sha512 \S+/, () => "secret sha512 $6$Lab$Hash").replace(/<secret:\w+>/, "lab-community"))
        .flatMap((line) => (line.startsWith("interface ") ? ["!", line] : [line]));
    const shown = ["! Command: show running-config", "no aaa root", "spanning-tree mode mstp", "no ip routing", ...body, "end"].join("\n");
    return adapter.scrubOutput!(shown);
}

test("the switch as it prints the config after an apply plans nothing", () => {
    const plan = adapter.plan(adapter.render(lab), printed(lab), { secrets: false, rollback: 10 });
    expect(plan.steps).toEqual([]);
});

test("a password, a key, or a secret named in free text stays as the switch prints it, so the plan empties", () => {
    const worded = {
        ...lab,
        system: { ...lab.system, banner: "Lab switch\nYour password and activity are logged" },
        monitoring: { ...lab.monitoring, snmp: { ...lab.monitoring!.snmp, location: "Rack 4, key room" } },
        interfaces: {
            ethernet: { ...lab.interfaces!.ethernet, "100g-1": { description: "to the key server", addresses: ["198.51.100.1/31"] } },
        },
    } as Device;

    expect(printed(worded)).toContain("   description to the key server\n");
    expect(printed(worded)).not.toContain("lab-community");
    expect(adapter.plan(adapter.render(worded), printed(worded), { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("a change shows only the lines that differ, and sends the whole config", () => {
    const changed = {
        ...lab,
        interfaces: {
            ethernet: { ...lab.interfaces!.ethernet, "100g-1": { description: "core-01 Ethernet1/1", addresses: ["198.51.100.1/31"] } },
        },
    } as Device;
    const desired = adapter.render(changed);
    const plan = adapter.plan(desired, printed(lab), { secrets: false, rollback: 10 });

    expect(plan.steps.flatMap((step) => step.show).filter((line) => !line.startsWith("="))).toEqual(["+ description core-01 Ethernet1/1"]);
    expect(plan.steps.flatMap((step) => step.send)).toEqual(desired.trim().split("\n"));
});

test("with --secrets, a password alone is enough to send the whole config", () => {
    expect(adapter.plan(adapter.render(lab), printed(lab), { secrets: true, rollback: 10 }).steps.flatMap((step) => step.send)).not.toEqual(
        []
    );
});

test("a banner compares as one setting, so a changed line in it plans its change", () => {
    const changed = { ...lab, system: { ...lab.system, banner: "Lab switch\nNo entry" } } as Device;
    const shown = adapter.plan(adapter.render(changed), printed(lab), { secrets: false, rollback: 10 }).steps.flatMap((step) => step.show);

    expect(shown).toContain('+ banner login "Lab switch\\nNo entry"');
    expect(shown).not.toContain("+ No entry");
});

test("a config without a user admin removes the factory's admin, which has no password", () => {
    const users = { noc: { role: "admin", password: { secret: "LAB_NOC_PASSWORD" } } };
    const withoutAdmin = { ...lab, connection: { ...lab.connection, user: "noc" }, system: { ...lab.system, users } } as Device;

    expect(adapter.render(withoutAdmin)).toContain("\nno username admin\n");
    expect(adapter.render(lab)).not.toContain("no username admin");
});

test("a trunk that carries VLAN 1 keeps its frames tagged", () => {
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
            "100g-1": { in_lag: "core" },
            "100g-2": { trunk_vlans: ["b", "a", "sync", "transit", "prov", "mgmt"] },
        },
        lag: { core: { id: 7, trunk_vlans: ["mgmt", "transit", "sync"] } },
    },
} as Device;

test("a trunk's consecutive VLANs render as EOS prints them, a run of two as a range already", () => {
    expect(adapter.render(trunks)).toContain("   switchport trunk allowed vlan 99-100,1000-1001,2000-2001\n");
    expect(adapter.render(trunks)).toContain("   switchport trunk allowed vlan 99,1000-1001\n");
    expect(adapter.plan(adapter.render(trunks), printed(trunks), { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("a trunk's VLANs compare as a set, so the same VLANs written another way plan nothing, and one VLAN too many does", () => {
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
            "100g-1": { in_lag: "core" },
            "100g-2": { in_lag: "core" },
            "100g-3": { access_vlan: "servers", mac_limit: 2, storm_control: { broadcast: { percent: 100 }, multicast: { pps: 500 } } },
        },
        lag: { core: { id: 7, trunk_vlans: ["servers"] } },
    },
} as Device;

test("a LAG's members join it by its number, and the LAG carries their VLANs", () => {
    const rendered = adapter.render(withLag);

    expect(rendered).toContain("interface Ethernet1/1\n   channel-group 7 mode active\ninterface Ethernet2/1\n");
    expect(rendered).toContain("interface Port-Channel7\n   switchport trunk allowed vlan 10\n   switchport mode trunk\n");
});

// EOS's own mode, shutdown, would take the port down when a second host shows up.
test("a MAC limit drops what is past it and keeps the port up", () => {
    expect(adapter.render(withLag)).toContain(
        "   switchport port-security violation protect\n   switchport port-security mac-address maximum 2\n"
    );
});

test("LLDP listed on a LAG runs on its members alone, and the switch keeps it on", () => {
    const rendered = adapter.render(withLag);

    expect(rendered).not.toContain("no lldp run");
    expect(rendered).toContain("interface Ethernet3/1\n   switchport access vlan 10\n");
    expect(rendered).toMatch(/interface Ethernet3\/1\n(   .*\n)*   no lldp transmit\n   no lldp receive\n/);
    expect(rendered).not.toMatch(/interface Ethernet1\/1\n(   .*\n)*   no lldp transmit/);
});

test("a storm-control percent EOS would round is refused, with what to write", () => {
    const rounded = {
        ...withLag,
        interfaces: {
            ...withLag.interfaces,
            ethernet: { "100g-3": { access_vlan: "servers", storm_control: { broadcast: { percent: 0.125 } } } },
        },
    } as Device;

    expect(adapter.unsupported(rounded)).toContain(
        "interfaces.ethernet.100g-3.storm_control.broadcast 0.125, EOS keeps 2 decimals of a percent: write 0.13"
    );
    expect(adapter.unsupported(withLag)).toEqual([]);
});

test("a switch without spanning tree is refused, as EOS keeps its own MSTP, and no switch has printed it off", () => {
    const { stp: _stp, ...withoutStp } = withLag.switching!;

    expect(adapter.unsupported({ ...withLag, switching: withoutStp } as Device)).toEqual([
        "switching.stp, absent while interfaces.ethernet.100g-3 switches: that means spanning tree is off, which Circuit doesn't build on EOS yet. Write stp: {} to keep EOS's own MSTP, or stp: { mode: \"rstp\" }",
    ]);
    // A routed switch runs no spanning tree on any port, so it needs none.
    expect(adapter.unsupported({ ...routed, switching: undefined } as Device)).toEqual([]);
});

test('a "?" or a line break in text EOS takes as typed is refused, as the CLI opens its help at a "?"', () => {
    const asked = {
        ...lab,
        system: { ...lab.system, banner: "Lab switch\nQuestions? Call the NOC" },
        routing: {
            vrfs: { novaram: { description: "Which tenant?" } },
            static_routes: [{ prefix: "203.0.113.0/24", next_hop: "198.51.100.0", description: "lab?" }],
        },
        monitoring: { ...lab.monitoring, snmp: { ...lab.monitoring!.snmp, contact: "NOC\nfloor 2", location: "Rack 4?" } },
        interfaces: {
            ethernet: { ...lab.interfaces!.ethernet, "100g-1": { description: "Uplink to core?", addresses: ["198.51.100.1/31"] } },
        },
    } as Device;
    const refused = (where: string) =>
        `${where}, a "?" or a line break, which the EOS CLI takes as help or as the end of the line: write it on one line without "?"`;

    expect(adapter.unsupported(asked)).toEqual([
        refused("interfaces.ethernet.100g-1.description"),
        refused("routing.vrfs.novaram.description"),
        refused("routing.static_routes[0].description"),
        refused("monitoring.snmp.contact"),
        refused("monitoring.snmp.location"),
        'system.banner, a "?", which the EOS CLI may take as help: write it without one',
    ]);
});

test("a LAG's member holds only its description, speed, LLDP, and LAG, so each of its own settings is refused", () => {
    const member = {
        ...withLag,
        routing: { vrfs: { novaram: {} } },
        interfaces: {
            ...withLag.interfaces,
            ethernet: {
                "100g-1": { in_lag: "core", mtu: 9000, stp: { edge: true }, storm_control: { broadcast: { percent: 5 } }, mac_limit: 2 },
                "100g-2": { in_lag: "core", vrf: "novaram", urpf: { ipv4: "loose" }, ipv6_ra: true, stp: false },
            },
        },
    } as Device;
    const refused = (port: string, key: string) =>
        `interfaces.ethernet.${port}.${key}, ${port} is in LAG core, which carries it on EOS: write it on the LAG`;

    expect(adapter.unsupported(member)).toEqual([
        ...["mtu", "stp", "storm_control", "mac_limit"].map((key) => refused("100g-1", key)),
        ...["stp", "vrf", "urpf", "ipv6_ra"].map((key) => refused("100g-2", key)),
    ]);
});

test("a DHCP relay on a LAG's member or on a GRE tunnel is refused, as neither block takes the relay", () => {
    const relayed = {
        ...withLag,
        interfaces: {
            ...withLag.interfaces,
            ethernet: { ...withLag.interfaces!.ethernet, "100g-4": { addresses: ["198.51.100.1/31"] } },
            gre: { "novaram-office": { local_address: "198.51.100.1", remote_address: "203.0.113.20", addresses: ["198.51.100.9/30"] } },
        },
        services: {
            dhcp_relay: {
                member: { interface: "100g-1", servers: ["192.0.2.53"] },
                office: { interface: "novaram-office", servers: ["192.0.2.53"] },
            },
        },
    } as Device;

    expect(adapter.unsupported(relayed)).toEqual([
        "services.dhcp_relay.member.interface, 100g-1 is in LAG core, which routes for it: write core",
        "services.dhcp_relay.office.interface, novaram-office is a GRE tunnel, and Circuit doesn't build a relay there on EOS yet: write a routed port, a LAG, or a VLAN interface",
    ]);
});

const routed = {
    ...lab,
    routing: {
        vrfs: { novaram: {} },
        static_routes: [{ prefix: "2001:db8:ff::/48", interface: "100g-1", next_hop: "fe80::1", vrf: "novaram" }],
    },
    interfaces: {
        ethernet: {
            "100g-1": { addresses: ["2001:db8:1::1/64"], vrf: "novaram" },
            "100g-2": { addresses: ["2001:db8:2::1/64"], ipv6_ra: { interval: 30, prefixes: [{ prefix: "2001:db8:2::/64" }] } },
        },
    },
} as Device;

// EOS sends router advertisements on every IPv6 link unless told not to, and Circuit's are off when not written.
test("a link with IPv6 sends no router advertisement unless the config says so", () => {
    const rendered = adapter.render(routed);

    expect(rendered).toMatch(/interface Ethernet1\/1\n(   .*\n)*   ipv6 nd ra disabled\n/);
    expect(rendered).toContain("   ipv6 address 2001:db8:2::1/64\n   ipv6 nd ra interval msec 30000\n   ipv6 nd prefix 2001:db8:2::/64\n");
});

test("a VRF routes its own family, and its routes name the interface on the switch", () => {
    const rendered = adapter.render(routed);

    expect(rendered).toContain("interface Ethernet1/1\n   no switchport\n   vrf novaram\n   ipv6 address 2001:db8:1::1/64\n");
    expect(rendered).toContain("\nipv6 unicast-routing vrf novaram\n");
    expect(rendered).toContain("\nipv6 route vrf novaram 2001:db8:ff::/48 Ethernet1/1 fe80::1\n");
});
