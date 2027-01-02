import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { NetworkChecks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Fixtures } from "../fixtures";

const CHECKS: Record<string, { checks: NetworkChecks; untrusted: string[] }> = {
    colocation: {
        checks: { exports_end_in_reject: true, native_vlans_are_dead_ends: true, untrusted_vlans: { filtering_devices: ["edge-01"] } },
        untrusted: ["transit", "ix"],
    },
    "edge-router": {
        checks: { exports_end_in_reject: true, untrusted_vlans: { filtering_devices: ["edge-01"] } },
        untrusted: ["transit", "ix"],
    },
    "ip-transit": {
        checks: { exports_end_in_reject: true, untrusted_vlans: { filtering_devices: ["edge-01"] } },
        untrusted: ["transit", "ix"],
    },
    "ix-transit": {
        checks: { exports_end_in_reject: true, untrusted_vlans: { filtering_devices: ["edge-01"] } },
        untrusted: ["transit", "ix"],
    },
    "regional-provider": {
        checks: {
            exports_end_in_reject: true,
            tunnels_outside_offered: true,
            native_vlans_are_dead_ends: true,
            untrusted_vlans: { filtering_devices: ["edge-a1", "edge-a2", "edge-b1"] },
        },
        untrusted: ["transit-a", "transit-b", "transit-c", "ix"],
    },
};

const markUntrusted = (device: Device, untrusted: readonly string[]): Device => ({
    ...device,
    switching: device.switching && {
        ...device.switching,
        vlans: Object.fromEntries(
            Object.entries(device.switching.vlans ?? {}).map(([name, vlan]) => [
                name,
                untrusted.includes(name) ? { ...vlan!, untrusted: true } : vlan,
            ])
        ),
    },
});

const groups = new Map<string, string[]>();
for (const name of Fixtures.names()) {
    const group = name.split("--")[0]!;
    groups.set(group, [...(groups.get(group) ?? []), name]);
}

const REFUSED_SINCE: Record<string, string[]> = {
    platforms: [
        "routeros cannot use routing.vrfs.guests: An interface has this name, and RouterOS makes an interface with the name of each VRF. Give one of them a different name.",
    ],
};

for (const [group, names] of groups) {
    test(`${group} has no validation errors`, () => {
        const { checks, untrusted } = CHECKS[group] ?? { checks: undefined, untrusted: [] };
        const devices = names.map((name) => markUntrusted(Fixtures.device(name), untrusted));

        const errors = Checks.run(devices, checks).filter((finding) => finding.level === "error");
        expect(errors.map((finding) => finding.message)).toEqual(REFUSED_SINCE[group] ?? []);
    });
}

