import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import type { Device } from "../../src/model";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("raisecom-ros");
const core = Fixtures.device("platforms--example-core-switch");

const served = {
    ...core,
    switching: { ...core.switching, vlans: { ...core.switching?.vlans, guests: { id: 3990 } } },
    interfaces: {
        ...core.interfaces,
        vlan_interface: { ...core.interfaces?.vlan_interface, guests: { vlan: "guests", addresses: ["198.51.100.1/24"] } },
    },
    services: {
        dhcp_server: {
            guests: {
                interface: "guests",
                network: "198.51.100.0/24",
                gateway: "198.51.100.1",
                dns: ["198.51.100.53", "198.51.100.54"],
                pool: ["198.51.100.100", "198.51.100.199"],
                lease_time: 36000,
                reservations: [{ address: "198.51.100.150", mac: "02:00:00:00:00:01" }],
            },
        },
    },
    monitoring: {
        ...core.monitoring,
        snmp: {
            ...core.monitoring?.snmp,
            traps: [
                { address: "192.0.2.162", user: "monitor", port: 1162 },
                { address: "2001:db8::162", user: "monitor" },
            ],
        },
    },
} as Device;

const PRINTED = `ip dhcp server pool guests
  address 198.51.100.100 198.51.100.199 mask 255.255.255.0
  gateway 198.51.100.1
  dns-server 198.51.100.53
  dns-server 198.51.100.54 secondary
  lease expired 600
!
interface vlan 3990
ip address 198.51.100.1 255.255.255.0
ip dhcp server
!
snmp-server host 192.0.2.162 version 3 authpriv monitor udpport 1162
snmp-server host 2001:DB8::162 version 3 authpriv monitor
ip dhcp static-bind 198.51.100.150 0200.0000.0001 guests
`;

const blocks = (config: string) =>
    config
        .split("\n")
        .reduce<{ lines: string[]; keep: boolean }>(
            ({ lines, keep }, line) => {
                const opens = /^(ip dhcp server pool guests|interface vlan 3990)$/.test(line);
                const stays = opens || (keep && line !== "!");
                const single = /^(snmp-server host |ip dhcp static-bind )/.test(line);
                if (stays || single || (keep && line === "!")) lines.push(line);
                return { lines, keep: stays };
            },
            { lines: [], keep: false }
        )
        .lines.join("\n");

const sent = (desired: string, current: string) =>
    platform.plan(desired, current, { secrets: false, rollback: 0 }).steps.flatMap((step) => step.send);

test("the configuration of a DHCP server and of trap receivers agrees with the output of the switch", () => {
    expect(platform.unsupported(served)).toEqual([]);
    expect(platform.experimental?.(served)).toContain("services.dhcp_server.guests");

    const rendered = blocks(platform.render(served));
    expect(rendered).toContain("snmp-server host 2001:DB8::162 version 3 authpriv monitor");
    expect(sent(rendered, blocks(PRINTED))).toEqual([]);

    const fresh = sent(platform.render(served), platform.render(core));
    expect(fresh.indexOf("ip dhcp static-bind 198.51.100.150 0200.0000.0001 guests")).toBeGreaterThan(
        fresh.indexOf("ip dhcp server pool guests")
    );
});

test("Circuit removes the reservations before it changes a pool, and then adds them again", () => {
    const changed = structuredClone(served);
    changed.services!.dhcp_server!.guests!.pool = ["198.51.100.100", "198.51.100.149"];
    changed.services!.dhcp_server!.guests!.dns = ["198.51.100.53"];
    changed.services!.dhcp_server!.guests!.reservations = [{ address: "198.51.100.120", mac: "02:00:00:00:00:01" }];

    expect(sent(blocks(platform.render(changed)), blocks(PRINTED)).filter((line) => !line.startsWith("snmp-server"))).toEqual([
        "no ip dhcp static-bind 198.51.100.150 0200.0000.0001",
        "ip dhcp server pool guests",
        "no dns-server secondary",
        "address 198.51.100.100 198.51.100.149 mask 255.255.255.0",
        "exit",
        "ip dhcp static-bind 198.51.100.120 0200.0000.0001 guests",
    ]);
});

test("Circuit removes a trap receiver, a pool, and a reservation with their address and name", () => {
    const steps = sent(blocks(platform.render(core)), blocks(PRINTED));

    expect(steps).toEqual(
        expect.arrayContaining([
            "no snmp-server host 192.0.2.162",
            "no snmp-server host 2001:DB8::162",
            "no ip dhcp static-bind 198.51.100.150 0200.0000.0001",
            "no ip dhcp server pool guests",
        ])
    );
    expect(steps.indexOf("no ip dhcp static-bind 198.51.100.150 0200.0000.0001")).toBeLessThan(
        steps.indexOf("no ip dhcp server pool guests")
    );
});

