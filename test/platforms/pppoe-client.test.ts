import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Prefix } from "../../src/config/common";
import type { Device, PppoeClient, PppoeServer } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

const ISP: PppoeClient = {
    interface: "mgmt-1",
    description: "Hurricane Electric",
    user: "branch-1",
    password: { secret: "ISP_PASSWORD" },
    service_name: "as6939",
    mtu: 1492,
    prefix_delegation: { interfaces: { servers: "::1", guests: "::1" } },
};

const OLT: PppoeServer = {
    interfaces: ["servers"],
    local_address: "100.64.0.1",
    pool: ["100.64.0.2", "100.64.63.254"],
    mtu: 1492,
    radius: [{ address: "192.0.2.10", secret_key: { secret: "RADIUS" } }],
    prefix_delegation: { pool: "2001:db8:100:8000::/49", prefix_length: 56 },
};

function withPppoe(clients: Record<string, PppoeClient>, servers: Record<string, PppoeServer> = {}): Device {
    const device = structuredClone(Fixtures.device("platforms--example-router"));
    device.interfaces = { ...device.interfaces, pppoe_client: clients };
    device.services = { ...device.services, pppoe_server: servers };
    return device;
}

const routeros = Platforms.get("routeros");

const sent = (desired: string, current: string) => routeros.plan(desired, current, options).steps.flatMap((step) => step.send);

const errors = (device: Device) =>
    Checks.run([device], undefined)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

test("RouterOS writes an enabled client without DNS servers and without a default route, and a DHCPv6 client that requests a prefix", () => {
    const desired = routeros.render(withPppoe({ internet: ISP }));

    expect(desired).toContain(
        '/interface pppoe-client\nadd comment="Hurricane Electric" disabled=no interface=ether1 max-mru=1492 max-mtu=1492 name=internet password="<secret:ISP_PASSWORD>" service-name=as6939 user=branch-1'
    );
    expect(desired).toContain("/ipv6 dhcp-client\nadd interface=internet pool-name=internet request=prefix use-peer-dns=no");
    expect(desired).toContain("add address=::1 advertise=yes from-pool=internet interface=servers");
    expect(desired).toContain("add address=::1 advertise=no from-pool=internet interface=guests");
    expect(sent(desired, desired)).toEqual([]);
});

test("the RouterOS plan is empty before and after the session has its prefix, for all /64 prefixes that the interfaces can get", () => {
    const desired = routeros.render(withPppoe({ internet: ISP }));
    const servers = "add address=::1 advertise=yes from-pool=internet interface=servers";
    const guests = "add address=::1 advertise=no from-pool=internet interface=guests";

    const down = desired
        .replace(servers, "# address pool error: pool not found: internet (4)\nadd address=::1/64 from-pool=internet interface=servers")
        .replace(
            guests,
            "# address pool error: pool not found: internet (4)\nadd address=::1/64 advertise=no from-pool=internet interface=guests"
        );
    const up = desired
        .replace(servers, "add address=::1 from-pool=internet interface=servers")
        .replace(guests, "add address=0:0:0:1::1 advertise=no from-pool=internet interface=guests");

    for (const printed of [down, up]) {
        expect(printed).not.toBe(desired);
        expect(sent(desired, printed)).toEqual([]);
    }
    expect(sent(desired, up.replace("0:0:0:1::1", "0:0:0:1::2"))).toEqual([
        "/ipv6 address set [ find from-pool=internet and interface=guests and !dynamic ] address=::1",
    ]);
});

test("RouterOS requests a prefix length with a hint, and removes the hint when the config has no hint", () => {
    const hinted = withPppoe({ internet: { ...ISP, prefix_delegation: { ...ISP.prefix_delegation!, prefix_length: 56 } } });
    const desired = routeros.render(hinted);

    expect(desired).toContain(
        "/ipv6 dhcp-client\nadd interface=internet pool-name=internet prefix-hint=::/56 request=prefix use-peer-dns=no"
    );
    expect(sent(desired, desired)).toEqual([]);
    expect(sent(routeros.render(withPppoe({ internet: ISP })), desired)).toEqual([
        "/ipv6 dhcp-client set [ find interface=internet ] prefix-hint=::/0",
    ]);
});

