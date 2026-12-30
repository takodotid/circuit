import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, DhcpServer, Dhcpv6Server, RadiusServer } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

const RADIUS: RadiusServer[] = [{ address: "192.0.2.10", secret_key: { secret: "RADIUS" } }];

const HOMES: DhcpServer = {
    interface: "servers",
    network: "198.51.100.64/26",
    gateway: "198.51.100.65",
    pool: ["198.51.100.100", "198.51.100.120"],
    radius: RADIUS,
    acct_interim_interval: 300,
};

function serving(servers: Record<string, DhcpServer>): Device {
    const device = structuredClone(Fixtures.device("platforms--example-router"));
    device.services = { ...device.services, dhcp_server: servers };
    return device;
}

const routeros = Platforms.get("routeros");

const sent = (desired: string, current: string) => routeros.plan(desired, current, options).steps.flatMap((step) => step.send);

const errors = (device: Device) =>
    Checks.run([device], undefined)
        .filter((finding) => finding.level === "error" && finding.message.startsWith("services.dhcp_server"))
        .map((finding) => finding.message);

test("RouterOS lets the server query RADIUS, and writes RADIUS for DHCP and the interim interval of all servers", () => {
    const desired = routeros.render(serving({ homes: HOMES }));

    expect(desired).toContain("add address-pool=homes interface=servers name=homes use-radius=yes");
    expect(desired).toContain('add address=192.0.2.10 secret="<secret:RADIUS>" service=dhcp');
    expect(desired).toContain("/ip dhcp-server config\nset interim-update=5m");
    expect(sent(desired, desired)).toEqual([]);
});

test("RouterOS writes the same RADIUS server one time for PPP and one time for DHCP, with a different list for each service", () => {
    const device = serving({ homes: HOMES });
    device.services = {
        ...device.services,
        pppoe_server: {
            "olt-1": { interfaces: ["guests"], local_address: "100.64.0.1", pool: ["100.64.0.2", "100.64.63.254"], radius: RADIUS },
        },
    };
    const desired = routeros.render(device);

    expect(desired).toContain(
        '/radius\nadd address=192.0.2.10 secret="<secret:RADIUS>" service=dhcp\nadd address=192.0.2.10 secret="<secret:RADIUS>" service=ppp'
    );
    expect(sent(desired, desired)).toEqual([]);
});

test("RouterOS resets the global DHCP settings when no server uses RADIUS", () => {
    const { radius: _radius, acct_interim_interval: _interval, ...plain } = HOMES;
    const plan = sent(routeros.render(serving({ homes: plain })), routeros.render(serving({ homes: HOMES })));

    expect(plan).toContain("/ip dhcp-server set [ find name=homes ] use-radius=no");
    expect(plan).toContain("/ip dhcp-server config set interim-update=0s");
    expect(plan.some((line) => line.includes("/radius remove"))).toBe(true);
});

test("RouterOS rejects DHCP servers that use RADIUS with different settings", () => {
    const refused = routeros.unsupported(
        serving({ homes: HOMES, guests: { ...HOMES, interface: "guests", network: "198.51.100.128/26", acct_interim_interval: 600 } })
    );
    expect(refused).toContain(
        "services.dhcp_server.guests: RouterOS has one RADIUS setting for all its DHCP and DHCPv6 servers. Write the radius and acct_interim_interval of services.dhcp_server.homes."
    );
});

test("the other platforms reject RADIUS for a DHCP lease, and the FortiOS error shows that it has no setting for it", () => {
    for (const [platform, reason] of [
        ["junos", ": Circuit does not build leases from a RADIUS server on Junos. Remove it."],
        ["vrp", ", a lease that a RADIUS server controls: Circuit cannot do this on VRP at this time. Remove it."],
        ["fortios", ", a lease with RADIUS: The DHCP and DHCPv6 servers of FortiOS have no RADIUS setting, up to FortiOS 7.6. Remove it."],
    ] as const) {
        const [fixture] = Fixtures.ofPlatform(platform);
        const device = structuredClone(Fixtures.device(fixture ?? ""));
        const [iface] = Object.keys(device.interfaces?.vlan_interface ?? device.interfaces?.ethernet ?? {});
        device.services = { ...device.services, dhcp_server: { homes: { ...HOMES, interface: iface! } } };

        expect(Platforms.get(platform).unsupported(device), platform).toContain(`services.dhcp_server.homes.radius${reason}`);
    }
});

test("validate accepts an interim interval only with RADIUS servers and in the range of RFC 2869", () => {
    const { radius: _radius, ...withoutRadius } = HOMES;
    const device = serving({
        homes: { ...HOMES, radius: [], acct_interim_interval: 30 },
        guests: { ...withoutRadius, interface: "guests" },
    });

    expect(errors(device)).toEqual([
        "services.dhcp_server.homes.radius is empty. Write the RADIUS servers for the leases, or remove radius.",
        "services.dhcp_server.homes.acct_interim_interval 30 is not an integer of 60 or more, in seconds. This is the minimum of RFC 2869.",
        "services.dhcp_server.guests.acct_interim_interval is set without radius. Write the RADIUS servers that get the reports, or remove it.",
    ]);
});