test("the switch prints a version 2c community in clear text, and the text that Circuit reads does not contain it", () => {
    const device = {
        ...served,
        monitoring: {
            ...served.monitoring,
            snmp: { ...served.monitoring?.snmp, traps: [{ address: "192.0.2.163", community: { secret: "TRAPS" } }] },
        },
    } as Device;

    const rendered = platform.render(device);
    expect(rendered).toContain("snmp-server host 192.0.2.163 version 2c <secret:TRAPS>\n");
    expect(platform.scrubOutput?.("snmp-server host 192.0.2.163 version 2c ctest-trap\n")).toBe(
        "snmp-server host 192.0.2.163 version 2c <redacted>\n"
    );
    const printed = `${blocks(PRINTED).replace(/^snmp-server host .*\n?/gm, "")}\nsnmp-server host 192.0.2.163 version 2c <redacted>`;
    expect(sent(blocks(rendered), printed).filter((line) => line.includes("snmp-server host"))).toEqual([]);
});

test("Circuit sets users and the privileged password at the # prompt, and removes a user with its name", () => {
    const rendered = platform.render(core);
    const lines = rendered.split("\n").filter((line) => /^(user name|enable password) /.test(line));
    expect(lines.length).toBeGreaterThan(0);

    const steps = sent(
        rendered,
        rendered.replace(/^(user name|enable password) .*\n/gm, "").concat("user name old password cipher 0123\n")
    );
    expect(steps.slice(0, 1)).toEqual(["exit"]);
    expect(steps).toContain("no username old");
    for (const line of lines) expect(steps.indexOf(line)).toBeLessThan(steps.indexOf("config"));
});

test("a DHCP relay is experimental, and Circuit enables it on the switch after its VLAN interface", () => {
    const device = {
        ...served,
        services: { dhcp_relay: { guests: { interface: "guests", servers: ["192.0.2.67", "192.0.2.68"], relay_agent_information: true } } },
    } as Device;

    const rendered = platform.render(device);
    expect(rendered).toContain(
        "interface vlan 3990\nip address 198.51.100.1 255.255.255.0\nip dhcp relay\nip dhcp relay target-ip 192.0.2.67\nip dhcp relay target-ip 192.0.2.68\n!"
    );
    expect(platform.experimental?.(device)).toContain("services.dhcp_relay.guests");

    const steps = sent(rendered, platform.render(served));
    expect(steps.slice(-2)).toEqual(["ip dhcp relay", "ip dhcp relay information option"]);
});

test("Circuit rejects each service that the switch does not have or that was not tested, and tells the cause", () => {
    const device = {
        ...served,
        services: {
            dhcp_server: {
                "guests-of-the-hall": {
                    ...served.services!.dhcp_server!.guests!,
                    interface: "10g-1",
                    dns: ["192.0.2.1", "192.0.2.2", "192.0.2.3"],
                    lease_time: 1000,
                    relay: "198.51.100.2",
                },
            },
            dhcp_relay: { guests: { interface: "guests", servers: ["2001:db8::67"] } },
            dhcpv6_server: { guests: { interface: "guests", prefix: "2001:db8::/64" } },
        },
        management: { ...served.management, http: {}, api_tls: {} },
        system: { ...served.system, certificates: { web: { certificate: "web.pem" } } },
    } as unknown as Device;

    expect(platform.unsupported(device)).toEqual(
        expect.arrayContaining([
            "services.dhcp_server.guests-of-the-hall: A pool name has a maximum of 16 characters and no spaces. Write a different name.",
            "services.dhcp_server.guests-of-the-hall.dns: A pool gives a maximum of 2 DNS servers. Remove the others.",
            "services.dhcp_server.guests-of-the-hall.relay: Circuit did not test a DHCP server for the clients of a relay. Remove relay.",
            "services.dhcp_server.guests-of-the-hall.lease_time 1000: The lease must be full minutes, from 1800 to 604800 seconds. Write a value in this range.",
            "services.dhcp_server.guests-of-the-hall.interface 10g-1: Circuit tested a DHCP server only on a VLAN interface. Write a VLAN interface.",
            "services.dhcp_relay.guests.servers 2001:db8::67: Circuit writes only IPv4 servers on Raisecom ROS. Remove this server.",
            "services.dhcpv6_server.guests: Circuit writes only IPv4 addresses on the interfaces of Raisecom ROS. Remove this server.",
            "management.http: ROS 6.5.2 has no web interface. Remove management.http.",
            "management.api_tls: The API of the switch is NETCONF through SSH, and it is always on port 830. ROS 6.5.2 has no command that changes it. Remove management.api_tls.",
            "system.certificates: ROS 6.5.2 has no certificate store. Remove system.certificates.",
        ])
    );
});