test("a field that the platform does not render is an error", () => {
    const router = Fixtures.device("platforms--example-router");
    const switchDevice = Fixtures.device("platforms--example-switch");
    const coreSwitch = Fixtures.device("platforms--example-core-switch");
    const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");
    const firewall = Fixtures.device("platforms--example-firewall");

    const unsupported = (device: Device) =>
        Checks.run([device], undefined)
            .filter((finding) => finding.device === device.name && finding.message.startsWith(`${device.platform} cannot use `))
            .map((finding) => finding.message.slice(`${device.platform} cannot use `.length));

    const switchGaps = (device: Device): Device => ({
        ...device,
        system: {
            ...device.system,
            users: {
                ...device.system?.users,
                operator: { ...device.system!.users!.operator!, description: "Someone", ssh_keys: ["ssh-ed25519 AAAA key"] },
            },
            ip_stack: { syn_cookies: true },
        },
        management: { ...device.management, ssh: { allow: ["198.51.100.0/24"], port: 2222 } },
        monitoring: { ...device.monitoring, snmp: { ...device.monitoring!.snmp!, allow: ["198.51.100.0/24"] } },
    });

    for (const device of [switchDevice, coreSwitch]) {
        expect(unsupported(switchGaps(device))).toEqual(
            expect.arrayContaining([
                "management.ssh.allow: On this platform, each service uses management.allow. Remove it.",
                "management.ssh.port",
                "system.users.operator.description",
                "system.ip_stack",
            ])
        );
        expect(unsupported(switchGaps(device))).toContain(
            device.platform === "vrp"
                ? "system.users.operator.ssh_keys[0]: The switch accepts only RSA keys. Write an RSA key."
                : "system.users.operator.ssh_keys: A key on this platform belongs to no user, and one setting disables password logins for all users. Remove ssh_keys."
        );
    }

    const raisecom: Device = {
        ...coreSwitch,
        switching: { ...coreSwitch.switching, vlans: { ...coreSwitch.switching?.vlans, servers: { id: 20, description: "Servers" } } },
        interfaces: {
            ...coreSwitch.interfaces,
            vlan_interface: {
                ...coreSwitch.interfaces?.vlan_interface,
                management: { vlan: "management", addresses: ["192.0.2.3/24", "2001:db8::3/64"], mtu: 9000 },
            },
        },
        routing: { static_routes: [{ prefix: "2001:db8:1::/48", next_hop: "2001:db8::1", description: "Away" }] },
    };
    expect(unsupported(raisecom)).toEqual(
        expect.arrayContaining([
            "switching.vlans.servers.description",
            "interfaces.vlan_interface.management.mtu",
            "interfaces.vlan_interface.management.addresses 2001:db8::3/64: Circuit writes only IPv4 addresses on Raisecom ROS. Remove this address.",
            "routing.static_routes 2001:db8:1::/48: A static route on this platform has only an IPv4 next_hop or blackhole. Write one of them, or remove this route.",
            "routing.static_routes 2001:db8:1::/48 description and distance: Circuit does not build them on Raisecom ROS at this time. Remove them.",
        ])
    );

    const routing = aggregationSwitch.routing!;
    const bgp = routing.bgp!;
    const junos: Device = {
        ...aggregationSwitch,
        system: {
            ...aggregationSwitch.system,
            users: {
                ...aggregationSwitch.system?.users,
                operator: { role: "operator", password: { secret: "EXAMPLE_OPERATOR_PASSWORD" } },
            },
        },
        interfaces: {
            ...aggregationSwitch.interfaces,
            ethernet: {
                ...aggregationSwitch.interfaces?.ethernet,
                "sfp-4": { access_vlan: "servers", ingress_acl: "by-vlan", storm_control: { broadcast: { pps: 1000 } } },
            },
        },
        switching: { ...aggregationSwitch.switching, acls: { "by-vlan": [{ if: { vlan: "servers" }, then: "drop" }] } },
        services: {
            ...aggregationSwitch.services,
            dhcp_relay: { ...aggregationSwitch.services?.dhcp_relay, management: { interface: "management", servers: ["192.0.2.67"] } },
        },
        routing: {
            ...routing,
            static_routes: [{ prefix: "192.0.2.128/25", next_hop: "192.0.2.1", description: "Away" }],
            bgp: {
                ...bgp,
                neighbors: { ...bgp.neighbors, "transit-1": { ...bgp.neighbors!["transit-1"]!, role: "provider", keepalive: 30 } },
            },
        },
    };
    expect(unsupported(junos)).toEqual(
        expect.arrayContaining([
            "system.users.operator: Junos keeps this name for a system account. Write a different name.",
            "switching.acls.by-vlan: A rule matches a VLAN, and a filter on port sfp-4 cannot do this. Remove vlan from the rule.",
            "interfaces.ethernet.sfp-4.storm_control: Junos accepts a limit in percent, not in pps. Write percent.",
            "services.dhcp_server.management.interface: The interface also has a DHCP relay, and Junos cannot run the two there. Remove one of them.",
            "routing.static_routes 192.0.2.128/25 description: Circuit does not write it on Junos. Remove it.",
            "routing.bgp.neighbors.transit-1.role: Junos 21.4 has no BGP roles, and a QFX5100 rejects otc-local-role. Juniper has them from 25.2R1. Remove role.",
            "routing.bgp.neighbors.transit-1.keepalive: Junos always uses a third of hold_time. Remove it.",
        ])
    );

    const bonded: Device = {
        ...router,
        interfaces: { ...router.interfaces, lag: { ...router.interfaces?.lag, uplink: { stp: { cost: 10 } } } },
    };
    expect(unsupported(bonded)).toContain("interfaces.lag.uplink.stp: Circuit does not build this key on a LAG. Remove stp.");

    const fortios: Device = {
        ...firewall,
        interfaces: {
            ...firewall.interfaces,
            ethernet: { ...firewall.interfaces?.ethernet, "sfp-3": { access_vlan: "guests" }, "sfp-4": { trunk_vlans: ["servers"] } },
            gre: {
                ...firewall.interfaces?.gre,
                tunnel: { local_address: "203.0.113.10", remote_address: "203.0.113.20", addresses: ["10.0.0.1/30"] },
            },
            wireguard: { peers: { listen_port: 51820, private_key: { secret: "EXAMPLE_WIREGUARD_KEY" } } },
        },
        management: { ...firewall.management, console: { password: { secret: "EXAMPLE_CONSOLE_PASSWORD" } } },
        firewall: {
            ...firewall.firewall,
            filter: { ...firewall.firewall!.filter, output: { default_action: "drop" } },
            untracked: ["198.51.100.0/24"],
        },
    };
    expect(unsupported(fortios)).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.sfp-3.access_vlan: FortiOS routes all ports, and does not switch. Remove it.",
            "interfaces.ethernet.sfp-4.trunk_vlans servers: A different port or LAG also has this VLAN. Keep it on only one of them.",
            "interfaces.vlan_interface.servers: Exactly one port or LAG must have VLAN servers in its trunk_vlans. Write the VLAN on only that port or LAG.",
            "interfaces.gre.tunnel.addresses: An IPv4 address on a tunnel must have a peer. Write address and peer_address.",
            "interfaces.wireguard.peers, a wireguard: FortiOS has no WireGuard. Use interfaces.ipsec.",
            "management.console: The console of FortiOS uses the users of the device. Remove console.",
            "firewall.filter.output: FortiOS does not filter the traffic that the device sends. Remove output.",
            "firewall.untracked: FortiOS tracks all sessions. Remove untracked.",
        ])
    );

    const fw = firewall.firewall!;
    const narrow: Device = {
        ...firewall,
        interfaces: {
            ...firewall.interfaces,
            gre: {
                ...firewall.interfaces?.gre,
                partner: {
                    ...firewall.interfaces!.gre!.partner!,
                    addresses: [{ address: "2001:db8:ffee::1/127", peer_address: "2001:db8:ffee::" }],
                },
            },
            loopback: { ...firewall.interfaces?.loopback, bare: {} },
        },
        management: { ...firewall.management, native_protocol: { port: 8013 } },
        monitoring: {
            ...firewall.monitoring,
            flow_export: { ...firewall.monitoring!.flow_export!, sampling: undefined, interfaces: ["uplink", "partner"] },
        },
        routing: {
            ...firewall.routing,
            ospf: { ...firewall.routing!.ospf!, areas: { "0.0.0.0": { interfaces: { bare: {} } } } },
            policies: { ...firewall.routing?.policies, MIXED: [{ if: { prefix: "192.0.2.0/24", prefix_set: "ours" }, then: "accept" }] },
        },
        firewall: {
            ...fw,
            filter: {
                ...fw.filter,
                forward: {
                    default_action: "drop",
                    rules: [{ if: { src: "192.0.2.0/24", src_address_set: "management" }, then: "accept" }],
                },
            },
            nat: {
                ...fw.nat,
                source: [
                    { if: { src: "198.51.100.32/27", out_interface: "uplink" }, then: "snat", to_address: "203.0.113.11", to_port: 2000 },
                ],
            },
        },
    };
    expect(unsupported(narrow)).toEqual(
        expect.arrayContaining([
            "interfaces.gre.partner.addresses: FortiOS has no peer for an IPv6 address. Write only the address.",
            "management.native_protocol.port: The access for FortiManager always uses port 541. Remove port.",
            "monitoring.flow_export.sampling: On FortiOS, sFlow must have a sample rate from 10 to 99999. Write sampling.",
            "monitoring.flow_export.interfaces partner, a tunnel: FortiOS cannot sample a tunnel. Write the interface through which the tunnel goes.",
            "routing.ospf on bare: This interface has no IPv4 address, and OSPF must have one. Write an IPv4 address.",
            "routing.policies.MIXED[0].if.prefix with prefix_set: Circuit writes only one of the two in a route map rule of FortiOS. Remove one.",
            "firewall.filter.forward.rules[0].if: One side has a prefix and an address set. Write only one of the two.",
            "firewall.nat.source[0].to_port without if.src_port: FortiOS changes a port only for a rule that matches a source port. Write if.src_port.",
        ])
    );
});