test("RouterOS requests a full prefix with a hint in the format of RFC 5952, and changes the hint without a new client", () => {
    const asking = (prefix: Prefix) => withPppoe({ internet: { ...ISP, prefix_delegation: { ...ISP.prefix_delegation!, prefix } } });
    const desired = routeros.render(asking("2001:DB8:100:A500:0::/56"));

    expect(desired).toContain(
        "/ipv6 dhcp-client\nadd interface=internet pool-name=internet prefix-hint=2001:db8:100:a500::/56 request=prefix use-peer-dns=no"
    );
    expect(sent(desired, desired)).toEqual([]);
    expect(sent(routeros.render(asking("2001:db8:100:b600::/56")), desired)).toEqual([
        "/ipv6 dhcp-client set [ find interface=internet ] prefix-hint=2001:db8:100:b600::/56",
    ]);
    expect(sent(routeros.render(withPppoe({ internet: ISP })), desired)).toEqual([
        "/ipv6 dhcp-client set [ find interface=internet ] prefix-hint=::/0",
    ]);
});

test("RouterOS adds the client before the entries that use its name, and removes it after them", () => {
    const device = withPppoe({ internet: ISP });
    device.routing = { ...device.routing, static_routes: [{ prefix: "::/0", interface: "internet" }] };
    const added = sent(routeros.render(device), routeros.render(withPppoe({})));
    const removed = sent(routeros.render(withPppoe({})), routeros.render(device));
    const at = (plan: string[], start: string) => plan.findIndex((line) => line.startsWith(start));

    for (const named of ["/ipv6 dhcp-client", "/ipv6 address", "/ipv6 route"]) {
        expect(at(added, "/interface pppoe-client add"), named).toBeLessThan(at(added, `${named} add`));
        expect(at(removed, "/interface pppoe-client remove"), named).toBeGreaterThan(at(removed, `${named} remove`));
    }
});

test("RouterOS puts a client and its routes in its VRF, and removes them from the VRF when the config does not have it", () => {
    const { prefix_delegation: _delegation, ...client } = ISP;
    const inVrf = (vrf: string | undefined) => {
        const device = withPppoe({ internet: { ...client, vrf } });
        device.routing = { ...device.routing, static_routes: [{ prefix: "0.0.0.0/0", interface: "internet", vrf }] };
        return routeros.render(device);
    };
    const desired = inVrf("guests");

    expect(desired).toContain('add comment="Kept apart from everything else" interfaces="guests,internet" name=guests');
    expect(desired).toContain("add dst-address=0.0.0.0/0 gateway=internet@guests routing-table=guests");
    expect(sent(desired, desired)).toEqual([]);

    const plan = sent(inVrf(undefined), desired);
    expect(plan).toContain("/ip vrf set [ find name=guests ] interfaces=guests");
    expect(plan).toContain("/ip route add dst-address=0.0.0.0/0 gateway=internet");
});

test("RouterOS rejects a VRF without an interface, because it cannot have one", () => {
    const device = withPppoe({});
    device.routing = { ...device.routing, vrfs: { ...device.routing?.vrfs, wan: { description: "The provider's internet" } } };
    expect(routeros.unsupported(device)).toContain(
        "routing.vrfs.wan: The VRF has no interface, and RouterOS needs an interface in each VRF. Write vrf on its interfaces, or remove the VRF."
    );
});

test("validate accepts a route through a client only in the VRF of the client", () => {
    const device = withPppoe({ internet: { ...ISP, vrf: "guests" }, backup: { ...ISP, interface: "sfp-3" } });
    device.routing = {
        ...device.routing,
        static_routes: [
            { prefix: "0.0.0.0/0", interface: "internet" },
            { prefix: "::/0", interface: "backup", vrf: "guests" },
        ],
    };

    expect(errors(device).filter((message) => message.startsWith("routing.static_routes"))).toEqual([
        'routing.static_routes 0.0.0.0/0 uses interfaces.pppoe_client.internet, which is in VRF guests. Write vrf: "guests" on the route.',
        'routing.static_routes ::/0 is in VRF guests, but interfaces.pppoe_client.backup is in the main routing table. Write vrf: "guests" on the client, or remove vrf from the route.',
    ]);
});

