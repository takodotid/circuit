import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosDhcpServer } from "../../src/platforms/eos/dhcp-server";

/** An edge router of Terramix: a routed port with both families, a VLAN interface, a VRF port, a switched port and LAG, the management port, and a loopback. */
const edge = {
    name: "edge-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    switching: { vlans: { users: { id: 10 }, guests: { id: 20 } } },
    interfaces: {
        ethernet: {
            "100g-1": { addresses: ["192.0.2.1/24", "2001:db8:10::1/64", "2001:db8:11::1/64"] },
            "100g-2": { trunk_vlans: ["users"] },
            "100g-3": { vrf: "customers", addresses: ["198.51.100.1/24", "2001:db8:20::1/64"] },
            "100g-4": { addresses: ["203.0.113.1/25"] },
            "1g-1": { addresses: ["198.51.100.129/25"] },
        },
        lag: { uplink: { id: 1, access_vlan: "users" } },
        loopback: { lo0: { addresses: ["192.0.2.255/32"] } },
        vlan_interface: { users: { vlan: "users", addresses: ["203.0.113.129/25", "2001:db8:30::1/64"] } },
    },
} as Device;

const serving = (services: Device["services"]): Device => ({ ...edge, services });

const terramix = {
    interface: "100g-1",
    network: "192.0.2.0/24",
    gateway: "192.0.2.1",
    pool: ["192.0.2.100", "192.0.2.199"],
} as const;

test("an IPv4 server is a subnet with its reservations, range, name, DNS servers, lease, and gateway, and its interface serves IPv4", () => {
    const device = serving({
        dhcp_server: {
            terramix: {
                ...terramix,
                dns: ["198.51.100.53", "198.51.100.54"],
                lease_time: 90_000,
                reservations: [
                    { address: "192.0.2.10", mac: "02:00:5E:00:53:01" },
                    { address: "192.0.2.11", mac: "02:00:5e:00:53:02" },
                ],
            },
        },
    });

    expect(EosDhcpServer.lines(device)).toEqual([
        "dhcp server",
        "   subnet 192.0.2.0/24",
        "      reservations",
        "         mac-address 0200.5e00.5301",
        "            ipv4-address 192.0.2.10",
        "         mac-address 0200.5e00.5302",
        "            ipv4-address 192.0.2.11",
        "      range 192.0.2.100 192.0.2.199",
        "      name terramix",
        "      dns server 198.51.100.53 198.51.100.54",
        "      lease time 1 days 1 hours 0 minutes",
        "      default-gateway 192.0.2.1",
    ]);
    expect(EosDhcpServer.interfaceLines(device, "100g-1")).toEqual(["dhcp server ipv4"]);
    expect(EosDhcpServer.interfaceLines(device, "100g-4")).toEqual([]);
    expect(EosDhcpServer.refused(device)).toEqual([]);
});

test("a server with only the required keys writes no reservations, DNS servers, or lease", () => {
    expect(EosDhcpServer.lines(serving({ dhcp_server: { terramix } }))).toEqual([
        "dhcp server",
        "   subnet 192.0.2.0/24",
        "      range 192.0.2.100 192.0.2.199",
        "      name terramix",
        "      default-gateway 192.0.2.1",
    ]);
});

test("without a server, nothing is written", () => {
    expect(EosDhcpServer.lines(edge)).toEqual([]);
    expect(EosDhcpServer.interfaceLines(edge, "100g-1")).toEqual([]);
    expect(EosDhcpServer.refused(edge)).toEqual([]);
});

test("a lease is written in days, hours, and minutes", () => {
    const lease = (seconds: number) =>
        EosDhcpServer.lines(serving({ dhcp_server: { terramix: { ...terramix, lease_time: seconds } } })).find((line) =>
            line.includes("lease time")
        );

    expect(lease(60)).toBe("      lease time 0 days 0 hours 1 minutes");
    expect(lease(86_400)).toBe("      lease time 1 days 0 hours 0 minutes");
    expect(lease(2 * 86_400 + 3 * 3600 + 15 * 60)).toBe("      lease time 2 days 3 hours 15 minutes");
    expect(lease(2000 * 86_400 + 23 * 3600 + 59 * 60)).toBe("      lease time 2000 days 23 hours 59 minutes");
});

