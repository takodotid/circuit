import { expect, test } from "bun:test";
import type { Device, RadiusServer } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

function inVrf(fixture: string): Device {
    const device = Fixtures.device(fixture);
    const vrf = "mgmt";
    const management = device.interfaces!.vlan_interface!.management!;
    return {
        ...device,
        interfaces: { ...device.interfaces, vlan_interface: { ...device.interfaces!.vlan_interface, management: { ...management, vrf } } },
        system: {
            ...device.system,
            ntp: { servers: ["192.0.2.1"], vrf },
            dns: { servers: ["192.0.2.53"], vrf },
            aaa: { radius: [{ address: "192.0.2.11", secret_key: { secret: "RADIUS_KEY" }, vrf }], remote_role: "read-only" },
        },
        management: { ...device.management, ssh: { vrf } },
        monitoring: {
            ...device.monitoring,
            snmp: { ...device.monitoring!.snmp, vrf },
            syslog: [{ address: "192.0.2.14", level: "warning", vrf }],
        },
        routing: { ...device.routing, vrfs: { mgmt: {} } },
    };
}

test("RouterOS puts each service in the VRF, and the address of a server contains the VRF", () => {
    const desired = Platforms.get("routeros").render(inVrf("platforms--example-router"));

    for (const line of [
        /^set ssh .*vrf=mgmt$/m,
        /^\/snmp\nset .*vrf=mgmt/m,
        /^\/system ntp client\nset enabled=yes vrf=mgmt$/m,
        /^set .*servers=192\.0\.2\.53@mgmt/m,
        /^add name=remote1 remote=192\.0\.2\.14 target=remote vrf=mgmt$/m,
        /^add address=192\.0\.2\.11@mgmt /m,
    ])
        expect(desired).toMatch(line);
});

test("RouterOS rejects FTP in a VRF", () => {
    const device = inVrf("platforms--example-router");
    const ftp = { ...device, management: { ...device.management, ftp: { vrf: "mgmt" } } };
    expect(Platforms.get("routeros").unsupported(ftp)).toContain(
        "management.ftp.vrf: RouterOS has FTP only in the main routing table. Remove vrf."
    );
});

test("Junos connects to syslog, NTP, and RADIUS servers through the routing instance, and has its DHCP server in the instance", () => {
    const junos = Platforms.get("junos");
    const device = inVrf("platforms--example-aggregation-switch");
    const desired = junos.render(device);

    for (const line of [
        "set system syslog host 192.0.2.14 routing-instance mgmt",
        "set system ntp server 192.0.2.1 routing-instance mgmt",
        "set system radius-server 192.0.2.11 routing-instance mgmt",
        "set routing-instances mgmt system services dhcp-local-server group management interface irb.1",
        "set routing-instances mgmt access address-assignment pool management family inet network 192.0.2.0/24",
    ])
        expect(desired).toContain(line);

    expect(junos.experimental!(device)).toEqual([
        "system.ntp.vrf",
        "system.aaa.radius[0].vrf",
        "services.dhcp_server.management.interface",
    ]);
    expect(junos.unsupported(device)).toEqual(
        expect.arrayContaining([
            "management.ssh.vrf: Junos runs this service only in the main routing table. Of the management services, only the REST API can use a routing instance. Remove vrf.",
            "system.dns.vrf: Junos 21.4 connects to a resolver only through mgmt_junos. Remove vrf.",
            "monitoring.snmp.vrf: A manager in a routing instance sends the community <instance>@<community> to Junos, not the community in the config. Remove vrf.",
        ])
    );
});

test("Junos has the REST API in a VRF, with `--experimental`, and no other management service can use a routing instance", () => {
    const junos = Platforms.get("junos");
    const device = inVrf("platforms--example-aggregation-switch");
    device.management = { ...device.management, ssh: {}, api: { vrf: "mgmt" } };

    expect(junos.render(device)).toContain("set system services rest routing-instance mgmt");
    expect(junos.experimental!(device)).toContain("management.api.vrf");
    expect(junos.unsupported(device).filter((gap) => gap.startsWith("management."))).toEqual([]);
});

test("FortiOS answers SSH, and experimental SNMP, on the interfaces of their VRF, and rejects all other services in a VRF", () => {
    const fortios = Platforms.get("fortios");
    const device = inVrf("platforms--example-firewall");
    const desired = fortios.render(device);
    const access = (name: string) =>
        new RegExp(`edit "${name}"\\n(?:(?! {4}next)[^\\n]*\\n)*? {8}set allowaccess ([^\\n]*)\\n`).exec(desired)?.[1];

    expect(access("management")).toBe("ping ssh snmp");
    expect(access("servers")).toBe("ping https fgfm");
    expect(fortios.experimental!(device)).toContain("monitoring.snmp.vrf");
    expect(fortios.unsupported(device).filter((gap) => /vrf|traps/.test(gap))).toEqual([
        "system.ntp.vrf: FortiOS 6.2 has no VRF setting for this. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
        "system.dns.vrf: FortiOS 6.2 has no VRF setting for this. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
        "monitoring.syslog[0].vrf: FortiOS 6.2 has no VRF setting for this. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
        "system.aaa.radius[0].vrf: FortiOS 6.2 has no VRF setting for this. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
    ]);

    const trapping: Device = {
        ...device,
        monitoring: { ...device.monitoring, snmp: { ...device.monitoring!.snmp!, traps: [{ address: "192.0.2.15" }] } },
    };
    expect(fortios.unsupported(trapping)).toContain(
        "monitoring.snmp.traps with monitoring.snmp.vrf: FortiOS 6.2 has a source address for traps, but no VRF setting. Remove one of the two."
    );
});

test("VRP writes the VRF on each server, has SNMP in the VRF as experimental, and rejects a login service there", () => {
    const vrp = Platforms.get("vrp");
    const device = inVrf("platforms--example-switch");
    const desired = vrp.render(device);

    for (const line of [
        "ntp unicast-server 192.0.2.1 vpn-instance mgmt",
        "dns server 192.0.2.53 vpn-instance mgmt",
        "info-center loghost 192.0.2.14 vpn-instance mgmt level warning",
        " radius server authentication 192.0.2.11 1812 vpn-instance mgmt shared-key-cipher <secret:RADIUS_KEY>",
        "snmp-agent protocol vpn-instance mgmt",
    ])
        expect(desired).toContain(`${line}\n`);

    expect(vrp.unsupported(device).filter((gap) => /\.vrf\b/.test(gap))).toEqual([
        "management.ssh.vrf: The switch binds a login service to one interface, and not to a VRF. Remove vrf.",
    ]);
    expect(vrp.experimental!(device)).toContain("monitoring.snmp.vrf");

    const second: RadiusServer = { address: "192.0.2.12", secret_key: { secret: "RADIUS_KEY" }, vrf: "mgmt" };
    const two = {
        ...device,
        system: { ...device.system, aaa: { ...device.system!.aaa!, radius: [...device.system!.aaa!.radius!, second] } },
    };
    expect(vrp.plan(desired, vrp.render(two), { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send)).toContain(
        "undo radius server authentication 192.0.2.12 1812 vpn-instance mgmt secondary"
    );
});