test("RouterOS delegates the prefixes of a PPPoE server from a pool in its profile, and removes a pool that a person set manually", () => {
    const desired = routeros.render(withPppoe({}, { "olt-1": OLT }));

    expect(desired).toContain("add name=olt-1-pd prefix=2001:db8:100:8000::/49 prefix-length=56");
    expect(desired).toContain("add dhcpv6-pd-pool=olt-1-pd local-address=100.64.0.1 name=olt-1 remote-address=olt-1");

    const plan = sent(desired, routeros.render(withPppoe({})));
    const at = (start: string) => plan.findIndex((line) => line.startsWith(start));
    expect(at("/ipv6 pool add name=olt-1-pd")).toBeLessThan(at("/ppp profile add"));

    const stray = `${desired}/ppp profile\nset *0 dhcpv6-pd-pool=olt-1-pd remote-ipv6-prefix-pool=olt-1-pd\n`;
    expect(sent(desired, stray)).toEqual(['/ppp profile set *0 dhcpv6-pd-pool="" remote-ipv6-prefix-pool=""']);
});

test("RouterOS gives each session a /64 from a pool in its profile, and the default ND entry, which stays on, announces it", () => {
    const slaac: PppoeServer = { ...OLT, slaac: { pool: "2001:db8:100:1000::/52" } };
    const desired = routeros.render(withPppoe({}, { "olt-1": slaac }));

    expect(desired).toContain("add name=olt-1-slaac prefix=2001:db8:100:1000::/52 prefix-length=64");
    expect(desired).toContain("local-address=100.64.0.1 name=olt-1 remote-address=olt-1 remote-ipv6-prefix-pool=olt-1-slaac");
    expect(sent(desired, desired)).toEqual([]);
    expect(desired).not.toContain("set [ find default=yes ] disabled=yes");
    expect(routeros.render(withPppoe({}))).toContain("set [ find default=yes ] disabled=yes");

    const dropped = sent(routeros.render(withPppoe({}, { "olt-1": OLT })), desired);
    expect(dropped).toContain('/ppp profile set [ find name=olt-1 ] remote-ipv6-prefix-pool=""');
    expect(dropped).toContain("/ipv6 pool remove [ find name=olt-1-slaac ]");
});

test("RouterOS accepts router advertisements only on the session of a client, and resets that when the config does not have it", () => {
    const desired = routeros.render(withPppoe({ internet: { ...ISP, slaac: true } }));

    expect(desired).toContain("add name=slaac");
    expect(desired).toContain("add interface=internet list=slaac");
    expect(desired).toContain("/ipv6 settings\nset accept-router-advertisements=yes accept-router-advertisements-on=slaac");
    expect(sent(desired, desired)).toEqual([]);

    const printed = desired.replace(
        "/ipv6 settings\n",
        "/ipv6 settings\n# ipv6 *accept router advertisements* configuration has changed, please restart device to apply settings\n"
    );
    expect(sent(desired, printed)).toEqual([]);

    const dropped = sent(routeros.render(withPppoe({ internet: ISP })), desired);
    expect(dropped).toContain(
        "/ipv6 settings set accept-router-advertisements=yes-if-forwarding-disabled accept-router-advertisements-on=all"
    );
    expect(dropped).toContain("/interface list remove [ find name=slaac ]");
});

test("RouterOS rejects a client with the name of an IPv6 pool that Circuit writes", () => {
    const device = withPppoe({ "olt-1-pd": { ...ISP, interface: "mgmt-1" } }, { "olt-1": OLT });
    expect(routeros.unsupported(device)).toContain(
        "interfaces.pppoe_client.olt-1-pd: services.pppoe_server.olt-1 has an IPv6 pool with this name. The pool for the delegated prefix of the client also gets this name. Give the client a different name."
    );
});