test("a DHCPv6 server is a subnet of its interface's network that holds its pool, with its range, name, DNS servers, and lease", () => {
    const device = serving({
        dhcpv6_server: {
            novaram: {
                interface: "100g-1",
                pool: ["2001:db8:11::1000", "2001:db8:11::1fff"],
                dns: ["2001:db8:11::53", "2001:db8:11::54"],
                lease_time: 3600,
            },
        },
    });

    expect(EosDhcpServer.lines(device)).toEqual([
        "dhcp server",
        "   subnet 2001:db8:11::/64",
        "      range 2001:db8:11::1000 2001:db8:11::1fff",
        "      name novaram",
        "      dns server 2001:db8:11::53 2001:db8:11::54",
        "      lease time 0 days 1 hours 0 minutes",
    ]);
    expect(EosDhcpServer.interfaceLines(device, "100g-1")).toEqual(["dhcp server ipv6"]);
    expect(EosDhcpServer.refused(device)).toEqual([]);
});

test("a stateless DHCPv6 server writes its DNS servers in the first IPv6 network of its interface, with no range", () => {
    const device = serving({ dhcpv6_server: { novaram: { interface: "users", dns: ["2001:db8:30::53"] } } });

    expect(EosDhcpServer.lines(device)).toEqual([
        "dhcp server",
        "   subnet 2001:db8:30::/64",
        "      name novaram",
        "      dns server 2001:db8:30::53",
    ]);
    expect(EosDhcpServer.interfaceLines(device, "users")).toEqual(["dhcp server ipv6"]);
});

test("servers of both families share one `dhcp server` block, IPv4 subnets first, and an interface serving both has both lines", () => {
    const device = serving({
        dhcpv6_server: { aluxis6: { interface: "100g-1", dns: ["2001:db8:10::53"] } },
        dhcp_server: {
            aluxis: { interface: "users", network: "203.0.113.128/25", gateway: "203.0.113.129", pool: ["203.0.113.200", "203.0.113.250"] },
            terramix,
        },
    });

    expect(EosDhcpServer.lines(device).filter((line) => line.startsWith("   subnet") || line === "dhcp server")).toEqual([
        "dhcp server",
        "   subnet 203.0.113.128/25",
        "   subnet 192.0.2.0/24",
        "   subnet 2001:db8:10::/64",
    ]);
    expect(EosDhcpServer.interfaceLines(device, "100g-1")).toEqual(["dhcp server ipv4", "dhcp server ipv6"]);
    expect(EosDhcpServer.interfaceLines(device, "users")).toEqual(["dhcp server ipv4"]);
    expect(EosDhcpServer.refused(device)).toEqual([]);
});

test("two servers on one interface write its line once", () => {
    const device = serving({
        dhcp_server: {
            terramix,
            aluxis: { ...terramix, network: "198.51.100.0/24", gateway: "198.51.100.1", pool: ["198.51.100.10", "198.51.100.20"] },
        },
    });

    expect(EosDhcpServer.interfaceLines(device, "100g-1")).toEqual(["dhcp server ipv4"]);
});

test("RADIUS, its accounting, a relay, and a delegated prefix are refused, each with what EOS does instead", () => {
    const radius = [{ address: "198.51.100.5", secret_key: { secret: "DHCP_RADIUS_KEY" } }] as const;
    const device = serving({
        dhcp_server: { terramix: { ...terramix, radius, acct_interim_interval: 600, relay: "192.0.2.2" } },
        dhcpv6_server: {
            novaram: {
                interface: "100g-1",
                pool: ["2001:db8:11::1000", "2001:db8:11::1fff"],
                prefix_delegation: { pool: "2001:db8:100:8000::/49", prefix_length: 56 },
                radius,
                acct_interim_interval: 600,
            },
        },
    });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix.radius, EOS's DHCP server asks no RADIUS server: remove it",
        "services.dhcp_server.terramix.acct_interim_interval, EOS's DHCP server sends no accounting: remove it",
        "services.dhcp_server.terramix.relay 192.0.2.2, EOS ties a subnet to its interface's address, and its manual names no way to serve the clients behind a relay: remove it",
        "services.dhcpv6_server.novaram.radius, EOS's DHCP server asks no RADIUS server: remove it",
        "services.dhcpv6_server.novaram.acct_interim_interval, EOS's DHCP server sends no accounting: remove it",
        "services.dhcpv6_server.novaram.prefix_delegation, EOS's prefix-delegation hands one block to one router and takes no length for each prefix: remove it, or delegate with a DHCPv6 server that does",
    ]);
});