test("the default lease time and the default trap port print no line", () => {
    const defaults = structuredClone(served);
    defaults.services!.dhcp_server!.guests!.lease_time = 1800;
    defaults.monitoring!.snmp!.traps![0]!.port = 162;

    const rendered = platform.render(defaults);
    expect(rendered).not.toContain("lease expired");
    expect(rendered).toContain("snmp-server host 192.0.2.162 version 3 authpriv monitor\n");
});

test("Circuit rejects a DHCP service in a VRF or on a port, and a DHCP server that sends requests to RADIUS", () => {
    const inVrf = { ...served.interfaces!.vlan_interface!.guests!, vrf: "customers" };
    const device = {
        ...served,
        interfaces: { ...served.interfaces, vlan_interface: { ...served.interfaces!.vlan_interface, guests: inVrf } },
        routing: { ...served.routing, vrfs: { customers: {} } },
        services: {
            dhcp_server: { guests: { ...served.services!.dhcp_server!.guests!, radius: true } },
            dhcp_relay: {
                offices: { interface: "guests", servers: ["192.0.2.67"] },
                printers: { interface: "10g-1", servers: ["192.0.2.67"] },
            },
        },
    } as unknown as Device;

    expect(platform.unsupported(device)).toEqual([
        "services.dhcp_server.guests.radius: The DHCP server of the switch sends no request to a RADIUS server. Remove radius and acct_interim_interval.",
        "services.dhcp_server.guests.interface guests in a VRF: Circuit did not test a DHCP server in a VRF. Write an interface that is not in a VRF.",
        "services.dhcp_relay.offices.interface guests in a VRF: Circuit did not test a DHCP relay in a VRF. Write an interface that is not in a VRF.",
        "services.dhcp_relay.printers.interface 10g-1: Circuit tested a DHCP relay only on a VLAN interface. Write a VLAN interface.",
    ]);
});

test("Circuit rejects each firewall, system, and monitoring field that the switch does not have, and tells the cause", () => {
    const device = {
        ...core,
        firewall: { address_sets: { blocked: "external" } },
        interfaces: {
            ...core.interfaces,
            vlan_interface: { management: { ...core.interfaces!.vlan_interface!.management!, mac: "02:00:00:00:00:01" } },
            pseudowire: { customer: {} },
            pppoe_client: { uplink: {} },
        },
        monitoring: { ...core.monitoring, probes: { transit: { target: "192.0.2.1" } } },
        services: { pppoe_server: {}, ipsec_remote_access: {} },
        system: { ...core.system, cpu_protection: {}, aaa: {} },
    } as unknown as Device;

    expect(platform.unsupported(device)).toEqual(
        expect.arrayContaining([
            "system.cpu_protection: Circuit builds this only on FortiOS, and on EOS for ARP, at this time. Remove system.cpu_protection.",
            'firewall.address_sets.blocked "external": Circuit builds this only on RouterOS and FortiOS at this time. Write the addresses of the set.',
            "interfaces.vlan_interface.management.mac: Circuit sets this only on RouterOS at this time. Remove mac.",
            "interfaces.pseudowire.customer: Circuit does not build a pseudowire on Raisecom ROS at this time. Remove it.",
            "interfaces.pppoe_client.uplink: Raisecom ROS has no PPPoE client. It only adds PPPoE+ tags to the frames that it switches. Remove it.",
            "services.pppoe_server: Raisecom ROS has no PPPoE server. It only adds PPPoE+ tags as an intermediate agent. Remove services.pppoe_server.",
            "services.ipsec_remote_access: The switch does not encrypt the traffic that it forwards. Remove services.ipsec_remote_access.",
            "system.aaa: The platform has no setting for the role of a user that a server accepts. It has one login setting for all types of access, and Circuit did not test it on a switch in service. Remove system.aaa.",
            "monitoring.probes.transit: ROS 6.5.2 has no ICMP probe. Its SLA operations measure Ethernet (Y.1731), MPLS, and TWAMP. Remove this probe.",
        ])
    );
});
