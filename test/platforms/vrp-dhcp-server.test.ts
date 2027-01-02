import { expect, test } from "bun:test";
import type { Device, DhcpServer } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const switchDevice = Fixtures.device("platforms--example-switch");
const options = { secrets: false, rollback: 10 };

const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

const serving = (servers: Record<string, DhcpServer>): Device => ({
    ...switchDevice,
    services: { dhcp_server: servers },
});

const management: DhcpServer = {
    interface: "management",
    network: "192.0.2.0/24",
    gateway: "192.0.2.254",
    dns: ["192.0.2.53", "192.0.2.54"],
    pool: ["192.0.2.100", "192.0.2.200"],
    lease_time: 43200,
    reservations: [
        { address: "192.0.2.50", mac: "02:00:5E:00:53:02" },
        { address: "192.0.2.150", mac: "02:00:5e:00:53:01" },
        { address: "192.0.2.3", mac: "02:00:5e:00:53:03" },
    ],
};

test("a DHCP server renders as the pool that the switch prints, with each address out of its range as an exclusion", () => {
    const device = serving({ management });
    const rendered = vrp.render(device);

    expect(rendered).toContain(
        [
            "ip pool management",
            " gateway-list 192.0.2.254",
            " network 192.0.2.0 mask 255.255.255.0",
            " static-bind ip-address 192.0.2.50 mac-address 0200-5e00-5302",
            " static-bind ip-address 192.0.2.150 mac-address 0200-5e00-5301",
            " static-bind ip-address 192.0.2.3 mac-address 0200-5e00-5303",
            " excluded-ip-address 192.0.2.1 192.0.2.2",
            " excluded-ip-address 192.0.2.4 192.0.2.49",
            " excluded-ip-address 192.0.2.51 192.0.2.99",
            " excluded-ip-address 192.0.2.201 192.0.2.253",
            " lease day 0 hour 12 minute 0",
            " dns-list 192.0.2.53 192.0.2.54",
            "#",
        ].join("\n")
    );
    expect(rendered).toContain("\ndhcp enable\n");
    expect(vrp.unsupported(device)).toEqual([]);
    expect(vrp.experimental(device)).toEqual(["services.dhcp_server.management"]);
});

test("a pool in a VRF gives the VRF first, and does not write the lease time that is the default of the switch", () => {
    const rendered = vrp.render(
        serving({
            guests: {
                interface: "guests",
                network: "198.51.100.128/26",
                gateway: "198.51.100.130",
                pool: ["198.51.100.132", "198.51.100.190"],
                lease_time: 86400,
            },
        })
    );

    expect(rendered).toContain(
        [
            "ip pool guests",
            " vpn-instance guests",
            " gateway-list 198.51.100.130",
            " network 198.51.100.128 mask 255.255.255.192",
            " excluded-ip-address 198.51.100.129",
            " excluded-ip-address 198.51.100.131",
            "#",
        ].join("\n")
    );
});

const printed = [
    "ip pool ctest",
    " gateway-list 192.0.2.1 ",
    " network 192.0.2.0 mask 255.255.255.0",
    " static-bind ip-address 192.0.2.3 mac-address 0200-5e00-5303",
    " static-bind ip-address 192.0.2.50 mac-address 0200-5e00-5302",
    " static-bind ip-address 192.0.2.150 mac-address 0200-5e00-5301",
    " excluded-ip-address 192.0.2.2",
    " excluded-ip-address 192.0.2.4 192.0.2.49",
    " excluded-ip-address 192.0.2.51 192.0.2.99",
    " excluded-ip-address 192.0.2.201 192.0.2.254",
    " lease day 0 hour 12 minute 0",
    " dns-list 192.0.2.53 192.0.2.54 ",
    "#",
    "ip pool ctest-vrf",
    " vpn-instance ctest-vrf",
    " gateway-list 198.51.100.1 ",
    " network 198.51.100.0 mask 255.255.255.0",
    " excluded-ip-address 198.51.100.2 198.51.100.9",
    "#",
].join("\n");

test("the pools that the switch printed give an empty plan", () => {
    const servers = {
        ctest: { ...management, gateway: "192.0.2.1" },
        "ctest-vrf": {
            interface: "guests",
            network: "198.51.100.0/24",
            gateway: "198.51.100.1",
            pool: ["198.51.100.10", "198.51.100.254"],
            lease_time: 86400,
        },
    } satisfies Record<string, DhcpServer>;
    const device: Device = {
        ...serving(servers),
        routing: { vrfs: { "ctest-vrf": {} } },
        interfaces: {
            ...switchDevice.interfaces,
            vlan_interface: {
                ...switchDevice.interfaces!.vlan_interface,
                guests: { vlan: "guests", vrf: "ctest-vrf", addresses: ["198.51.100.1/24"] },
            },
        },
    };
    const rendered = vrp.render(device);
    const pools = rendered.slice(rendered.indexOf("ip pool ctest\n"), rendered.indexOf("#", rendered.indexOf("ip pool ctest-vrf")) + 1);

    expect(vrp.unsupported(device)).toEqual([]);
    expect(vrp.plan(pools, printed, options).steps).toEqual([]);
});

