import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosDhcpServer } from "../../src/platforms/eos/dhcp-server";

const edge = {
    name: "edge-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    switching: { vlans: { users: { id: 10 }, guests: { id: 20 } } },
    interfaces: {
        ethernet: {
            "qsfp-1": { addresses: ["192.0.2.1/24", "2001:db8:10::1/64", "2001:db8:11::1/64"] },
            "qsfp-2": { trunk_vlans: ["users"] },
            "qsfp-3": { vrf: "customers", addresses: ["198.51.100.1/24", "2001:db8:20::1/64"] },
            "qsfp-4": { addresses: ["203.0.113.1/25"] },
            "mgmt-1": { addresses: ["198.51.100.129/25"] },
        },
        lag: { uplink: { id: 1, access_vlan: "users" } },
        loopback: { lo0: { addresses: ["192.0.2.255/32"] } },
        vlan_interface: { users: { vlan: "users", addresses: ["203.0.113.129/25", "2001:db8:30::1/64"] } },
    },
} as Device;

const serving = (services: Device["services"]): Device => ({ ...edge, services });

const terramix = {
    interface: "qsfp-1",
    network: "192.0.2.0/24",
    gateway: "192.0.2.1",
    pool: ["192.0.2.100", "192.0.2.199"],
} as const;

test("an IPv4 server is a subnet with all its settings, and its interface answers IPv4 clients", () => {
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
    expect(EosDhcpServer.interfaceLines(device, "qsfp-1")).toEqual(["dhcp server ipv4"]);
    expect(EosDhcpServer.interfaceLines(device, "qsfp-4")).toEqual([]);
    expect(EosDhcpServer.refused(device)).toEqual([]);
});

test("a server with only the necessary keys has no reservations, DNS servers, or lease", () => {
    expect(EosDhcpServer.lines(serving({ dhcp_server: { terramix } }))).toEqual([
        "dhcp server",
        "   subnet 192.0.2.0/24",
        "      range 192.0.2.100 192.0.2.199",
        "      name terramix",
        "      default-gateway 192.0.2.1",
    ]);
});

test("without a server, the render is empty", () => {
    expect(EosDhcpServer.lines(edge)).toEqual([]);
    expect(EosDhcpServer.interfaceLines(edge, "qsfp-1")).toEqual([]);
    expect(EosDhcpServer.refused(edge)).toEqual([]);
});

test("a lease has days, hours, and minutes", () => {
    const lease = (seconds: number) =>
        EosDhcpServer.lines(serving({ dhcp_server: { terramix: { ...terramix, lease_time: seconds } } })).find((line) =>
            line.includes("lease time")
        );

    expect(lease(60)).toBe("      lease time 0 days 0 hours 1 minutes");
    expect(lease(86_400)).toBe("      lease time 1 days 0 hours 0 minutes");
    expect(lease(2 * 86_400 + 3 * 3600 + 15 * 60)).toBe("      lease time 2 days 3 hours 15 minutes");
    expect(lease(2000 * 86_400 + 23 * 3600 + 59 * 60)).toBe("      lease time 2000 days 23 hours 59 minutes");
});