test("a reservation's description is refused: EOS keeps a host name there, not a note", () => {
    const device = serving({
        dhcp_server: {
            terramix: { ...terramix, reservations: [{ address: "192.0.2.10", mac: "02:00:5e:00:53:01", description: "Terramix printer" }] },
        },
    });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix.reservations[0].description, EOS keeps a host name for a reservation, not a note: remove it",
    ]);
});

test("a subnet takes two DNS servers, and an IPv4 server none that are IPv6", () => {
    const three = ["198.51.100.53", "198.51.100.54", "198.51.100.55"] as const;
    const v6 = serving({ dhcp_server: { terramix: { ...terramix, dns: ["198.51.100.53", "2001:db8::53"] } } });

    expect(EosDhcpServer.refused(serving({ dhcp_server: { terramix: { ...terramix, dns: three } } }))).toEqual([
        "services.dhcp_server.terramix.dns, EOS takes 2 servers for a subnet: write 2 at most",
    ]);
    expect(EosDhcpServer.refused(v6)).toEqual([
        "services.dhcp_server.terramix.dns, an IPv6 server, which an IPv4 client can't use: write IPv4 addresses",
    ]);
    expect(
        EosDhcpServer.refused(
            serving({
                dhcpv6_server: {
                    novaram: { interface: "100g-1", dns: ["2001:db8::53", "2001:db8::54", "2001:db8::55"] },
                },
            })
        )
    ).toEqual(["services.dhcpv6_server.novaram.dns, EOS takes 2 servers for a subnet: write 2 at most"]);
});

test("a lease must be whole minutes, at least one, and at most 2000 days 23 hours 59 minutes", () => {
    const refused = (seconds: number, group: "dhcp_server" | "dhcpv6_server" = "dhcp_server") =>
        EosDhcpServer.refused(
            serving(
                group === "dhcp_server"
                    ? { dhcp_server: { terramix: { ...terramix, lease_time: seconds } } }
                    : { dhcpv6_server: { novaram: { interface: "100g-1", dns: ["2001:db8:10::53"], lease_time: seconds } } }
            )
        );
    const message = (group: string, name: string, seconds: number) =>
        `services.${group}.${name}.lease_time ${seconds}, EOS takes a lease in whole minutes, up to 2000 days and 23 hours 59 minutes: write seconds in that range`;

    expect(refused(90)).toEqual([message("dhcp_server", "terramix", 90)]);
    expect(refused(0)).toEqual([message("dhcp_server", "terramix", 0)]);
    expect(refused(2001 * 86_400)).toEqual([message("dhcp_server", "terramix", 2001 * 86_400)]);
    expect(refused(45, "dhcpv6_server")).toEqual([message("dhcpv6_server", "novaram", 45)]);
    expect(refused(60)).toEqual([]);
    expect(refused(2000 * 86_400 + 23 * 3600 + 59 * 60)).toEqual([]);
});

test("an interface must be a routed port, a LAG, or a VLAN interface in the default VRF, with no relay", () => {
    const on = (name: string) => EosDhcpServer.refused(serving({ dhcp_server: { terramix: { ...terramix, interface: name } } }));
    const at = (name: string) => `services.dhcp_server.terramix.interface ${name}`;

    expect(on("lo0")).toContain(`${at("lo0")}, a loopback hears no clients: write a routed port, a LAG, or a VLAN interface`);
    expect(on("100g-2")).toContain(`${at("100g-2")}, switches: write the VLAN interface of its VLAN, or a routed port`);
    expect(on("uplink")).toContain(`${at("uplink")}, switches: write the VLAN interface of its VLAN, or a routed port`);
    expect(on("1g-1")).toContain(`${at("1g-1")}, the management port: EOS serves DHCP on routed ports, LAGs, and VLAN interfaces`);
    expect(on("100g-3")).toContain(`${at("100g-3")}, routes in a VRF, and Circuit doesn't serve DHCP there on EOS yet`);

    const tunnel = { local_address: "192.0.2.1", remote_address: "203.0.113.20", addresses: ["192.0.2.2/24"] };
    const overGre = { ...edge, interfaces: { ...edge.interfaces, gre: { "terramix-office": tunnel } } } as Device;
    expect(
        EosDhcpServer.refused({ ...overGre, services: { dhcp_server: { terramix: { ...terramix, interface: "terramix-office" } } } })
    ).toEqual([
        `${at("terramix-office")}, a GRE tunnel, and Circuit doesn't serve DHCP there on EOS yet: write a routed port, a LAG, or a VLAN interface`,
    ]);

    const relayed = serving({
        dhcp_server: { terramix },
        dhcp_relay: { upstream: { interface: "100g-1", servers: ["198.51.100.5"] } },
    });
    expect(EosDhcpServer.refused(relayed)).toEqual([
        `${at("100g-1")}, also has a DHCP relay: EOS serves no client on an interface that relays`,
    ]);

    const inVrf = serving({ dhcpv6_server: { novaram: { interface: "100g-3", dns: ["2001:db8:20::53"] } } });
    expect(EosDhcpServer.refused(inVrf)).toEqual([
        "services.dhcpv6_server.novaram.interface 100g-3, routes in a VRF, and Circuit doesn't serve DHCP there on EOS yet",
    ]);
});

