import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { Platforms } from "../../src/platforms";
import type { Device, StaticRoute } from "../../src/model";
import { Fixtures } from "../fixtures";

const router = Fixtures.device("platforms--example-router");

const withRoutes = (routes: StaticRoute[]): string =>
    Platforms.get("routeros").render({ ...router, routing: { ...router.routing, static_routes: routes } });

const routerOsSends = (desired: string, current: string): string[] => {
    const plan = Platforms.get("routeros").plan(desired, current, { secrets: false, rollback: 10 });
    expect(plan.problems).toEqual([]);
    return plan.steps.flatMap((step) => step.send);
};

const mainRoute = (prefix: string, gateway: string) =>
    `[ find dst-address="${prefix}" and (routing-table=main or !routing-table) and ${gateway} and !dynamic ]`;

for (const [menu, prefix, link1, link2] of [
    ["/ip route", "0.0.0.0/0", "192.0.2.1", "198.51.100.1"],
    ["/ipv6 route", "::/0", "2001:db8:1::1", "2001:db8:2::1"],
] as const) {
    test(`${menu}: Two routes to one prefix in one table, through two gateways, are two routes`, () => {
        const first: StaticRoute = { prefix, next_hop: link1, description: "Through link 1" };
        const second: StaticRoute = { prefix, next_hop: link2, distance: 2, description: "Through link 2" };
        const both = withRoutes([first, second]);
        const one = withRoutes([first]);

        expect(routerOsSends(both, one)).toEqual([
            `${menu} add comment="Through link 2" distance=2 dst-address=${prefix} gateway=${link2}`,
        ]);
        expect(routerOsSends(both, both)).toEqual([]);
        expect(routerOsSends(one, both)).toEqual([`${menu} remove ${mainRoute(prefix, `gateway=${link2}`)}`]);
    });
}

test("A blackhole route and a route through a gateway to one prefix are two routes", () => {
    const customer: StaticRoute = { prefix: "198.51.100.0/24", next_hop: "192.0.2.10", description: "Customer" };
    const originate: StaticRoute = { prefix: "198.51.100.0/24", blackhole: true, distance: 254, description: "Originate" };
    const both = withRoutes([customer, originate]);

    expect(routerOsSends(both, withRoutes([customer]))).toEqual([
        "/ip route add blackhole comment=Originate distance=254 dst-address=198.51.100.0/24",
    ]);
    expect(routerOsSends(both, both)).toEqual([]);
    expect(routerOsSends(withRoutes([customer]), both)).toEqual([`/ip route remove ${mainRoute("198.51.100.0/24", "!gateway")}`]);
    expect(routerOsSends(withRoutes([originate]), both)).toEqual([
        `/ip route remove ${mainRoute("198.51.100.0/24", "gateway=192.0.2.10")}`,
    ]);
});

test("When a route changes to a blackhole, or back, the plan removes the previous route and not the new one", () => {
    const forward = withRoutes([{ prefix: "198.51.100.0/24", next_hop: "192.0.2.10" }]);
    const discard = withRoutes([{ prefix: "198.51.100.0/24", blackhole: true }]);

    expect(routerOsSends(discard, forward)).toEqual([
        "/ip route add blackhole dst-address=198.51.100.0/24",
        `/ip route remove ${mainRoute("198.51.100.0/24", "gateway=192.0.2.10")}`,
    ]);
    expect(routerOsSends(forward, discard)).toEqual([
        "/ip route add dst-address=198.51.100.0/24 gateway=192.0.2.10",
        `/ip route remove ${mainRoute("198.51.100.0/24", "!gateway")}`,
    ]);
});

test("When the gateway of a route changes, the plan adds the new route before it removes the previous route", () => {
    const before = withRoutes([
        { prefix: "0.0.0.0/0", next_hop: "192.0.2.1" },
        { prefix: "::/0", next_hop: "2001:db8:1::1" },
    ]);
    const after = withRoutes([
        { prefix: "0.0.0.0/0", next_hop: "198.51.100.1" },
        { prefix: "::/0", next_hop: "2001:db8:2::1" },
    ]);

    expect(routerOsSends(after, before)).toEqual([
        "/ip route add dst-address=0.0.0.0/0 gateway=198.51.100.1",
        "/ipv6 route add dst-address=::/0 gateway=2001:db8:2::1",
        `/ipv6 route remove ${mainRoute("::/0", "gateway=2001:db8:1::1")}`,
        `/ip route remove ${mainRoute("0.0.0.0/0", "gateway=192.0.2.1")}`,
    ]);
});