test("the platforms other than RouterOS and FortiOS reject a PPPoE client, and each error gives the cause", () => {
    for (const platform of ["junos", "vrp", "raisecom-ros"]) {
        const [fixture] = Fixtures.ofPlatform(platform);
        const device = structuredClone(Fixtures.device(fixture ?? ""));
        const port = Object.keys(device.interfaces?.ethernet ?? {})[0]!;
        const { prefix_delegation: _delegation, ...client } = ISP;
        device.interfaces = { ...device.interfaces, pppoe_client: { internet: { ...client, interface: port } } };

        const refused = Platforms.get(platform)
            .unsupported(device)
            .filter((path) => path.startsWith("interfaces.pppoe_client.internet"));
        expect(refused[0], platform).toMatch(/^interfaces\.pppoe_client\.internet[:,] .*PPPoE.+/);
    }
});

test("validate checks the login, the port of the session, the MTU, and the interfaces that receive the prefix", () => {
    const device = withPppoe({
        internet: {
            ...ISP,
            user: " ",
            interface: "sfp-1",
            mtu: 1500,
            prefix_delegation: { interfaces: { internet: "::1", "sfp-1": "::1" } },
        },
        backup: { ...ISP, interface: "sfp-3", prefix_delegation: { interfaces: { servers: "2001:db8::1", guests: "::" } } },
        fiber: { ...ISP, interface: "uplink", prefix_delegation: { interfaces: { servers: "::1", "sfp-4": "::1", "sfp-2": "::1" } } },
    });

    expect(errors(device).filter((message) => message.startsWith("interfaces.pppoe_client"))).toEqual([
        "interfaces.pppoe_client.internet.user is empty. Write the user name that the provider gave you.",
        "interfaces.pppoe_client.internet.interface sfp-1 is in LAG uplink. Write the LAG, not the port.",
        "interfaces.pppoe_client.internet.mtu 1500 is not an integer from 576 to 1492, which is the maximum of RFC 2516.",
        "interfaces.pppoe_client.internet.prefix_delegation.interfaces.internet is the connection to the provider. Give the prefix to an interface that connects to your hosts.",
        "interfaces.pppoe_client.internet.prefix_delegation.interfaces.sfp-1 is the connection to the provider. Give the prefix to an interface that connects to your hosts.",
        "interfaces.pppoe_client.backup.interface sfp-3 has VLANs, thus the client cannot run on it. Write a port without VLANs, or a VLAN interface of the VLAN that connects to the provider.",
        "interfaces.pppoe_client.backup.prefix_delegation.interfaces.servers: '2001:db8::1' is not the last 64 bits of an address. Write only these bits, such as ::1. The first 64 bits come from the prefix.",
        "interfaces.pppoe_client.backup.prefix_delegation.interfaces.guests is in guests, but the session and its routes are in the main routing table. Put the interface and the client in the same VRF.",
        "interfaces.pppoe_client.backup.prefix_delegation.interfaces.guests: '::' is not the last 64 bits of an address. Write only these bits, such as ::1. The first 64 bits come from the prefix.",
        "interfaces.pppoe_client.fiber.prefix_delegation.interfaces.servers also gets a prefix from interfaces.pppoe_client.backup. Remove it from one of the two.",
        "interfaces.pppoe_client.fiber.prefix_delegation.interfaces.sfp-4 has VLANs, thus it cannot have an address. Give the prefix to the VLAN interface of its VLAN.",
        "interfaces.pppoe_client.fiber.prefix_delegation.interfaces.sfp-2 is in LAG uplink. Give the prefix to the LAG.",
    ]);
});