test("EOS picks an IPv4 subnet by the interface's address, so the interface needs one in the network", () => {
    const device = serving({ dhcp_server: { terramix: { ...terramix, interface: "100g-4" } } });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix.interface 100g-4, has no address in 192.0.2.0/24: EOS picks the subnet by the interface's address",
    ]);
});

test("a DHCPv6 server needs an IPv6 network on its interface, and one that holds its pool", () => {
    const noAddress = serving({ dhcpv6_server: { novaram: { interface: "100g-4", dns: ["2001:db8:10::53"] } } });
    const wrongNetwork = serving({
        dhcpv6_server: { novaram: { interface: "100g-1", pool: ["2001:db8:99::1000", "2001:db8:99::1fff"] } },
    });

    expect(EosDhcpServer.refused(noAddress)).toEqual([
        "services.dhcpv6_server.novaram.interface 100g-4, has no IPv6 network: EOS picks the subnet by the interface's address",
    ]);
    expect(EosDhcpServer.refused(wrongNetwork)).toEqual([
        "services.dhcpv6_server.novaram.interface 100g-1, has no IPv6 network that holds the pool: EOS picks the subnet by the interface's address",
    ]);
    expect(EosDhcpServer.lines(noAddress)).toEqual([]);
});

test("EOS disables overlapping subnets, so overlapping IPv4 networks and IPv6 networks of one interface are refused", () => {
    const narrow = { ...terramix, network: "192.0.2.0/25", pool: ["192.0.2.10", "192.0.2.20"] } as const;
    const device = serving({ dhcp_server: { terramix, aluxis: narrow } });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.aluxis.network 192.0.2.0/25, overlaps services.dhcp_server.terramix.network 192.0.2.0/24: EOS disables both subnets, so write networks that don't overlap",
    ]);

    const sameInterface = serving({
        dhcpv6_server: {
            novaram: { interface: "100g-1", pool: ["2001:db8:10::1000", "2001:db8:10::1fff"] },
            aluxis: { interface: "100g-1", pool: ["2001:db8:10::2000", "2001:db8:10::2fff"] },
        },
    });
    expect(EosDhcpServer.refused(sameInterface)).toEqual([
        "services.dhcpv6_server.aluxis.interface 100g-1, its network 2001:db8:10::/64 overlaps that of services.dhcpv6_server.novaram: EOS disables both subnets, so serve networks that don't overlap",
    ]);
});

test("a network with bits past its length is refused, and a name with a space, which EOS can't take as one word", () => {
    const device = serving({ dhcp_server: { "terramix users": { ...terramix, network: "192.0.2.5/24" } } });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix users, a name with a space: EOS names a subnet with one word",
        "services.dhcp_server.terramix users.network 192.0.2.5/24, has bits past its length: write 192.0.2.0/24",
    ]);
    expect(
        EosDhcpServer.refused(serving({ dhcpv6_server: { "novaram guests": { interface: "100g-1", dns: ["2001:db8:10::53"] } } }))
    ).toEqual(["services.dhcpv6_server.novaram guests, a name with a space: EOS names a subnet with one word"]);
});

test("every key it renders is a key of the language", () => {
    const resolve = (pattern: string): unknown => {
        let shape: unknown = DEVICE;

        for (const part of pattern.split(".")) {
            const next = (shape as Record<string, unknown> | undefined)?.[part.replace(/\[\]$/, "")];
            shape = part.endsWith("[]") && Array.isArray(next) ? next[0] : next;
        }

        return shape;
    };

    expect(EosDhcpServer.RENDERED.filter((pattern) => resolve(pattern) === undefined)).toEqual([]);
});