test("a new gateway removes the pool and writes it again", () => {
    const desired = printed.replace(/192\.0\.2\.1 \n/, "192.0.2.254\n").replace("192.0.2.201 192.0.2.254", "192.0.2.201 192.0.2.253");

    expect(sent(desired, printed)).toEqual([
        "undo ip pool ctest",
        "ip pool ctest",
        "gateway-list 192.0.2.254",
        "network 192.0.2.0 mask 255.255.255.0",
        "static-bind ip-address 192.0.2.3 mac-address 0200-5e00-5303",
        "static-bind ip-address 192.0.2.50 mac-address 0200-5e00-5302",
        "static-bind ip-address 192.0.2.150 mac-address 0200-5e00-5301",
        "excluded-ip-address 192.0.2.2",
        "excluded-ip-address 192.0.2.4 192.0.2.49",
        "excluded-ip-address 192.0.2.51 192.0.2.99",
        "excluded-ip-address 192.0.2.201 192.0.2.253",
        "lease day 0 hour 12 minute 0",
        "dns-list 192.0.2.53 192.0.2.54",
        "quit",
    ]);
});

test("a pool that changes removes each changed line before it sends the new line", () => {
    const current = [
        "ip pool management",
        " gateway-list 192.0.2.254",
        " network 192.0.2.0 mask 255.255.255.0",
        " static-bind ip-address 192.0.2.50 mac-address 0200-5e00-5302",
        " excluded-ip-address 192.0.2.1 192.0.2.49",
        " excluded-ip-address 192.0.2.51 192.0.2.99",
        " lease day 0 hour 12 minute 0",
        " dns-list 192.0.2.53 192.0.2.54",
        "#",
    ].join("\n");
    const desired = [
        "ip pool management",
        " gateway-list 192.0.2.254",
        " network 192.0.2.0 mask 255.255.255.0",
        " excluded-ip-address 192.0.2.1 192.0.2.99",
        " dns-list 192.0.2.53",
        "#",
    ].join("\n");

    expect(sent(desired, current)).toEqual([
        "ip pool management",
        "undo dns-list 192.0.2.53 192.0.2.54",
        "undo lease",
        "undo excluded-ip-address 192.0.2.51 192.0.2.99",
        "undo excluded-ip-address 192.0.2.1 192.0.2.49",
        "undo static-bind ip-address 192.0.2.50",
        "excluded-ip-address 192.0.2.1 192.0.2.99",
        "dns-list 192.0.2.53",
        "quit",
    ]);
    expect(sent("", `${current}\ndhcp enable\n`)).toEqual(["undo dhcp enable", "undo ip pool management"]);
});

test("VRP rejects the settings that a pool cannot have", () => {
    const device = serving({
        "on a port": { ...management, interface: "sfp-1" },
        elsewhere: { ...management, network: "203.0.113.0/24" },
        "many-resolvers": {
            ...management,
            dns: ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5", "192.0.2.6", "192.0.2.7", "192.0.2.8", "192.0.2.9"],
        },
        ipv6: { ...management, dns: ["2001:db8::53"] },
        seconds: { ...management, lease_time: 90 },
        described: { ...management, reservations: [{ address: "192.0.2.50", mac: "02:00:5e:00:53:02", description: "Printer" }] },
    });

    expect(vrp.unsupported(device)).toEqual([
        "services.dhcp_server.on a port: The name of a pool has only letters, digits, '-', '_', and '.', and a maximum of 64 characters. Write a different name.",
        "services.dhcp_server.on a port.interface: The switch runs a DHCP server only on VLAN interfaces and routed ports. Write one of these.",
        "services.dhcp_server.elsewhere.interface: The interface has no address in 203.0.113.0/24. The switch uses that address to select a pool. Write an interface with an address in that network.",
        "services.dhcp_server.many-resolvers.dns: The switch accepts a maximum of 8 servers. Remove the others.",
        "services.dhcp_server.ipv6.dns: DHCP gives only IPv4 servers to a client. Remove the IPv6 servers.",
        "services.dhcp_server.seconds.lease_time: The switch accepts an integer number of minutes, to a maximum of 999 days, 23 hours, and 59 minutes. Write a multiple of 60 in that range.",
        "services.dhcp_server.described.reservations[0].description: A static binding on the switch has no description. Remove description.",
    ]);
});

test("VRP rejects a DHCPv6 pool with an incorrect name, and a DHCPv6 server on a port that has no routes", () => {
    const device: Device = {
        ...switchDevice,
        services: { dhcpv6_server: { "guest-pool": { interface: "sfp-1", dns: ["2001:db8::53"] } } },
    };

    expect(vrp.unsupported(device)).toEqual([
        "services.dhcpv6_server.guest-pool: The name of a pool has only letters, digits, and '_', and a maximum of 31 characters. The switch rejects a '-'. Write a different name.",
        "services.dhcpv6_server.guest-pool.interface: The switch runs a DHCPv6 server only on VLAN interfaces and routed ports. Write one of these.",
    ]);
});