const HOMES_V6: Dhcpv6Server = {
    interface: "servers",
    prefix_delegation: { pool: "2001:db8:100:8000::/49", prefix_length: 56 },
    radius: RADIUS,
    acct_interim_interval: 300,
};

function servingV6(servers: Record<string, Dhcpv6Server>, v4: Record<string, DhcpServer> = {}): Device {
    const device = serving(v4);
    device.services = { ...device.services, dhcpv6_server: servers };
    return device;
}

test("RouterOS lets a DHCPv6 server query RADIUS, with the same RADIUS servers and interim interval as DHCP", () => {
    const desired = routeros.render(servingV6({ "homes-v6": HOMES_V6 }, { homes: HOMES }));

    expect(desired).toContain("add interface=servers name=homes-v6 prefix-pool=homes-v6-pd use-radius=yes");
    expect(desired.match(/service=dhcp/g)).toHaveLength(1);
    expect(desired).toContain("/ip dhcp-server config\nset interim-update=5m");
    expect(sent(desired, desired)).toEqual([]);

    const { radius: _radius, acct_interim_interval: _interval, ...plain } = HOMES_V6;
    expect(sent(routeros.render(servingV6({ "homes-v6": plain })), routeros.render(servingV6({ "homes-v6": HOMES_V6 })))).toContain(
        "/ipv6 dhcp-server set [ find name=homes-v6 ] use-radius=no"
    );
});

test("RouterOS rejects a DHCPv6 server when its RADIUS settings are different from the settings of the DHCP servers", () => {
    const refused = routeros.unsupported(servingV6({ "homes-v6": { ...HOMES_V6, acct_interim_interval: 600 } }, { homes: HOMES }));
    expect(refused).toContain(
        "services.dhcpv6_server.homes-v6: RouterOS has one RADIUS setting for all its DHCP and DHCPv6 servers. Write the radius and acct_interim_interval of services.dhcp_server.homes."
    );
});

test("the other platforms reject RADIUS for a DHCPv6 lease", () => {
    for (const [platform, reason] of [
        ["junos", ": Circuit does not build leases from a RADIUS server on Junos. Remove it."],
        ["fortios", ", a lease with RADIUS: The DHCP and DHCPv6 servers of FortiOS have no RADIUS setting, up to FortiOS 7.6. Remove it."],
    ] as const) {
        const [fixture] = Fixtures.ofPlatform(platform);
        const device = structuredClone(Fixtures.device(fixture ?? ""));
        const [iface] = Object.keys(device.interfaces?.vlan_interface ?? device.interfaces?.ethernet ?? {});
        device.services = { ...device.services, dhcpv6_server: { "homes-v6": { ...HOMES_V6, interface: iface! } } };

        expect(Platforms.get(platform).unsupported(device), platform).toContain(`services.dhcpv6_server.homes-v6.radius${reason}`);
    }
});

test("validate checks the RADIUS servers and the interim interval of a DHCPv6 server as it does for a DHCP server", () => {
    const { radius: _radius, ...withoutRadius } = HOMES_V6;
    const device = servingV6({
        "homes-v6": { ...HOMES_V6, radius: [], acct_interim_interval: 30 },
        "guests-v6": { ...withoutRadius, interface: "guests", prefix_delegation: { pool: "2001:db8:100:c000::/50", prefix_length: 56 } },
    });
    const v6Errors = Checks.run([device], undefined)
        .filter((finding) => finding.level === "error" && finding.message.startsWith("services.dhcpv6_server"))
        .map((finding) => finding.message);

    expect(v6Errors).toEqual([
        "services.dhcpv6_server.homes-v6.radius is empty. Write the RADIUS servers for the leases, or remove radius.",
        "services.dhcpv6_server.homes-v6.acct_interim_interval 30 is not an integer of 60 or more, in seconds. This is the minimum of RFC 2869.",
        "services.dhcpv6_server.guests-v6.acct_interim_interval is set without radius. Write the RADIUS servers that get the reports, or remove it.",
    ]);
});

test("RouterOS rejects a DHCPv6 server with RADIUS and addresses, because the server then gives no addresses", () => {
    const device = servingV6({ "homes-v6": { ...HOMES_V6, pool: ["2001:db8:20::1000", "2001:db8:20::1fff"] } });
    expect(routeros.unsupported(device)).toContain(
        "services.dhcpv6_server.homes-v6.radius with pool: With radius, RouterOS queries RADIUS only for delegated prefixes, and gives no addresses. Remove pool or radius."
    );
    expect(routeros.unsupported(servingV6({ "homes-v6": HOMES_V6 })).filter((path) => path.includes("dhcpv6"))).toEqual([]);
});