test("a DHCPv6 server is the subnet of its interface that contains its pool, with its range, name, DNS servers, and lease", () => {
    const device = serving({
        dhcpv6_server: {
            novaram: {
                interface: "qsfp-1",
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
    expect(EosDhcpServer.interfaceLines(device, "qsfp-1")).toEqual(["dhcp server ipv6"]);
    expect(EosDhcpServer.refused(device)).toEqual([]);
});

test("a stateless DHCPv6 server has its DNS servers in the first IPv6 network of its interface, without a range", () => {
    const device = serving({ dhcpv6_server: { novaram: { interface: "users", dns: ["2001:db8:30::53"] } } });

    expect(EosDhcpServer.lines(device)).toEqual([
        "dhcp server",
        "   subnet 2001:db8:30::/64",
        "      name novaram",
        "      dns server 2001:db8:30::53",
    ]);
    expect(EosDhcpServer.interfaceLines(device, "users")).toEqual(["dhcp server ipv6"]);
});

test("servers of the two families are in one `dhcp server` block, and an interface for the two has the two lines", () => {
    const device = serving({
        dhcpv6_server: { aluxis6: { interface: "qsfp-1", dns: ["2001:db8:10::53"] } },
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
    expect(EosDhcpServer.interfaceLines(device, "qsfp-1")).toEqual(["dhcp server ipv4", "dhcp server ipv6"]);
    expect(EosDhcpServer.interfaceLines(device, "users")).toEqual(["dhcp server ipv4"]);
    expect(EosDhcpServer.refused(device)).toEqual([]);
});

test("two servers on one interface write its line one time", () => {
    const device = serving({
        dhcp_server: {
            terramix,
            aluxis: { ...terramix, network: "198.51.100.0/24", gateway: "198.51.100.1", pool: ["198.51.100.10", "198.51.100.20"] },
        },
    });

    expect(EosDhcpServer.interfaceLines(device, "qsfp-1")).toEqual(["dhcp server ipv4"]);
});

test("Circuit rejects RADIUS, its accounting, a relay, and a delegated prefix, each with its cause", () => {
    const radius = [{ address: "198.51.100.5", secret_key: { secret: "DHCP_RADIUS_KEY" } }] as const;
    const device = serving({
        dhcp_server: { terramix: { ...terramix, radius, acct_interim_interval: 600, relay: "192.0.2.2" } },
        dhcpv6_server: {
            novaram: {
                interface: "qsfp-1",
                pool: ["2001:db8:11::1000", "2001:db8:11::1fff"],
                prefix_delegation: { pool: "2001:db8:100:8000::/49", prefix_length: 56 },
                radius,
                acct_interim_interval: 600,
            },
        },
    });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix.radius: The DHCP server of EOS does not use a RADIUS server. Remove it.",
        "services.dhcp_server.terramix.acct_interim_interval: The DHCP server of EOS sends no accounting. Remove it.",
        "services.dhcp_server.terramix.relay 192.0.2.2: EOS selects a subnet by the address of its interface. Its manual gives no procedure for the clients of a relay. Remove it.",
        "services.dhcpv6_server.novaram.radius: The DHCP server of EOS does not use a RADIUS server. Remove it.",
        "services.dhcpv6_server.novaram.acct_interim_interval: The DHCP server of EOS sends no accounting. Remove it.",
        "services.dhcpv6_server.novaram.prefix_delegation: EOS gives one block to one router, and accepts no length for each prefix. Remove it, or use a different DHCPv6 server that accepts a length.",
    ]);
});

test("Circuit rejects the description of a reservation, because EOS keeps a host name there", () => {
    const device = serving({
        dhcp_server: {
            terramix: { ...terramix, reservations: [{ address: "192.0.2.10", mac: "02:00:5e:00:53:01", description: "Terramix printer" }] },
        },
    });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix.reservations[0].description: EOS keeps a host name for a reservation, not a description. Remove it.",
    ]);
});

test("a subnet has a maximum of two DNS servers, and an IPv4 server has no IPv6 DNS servers", () => {
    const three = ["198.51.100.53", "198.51.100.54", "198.51.100.55"] as const;
    const v6 = serving({ dhcp_server: { terramix: { ...terramix, dns: ["198.51.100.53", "2001:db8::53"] } } });

    expect(EosDhcpServer.refused(serving({ dhcp_server: { terramix: { ...terramix, dns: three } } }))).toEqual([
        "services.dhcp_server.terramix.dns: EOS accepts 2 servers for a subnet. Write a maximum of 2.",
    ]);
    expect(EosDhcpServer.refused(v6)).toEqual([
        "services.dhcp_server.terramix.dns: An IPv4 client cannot use an IPv6 server. Write IPv4 addresses.",
    ]);
    expect(
        EosDhcpServer.refused(
            serving({
                dhcpv6_server: {
                    novaram: { interface: "qsfp-1", dns: ["2001:db8::53", "2001:db8::54", "2001:db8::55"] },
                },
            })
        )
    ).toEqual(["services.dhcpv6_server.novaram.dns: EOS accepts 2 servers for a subnet. Write a maximum of 2."]);
});

test("a lease must be in full minutes, from one minute to 2000 days, 23 hours, and 59 minutes", () => {
    const refused = (seconds: number, group: "dhcp_server" | "dhcpv6_server" = "dhcp_server") =>
        EosDhcpServer.refused(
            serving(
                group === "dhcp_server"
                    ? { dhcp_server: { terramix: { ...terramix, lease_time: seconds } } }
                    : { dhcpv6_server: { novaram: { interface: "qsfp-1", dns: ["2001:db8:10::53"], lease_time: seconds } } }
            )
        );
    const message = (group: string, name: string, seconds: number) =>
        `services.${group}.${name}.lease_time ${seconds}: EOS accepts a lease in steps of 60 seconds, to a maximum of 2000 days, 23 hours, and 59 minutes. Write seconds in that range.`;

    expect(refused(90)).toEqual([message("dhcp_server", "terramix", 90)]);
    expect(refused(0)).toEqual([message("dhcp_server", "terramix", 0)]);
    expect(refused(2001 * 86_400)).toEqual([message("dhcp_server", "terramix", 2001 * 86_400)]);
    expect(refused(45, "dhcpv6_server")).toEqual([message("dhcpv6_server", "novaram", 45)]);
    expect(refused(60)).toEqual([]);
    expect(refused(2000 * 86_400 + 23 * 3600 + 59 * 60)).toEqual([]);
});

test("an interface must be a port that routes, a LAG, or a VLAN interface in the default VRF, without a relay", () => {
    const on = (name: string) => EosDhcpServer.refused(serving({ dhcp_server: { terramix: { ...terramix, interface: name } } }));
    const at = (name: string) => `services.dhcp_server.terramix.interface ${name}`;

    expect(on("lo0")).toContain(`${at("lo0")}: A loopback has no clients. Write a port that routes, a LAG, or a VLAN interface.`);
    expect(on("qsfp-2")).toContain(
        `${at("qsfp-2")}: The port or LAG switches. Write the VLAN interface of its VLAN, or a port that routes.`
    );
    expect(on("uplink")).toContain(
        `${at("uplink")}: The port or LAG switches. Write the VLAN interface of its VLAN, or a port that routes.`
    );
    expect(on("mgmt-1")).toContain(
        `${at("mgmt-1")}: EOS has no DHCP server on the management port. Write a port that routes, a LAG, or a VLAN interface.`
    );
    expect(on("qsfp-3")).toContain(
        `${at("qsfp-3")}: The interface is in a VRF. Circuit does not build a DHCP server there on EOS at this time.`
    );

    const tunnel = { local_address: "192.0.2.1", remote_address: "203.0.113.20", addresses: ["192.0.2.2/24"] };
    const overGre = { ...edge, interfaces: { ...edge.interfaces, gre: { "terramix-office": tunnel } } } as Device;
    expect(
        EosDhcpServer.refused({ ...overGre, services: { dhcp_server: { terramix: { ...terramix, interface: "terramix-office" } } } })
    ).toEqual([
        `${at("terramix-office")}: Circuit does not build a DHCP server on a GRE tunnel on EOS at this time. Write a port that routes, a LAG, or a VLAN interface.`,
    ]);

    const relayed = serving({
        dhcp_server: { terramix },
        dhcp_relay: { upstream: { interface: "qsfp-1", servers: ["198.51.100.5"] } },
    });
    expect(EosDhcpServer.refused(relayed)).toEqual([
        `${at("qsfp-1")}: The interface also has a DHCP relay. EOS cannot run a server and a relay on one interface.`,
    ]);

    const inVrf = serving({ dhcpv6_server: { novaram: { interface: "qsfp-3", dns: ["2001:db8:20::53"] } } });
    expect(EosDhcpServer.refused(inVrf)).toEqual([
        "services.dhcpv6_server.novaram.interface qsfp-3: The interface is in a VRF. Circuit does not build a DHCP server there on EOS at this time.",
    ]);
});

test("EOS selects an IPv4 subnet by the address of the interface, thus the interface must have one in the network", () => {
    const device = serving({ dhcp_server: { terramix: { ...terramix, interface: "qsfp-4" } } });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix.interface qsfp-4: The interface has no address in 192.0.2.0/24. EOS selects the subnet by the address of the interface.",
    ]);
});