test("The name of the interface identifies a route through it, and an IPv6 gateway in a different format is the same route", () => {
    const throughPort = withRoutes([{ prefix: "192.0.2.0/24", interface: "sfp-1" }]);
    expect(throughPort).toContain("\nadd dst-address=192.0.2.0/24 gateway=sfp28-1\n");
    expect(routerOsSends(withRoutes([]), throughPort)).toEqual([`/ip route remove ${mainRoute("192.0.2.0/24", "gateway=sfp28-1")}`]);

    const written = withRoutes([{ prefix: "::/0", next_hop: "2001:DB8:1:0::1" }]);
    expect(written).toContain("gateway=2001:DB8:1:0::1");
    expect(routerOsSends(written, written.replace("gateway=2001:DB8:1:0::1", "gateway=2001:db8:1::1"))).toEqual([]);

    const linkLocal = ["/ipv6 route", "add dst-address=::/0 gateway=fe80::1%sfp28-1"].join("\n");
    expect(routerOsSends("", linkLocal)).toEqual([`/ipv6 route remove ${mainRoute("::/0", 'gateway="fe80::1%sfp28-1"')}`]);
});

test("The destination of a route in a different format is the same route", () => {
    const written = withRoutes([
        { prefix: "2001:DB8:0::/32", blackhole: true },
        { prefix: "2001:db8:1:0:0:0:0:1/128", next_hop: "2001:db8:1::2" },
    ]);
    expect(written).toContain("add blackhole dst-address=2001:DB8:0::/32\n");
    expect(written).toContain("add dst-address=2001:db8:1:0:0:0:0:1/128 gateway=2001:db8:1::2\n");

    const printed = written.replace("2001:DB8:0::/32", "2001:db8::/32").replace("2001:db8:1:0:0:0:0:1/128", "2001:db8:1::1/128");
    expect(routerOsSends(written, printed)).toEqual([]);

    expect(routerOsSends(withRoutes([]), written)).toEqual([
        `/ipv6 route remove ${mainRoute("2001:db8::/32", "!gateway")}`,
        `/ipv6 route remove ${mainRoute("2001:db8:1::1/128", "gateway=2001:db8:1::2")}`,
    ]);
});

test("A next hop with its interface is one gateway on RouterOS", () => {
    const routes: StaticRoute[] = [
        { prefix: "::/0", next_hop: "FE80:0::1", interface: "sfp-1" },
        { prefix: "192.0.2.0/24", next_hop: "198.51.100.1", interface: "sfp-2", distance: 2 },
    ];
    const written = withRoutes(routes);
    expect(written).toContain('\nadd dst-address=::/0 gateway="FE80:0::1%sfp28-1"\n');
    expect(written).toContain('\nadd distance=2 dst-address=192.0.2.0/24 gateway="198.51.100.1%sfp28-2"\n');

    const printed = written.replace('"FE80:0::1%sfp28-1"', "fe80::1%sfp28-1").replace('"198.51.100.1%sfp28-2"', "198.51.100.1%sfp28-2");
    expect(routerOsSends(written, printed)).toEqual([]);
    expect(routerOsSends(withRoutes([]), printed)).toEqual([
        `/ipv6 route remove ${mainRoute("::/0", 'gateway="fe80::1%sfp28-1"')}`,
        `/ip route remove ${mainRoute("192.0.2.0/24", 'gateway="198.51.100.1%sfp28-2"')}`,
    ]);

    const moved = withRoutes([{ prefix: "::/0", next_hop: "fe80::1", interface: "sfp-2" }]);
    expect(routerOsSends(moved, withRoutes([routes[0]!]))).toEqual([
        '/ipv6 route add dst-address=::/0 gateway="fe80::1%sfp28-2"',
        `/ipv6 route remove ${mainRoute("::/0", 'gateway="fe80::1%sfp28-1"')}`,
    ]);

    const device: Device = { ...router, routing: { ...router.routing, static_routes: routes } };
    const findings = Checks.run([device], undefined, {}).filter((finding) => finding.message.includes("next_hop with interface"));
    expect(findings).toEqual([]);
});