test("validate accepts only a prefix hint that contains a /64 for each interface in the list", () => {
    const hint = (prefix_length: number) => ({ ...ISP, prefix_delegation: { ...ISP.prefix_delegation!, prefix_length } });
    const device = withPppoe({
        internet: hint(64),
        backup: { ...hint(0), interface: "sfp-2" },
        fiber: { ...hint(63), interface: "sfp-3" },
    });

    expect(errors(device).filter((message) => message.includes("prefix_length"))).toEqual([
        "interfaces.pppoe_client.internet.prefix_delegation.prefix_length 64 is not an integer from 1 to 63. The prefix must contain a /64 for each interface.",
        "interfaces.pppoe_client.backup.prefix_delegation.prefix_length 0 is not an integer from 1 to 63. The prefix must contain a /64 for each interface.",
    ]);
});

test("validate accepts a full prefix only when it is the one hint, is valid, and contains a /64 for each interface", () => {
    const asking = (prefix_delegation: Partial<NonNullable<PppoeClient["prefix_delegation"]>>, port: string) => ({
        ...ISP,
        interface: port,
        prefix_delegation: { ...ISP.prefix_delegation!, ...prefix_delegation },
    });
    const device = withPppoe({
        internet: asking({ prefix: "2001:db8:100:a500::/56" }, "mgmt-1"),
        both: asking({ prefix: "2001:db8:100:a500::/56", prefix_length: 56 }, "sfp-2"),
        legacy: asking({ prefix: "100.64.0.0/10" }, "sfp-3"),
        bits: asking({ prefix: "2001:db8:100:a501::/56" }, "sfp-4"),
        long: asking({ prefix: "2001:db8:100:a500::/64" }, "uplink"),
    });

    expect(errors(device).filter((message) => message.includes(".prefix_delegation") && !message.includes(".interfaces."))).toEqual([
        "interfaces.pppoe_client.both.prefix_delegation has prefix and prefix_length. Remove prefix_length, because prefix contains its length.",
        "interfaces.pppoe_client.legacy.prefix_delegation.prefix '100.64.0.0/10' is not an IPv6 prefix with its length, such as 2001:db8:100:a500::/56.",
        "interfaces.pppoe_client.bits.prefix_delegation.prefix 2001:db8:100:a501::/56 has bits after its length. Write 2001:db8:100:a500::/56.",
        "interfaces.pppoe_client.long.prefix_delegation.prefix 2001:db8:100:a500::/64 is a /64. Write a prefix from /1 to /63. The prefix must contain a /64 for each interface.",
    ]);
});

test("validate checks the delegated prefixes of a PPPoE server as it does for a DHCPv6 server", () => {
    const device = withPppoe({}, { "olt-1": { ...OLT, prefix_delegation: { pool: "2001:db8:100:8000::/49", prefix_length: 48 } } });
    expect(errors(device)).toContain(
        "services.pppoe_server.olt-1.prefix_delegation.prefix_length 48 is not an integer from 50 to 128. Each delegated prefix must be a part of pool, which is a /49."
    );
});

test("validate accepts the /64s of the sessions only from an IPv6 prefix that is shorter than a /64 and different from the delegated prefixes", () => {
    const device = withPppoe(
        {},
        {
            "olt-1": { ...OLT, slaac: { pool: "2001:db8:100:8000::/52" } },
            "olt-2": { ...OLT, interfaces: ["guests"], slaac: { pool: "2001:db8:100:1001::/64" } },
            "olt-3": { ...OLT, interfaces: ["sfp-3"], slaac: { pool: "100.64.0.0/10" } },
        }
    );
    expect(errors(device).filter((message) => message.includes(".slaac."))).toEqual([
        "services.pppoe_server.olt-1.slaac.pool 2001:db8:100:8000::/52 has some of the addresses of prefix_delegation.pool 2001:db8:100:8000::/49. Give each a different prefix.",
        "services.pppoe_server.olt-2.slaac.pool 2001:db8:100:1001::/64 does not contain more than one /64. Write a larger prefix, which contains a /64 for each session.",
        "services.pppoe_server.olt-3.slaac.pool '100.64.0.0/10' is not an IPv6 prefix, such as 2001:db8:100:1000::/52.",
    ]);
});