test("a DHCPv6 server must have an IPv6 network on its interface, and that network must contain its pool", () => {
    const noAddress = serving({ dhcpv6_server: { novaram: { interface: "qsfp-4", dns: ["2001:db8:10::53"] } } });
    const wrongNetwork = serving({
        dhcpv6_server: { novaram: { interface: "qsfp-1", pool: ["2001:db8:99::1000", "2001:db8:99::1fff"] } },
    });

    expect(EosDhcpServer.refused(noAddress)).toEqual([
        "services.dhcpv6_server.novaram.interface qsfp-4: The interface has no IPv6 network. EOS selects the subnet by the address of the interface.",
    ]);
    expect(EosDhcpServer.refused(wrongNetwork)).toEqual([
        "services.dhcpv6_server.novaram.interface qsfp-1: The interface has no IPv6 network that contains the pool. EOS selects the subnet by the address of the interface.",
    ]);
    expect(EosDhcpServer.lines(noAddress)).toEqual([]);
});

test("Circuit rejects networks that overlap in each family, because EOS disables the two subnets", () => {
    const narrow = { ...terramix, network: "192.0.2.0/25", pool: ["192.0.2.10", "192.0.2.20"] } as const;
    const device = serving({ dhcp_server: { terramix, aluxis: narrow } });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.aluxis.network 192.0.2.0/25: The network overlaps services.dhcp_server.terramix.network 192.0.2.0/24. EOS disables the two subnets. Write networks that do not overlap.",
    ]);

    const sameInterface = serving({
        dhcpv6_server: {
            novaram: { interface: "qsfp-1", pool: ["2001:db8:10::1000", "2001:db8:10::1fff"] },
            aluxis: { interface: "qsfp-1", pool: ["2001:db8:10::2000", "2001:db8:10::2fff"] },
        },
    });
    expect(EosDhcpServer.refused(sameInterface)).toEqual([
        "services.dhcpv6_server.aluxis.interface qsfp-1: Its network 2001:db8:10::/64 overlaps the network of services.dhcpv6_server.novaram. EOS disables the two subnets. Use networks that do not overlap.",
    ]);
});

test("Circuit rejects a network with bits after its length, and a name with a space", () => {
    const device = serving({ dhcp_server: { "terramix users": { ...terramix, network: "192.0.2.5/24" } } });

    expect(EosDhcpServer.refused(device)).toEqual([
        "services.dhcp_server.terramix users: The name has a space, and EOS gives a subnet a name of one word. Write a different name.",
        "services.dhcp_server.terramix users.network 192.0.2.5/24: The address has bits after its length. Write 192.0.2.0/24.",
    ]);
    expect(
        EosDhcpServer.refused(serving({ dhcpv6_server: { "novaram guests": { interface: "qsfp-1", dns: ["2001:db8:10::53"] } } }))
    ).toEqual([
        "services.dhcpv6_server.novaram guests: The name has a space, and EOS gives a subnet a name of one word. Write a different name.",
    ]);
});

test("each key that EosDhcpServer renders is a key of the language", () => {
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