test("A route in a VRF has the VRF at the end of its gateway, and replaces a route on the device without the VRF", () => {
    const written = withRoutes([
        { prefix: "0.0.0.0/0", next_hop: "198.51.100.130", vrf: "guests" },
        { prefix: "192.0.2.0/24", interface: "sfp-1", vrf: "guests" },
        { prefix: "192.0.2.0/24", next_hop: "198.51.100.131", interface: "guests", vrf: "guests" },
        { prefix: "::/0", next_hop: "2001:DB8:0::1", vrf: "guests" },
        { prefix: "2001:db8:1::/48", next_hop: "fe80::1", interface: "guests", vrf: "guests" },
        { prefix: "203.0.113.0/24", blackhole: true, vrf: "guests" },
    ]);
    for (const route of [
        "dst-address=0.0.0.0/0 gateway=198.51.100.130@guests",
        "dst-address=192.0.2.0/24 gateway=sfp28-1@guests",
        'dst-address=192.0.2.0/24 gateway="198.51.100.131%guests@guests"',
        "dst-address=::/0 gateway=2001:DB8:0::1@guests",
        'dst-address=2001:db8:1::/48 gateway="fe80::1%guests@guests"',
        "blackhole dst-address=203.0.113.0/24",
    ])
        expect(written).toContain(`\nadd ${route} routing-table=guests\n`);

    const printed = written
        .replace("2001:DB8:0::1@guests", "2001:db8::1@guests")
        .replace('"198.51.100.131%guests@guests"', "198.51.100.131%guests@guests")
        .replace('"fe80::1%guests@guests"', "fe80::1%guests@guests");
    expect(routerOsSends(written, printed)).toEqual([]);

    const before = printed
        .replace("gateway=198.51.100.130@guests", "gateway=198.51.100.130")
        .replace("gateway=2001:db8::1@guests", "gateway=2001:db8::1");
    expect(routerOsSends(written, before)).toEqual([
        "/ip route add dst-address=0.0.0.0/0 gateway=198.51.100.130@guests routing-table=guests",
        "/ipv6 route add dst-address=::/0 gateway=2001:DB8:0::1@guests routing-table=guests",
        '/ipv6 route remove [ find dst-address="::/0" and routing-table=guests and gateway=2001:db8::1 and !dynamic ]',
        '/ip route remove [ find dst-address="0.0.0.0/0" and routing-table=guests and gateway=198.51.100.130 and !dynamic ]',
    ]);
    expect(routerOsSends(withRoutes([]), printed)).toContain(
        '/ip route remove [ find dst-address="192.0.2.0/24" and routing-table=guests and gateway="sfp28-1@guests" and !dynamic ]'
    );
});

test("RouterOS rejects two routes to one prefix through one gateway in one table", () => {
    const routes: StaticRoute[] = [
        { prefix: "0.0.0.0/0", next_hop: "192.0.2.1", description: "Through link 1" },
        { prefix: "0.0.0.0/0", next_hop: "192.0.2.1/30", distance: 2, description: "Through link 2" },
        { prefix: "0.0.0.0/0", next_hop: "192.0.2.1", vrf: "guests" },
        { prefix: "198.51.100.0/24", blackhole: true },
        { prefix: "198.51.100.0/24", blackhole: true, distance: 254 },
        { prefix: "2001:db8::/32", next_hop: "2001:db8:1::1" },
        { prefix: "2001:DB8::/32", next_hop: "2001:db8:1:0::1" },
        { prefix: "::/0", next_hop: "fe80::1", interface: "sfp-1" },
        { prefix: "::/0", next_hop: "fe80::1", interface: "sfp-2" },
        { prefix: "::/0", next_hop: "FE80::1", interface: "sfp-1", distance: 2 },
    ];
    const found = Platforms.get("routeros").unsupported({ ...router, routing: { ...router.routing, static_routes: routes } });

    expect(found.filter((message) => message.startsWith("routing.static_routes"))).toEqual([
        "routing.static_routes[1] 0.0.0.0/0: It has the same table and gateway as routing.static_routes[0]. RouterOS identifies each route to one prefix only by its gateway. Remove one route, or give it a different next_hop.",
        "routing.static_routes[4] 198.51.100.0/24: It has the same table and gateway as routing.static_routes[3]. RouterOS identifies each route to one prefix only by its gateway. Remove one route, or give it a different next_hop.",
        "routing.static_routes[6] 2001:DB8::/32: It has the same table and gateway as routing.static_routes[5]. RouterOS identifies each route to one prefix only by its gateway. Remove one route, or give it a different next_hop.",
        "routing.static_routes[9] ::/0: It has the same table and gateway as routing.static_routes[7]. RouterOS identifies each route to one prefix only by its gateway. Remove one route, or give it a different next_hop.",
    ]);
});
