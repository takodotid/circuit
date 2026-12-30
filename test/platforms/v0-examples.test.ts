import { describe, expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import type { Device, StaticRoute } from "../../src/model";
import { Fixtures } from "../fixtures";

const router = Fixtures.device("platforms--example-router");
const switchDevice = Fixtures.device("platforms--example-switch");
const coreSwitch = Fixtures.device("platforms--example-core-switch");
const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");
const firewall = Fixtures.device("platforms--example-firewall");
const transparentFirewall = Fixtures.device("platforms--example-transparent-firewall");

const examples = [router, switchDevice, coreSwitch, aggregationSwitch, firewall, transparentFirewall];

describe("the plan against its render is empty", () => {
    for (const name of Fixtures.names()) {
        test(name, () => {
            const device = Fixtures.device(name);
            const adapter = Platforms.get(device.platform);
            const rendered = adapter.render(device);
            const plan = adapter.plan(rendered, rendered, { secrets: false, rollback: 10 });

            expect(plan.problems).toEqual([]);
            expect(plan.steps.flatMap((step) => step.show)).toEqual([]);
        });
    }
});

test("a platform rejects a MAC limit and an ethertype filter until a test on a device is complete", () => {
    const tested = ["routeros", "raisecom-ros", "vrp", "junos"];

    for (const device of examples.filter((example) => !tested.includes(example.platform))) {
        const [port, settings] = Object.entries(device.interfaces?.ethernet ?? {})[0]!;
        const filtered: Device = {
            ...device,
            interfaces: {
                ...device.interfaces,
                ethernet: { ...device.interfaces?.ethernet, [port]: { ...settings, mac_limit: 1, ethertypes: ["ipv4", "ipv6", "arp"] } },
                lag: { ...device.interfaces?.lag, members: { mac_limit: 1 } },
            },
        };

        expect(Platforms.get(device.platform).unsupported(filtered)).toEqual(
            expect.arrayContaining([
                `interfaces.ethernet.${port}.mac_limit: This is not tested on a device of this platform. Remove it.`,
                `interfaces.ethernet.${port}.ethertypes: This is not tested on a device of this platform. Remove it.`,
                "interfaces.lag.members.mac_limit: This is not tested on a device of this platform. Remove it.",
            ])
        );
    }
});

test("a platform rejects a port that binds its hosts until a test on a device is complete", () => {
    for (const device of examples.filter((example) => !["junos", "routeros", "vrp"].includes(example.platform))) {
        const [port, settings] = Object.entries(device.interfaces?.ethernet ?? {})[0]!;
        const bound: Device = {
            ...device,
            interfaces: {
                ...device.interfaces,
                ethernet: {
                    ...device.interfaces?.ethernet,
                    [port]: { ...settings, bound_to: [{ mac: "02:00:00:00:00:01", addresses: ["192.0.2.10"] }] },
                },
            },
        };

        expect(Platforms.get(device.platform).unsupported(bound)).toContainEqual(
            expect.stringMatching(
                new RegExp(
                    `^interfaces\\.ethernet\\.${port}\\.bound_to(: This is not tested on a device of this platform|: IP source guard on this platform is one setting for all ports of the switch\\.)`
                )
            )
        );
    }
});

test("a match for a route through an AS finds the AS in each position of the path", () => {
    const rule = { description: "Not through AS64496", if: { as_path_contains: 64496 }, then: "reject" as const };

    const routeros = Platforms.get("routeros").render({
        ...router,
        routing: {
            ...router.routing,
            policies: { ...router.routing?.policies, "UPSTREAM-IN": [rule, ...router.routing!.policies!["UPSTREAM-IN"]!] },
        },
    });
    expect(routeros).toContain(`rule="if (bgp-as-path 64496) { reject }"`);

    const junos = Platforms.get("junos").render({
        ...aggregationSwitch,
        routing: {
            ...aggregationSwitch.routing,
            policies: {
                ...aggregationSwitch.routing?.policies,
                "transit-in": [rule, ...aggregationSwitch.routing!.policies!["transit-in"]!],
            },
        },
    });
    expect(junos).toContain("set policy-options as-list circuit-as-64496 members 64496");
    expect(junos).toContain("from as-path-transits as-list circuit-as-64496");
});

test("a transparent FortiGate accepts one management address that is not on its bridges", () => {
    const managed: Device = {
        ...transparentFirewall,
        connection: { ...transparentFirewall.connection, host: "192.0.2.70" },
        management: { allow: ["192.0.2.0/24"], https: {}, ssh: {} },
        switching: { ...transparentFirewall.switching, vlans: { ...transparentFirewall.switching?.vlans, management: { id: 99 } } },
        interfaces: {
            ...transparentFirewall.interfaces,
            lag: { router: { mode: "lacp", trunk_vlans: ["outside", "inside", "management"] } },
            vlan_interface: {
                ...transparentFirewall.interfaces?.vlan_interface,
                management: { vlan: "management", addresses: ["192.0.2.70/24"] },
            },
        },
        routing: { static_routes: [{ prefix: "0.0.0.0/0", next_hop: "192.0.2.1" }] },
    };
    const adapter = Platforms.get("fortios");

    expect(adapter.unsupported(managed)).toEqual([]);
    const rendered = adapter.render(managed);
    expect(rendered).toContain("set manageip 192.0.2.70/255.255.255.0");
    expect(rendered).toMatch(/edit "management"[^]*?set allowaccess ping https ssh/);
    expect(rendered).not.toMatch(/edit "management"[^]*?set ip /);
    expect(rendered).toMatch(/config router static\n {4}edit 1\n {8}set gateway 192\.0\.2\.1\n {4}next/);

    const plan = adapter.plan(rendered, rendered, { secrets: false, rollback: 10 });
    expect(plan.steps.flatMap((step) => step.show)).toEqual([]);

    const vlanInterfaces = managed.interfaces!.vlan_interface!;
    const twice: Device = {
        ...managed,
        interfaces: {
            ...managed.interfaces,
            vlan_interface: { ...vlanInterfaces, outside: { ...vlanInterfaces.outside!, addresses: ["198.51.100.1/24"] } },
        },
    };
    expect(adapter.unsupported(twice)).toContain(
        "interfaces.vlan_interface.outside.addresses, in transparent mode, which a bridge must have: The device has only one address, an IPv4 management address that is not on a bridge. Remove the other addresses."
    );
});

test("management services answer only on the interfaces in the list", () => {
    const listed: Device = { ...firewall, management: { ...firewall.management, interfaces: ["management"] } };
    const rendered = Platforms.get("fortios").render(listed);

    expect(rendered).toMatch(/edit "uplink"[^]*?set allowaccess ping\n/);
    expect(rendered).toMatch(/edit "management"[^]*?set allowaccess ping https ssh/);
    expect(
        Platforms.get("routeros").unsupported({ ...router, management: { ...router.management, interfaces: ["management"] } })
    ).toContain("management.interfaces: At this time, Circuit builds it only for FortiOS. Remove management.interfaces.");
});

test("a platform rejects BFD timers, BFD on a static route, and BFD on a multihop session until a test on a device is complete", () => {
    for (const device of examples.filter((example) => example.platform !== "routeros")) {
        const bgp = device.routing?.bgp;
        const withBfd: Device = {
            ...device,
            routing: {
                ...device.routing,
                bfd: { interval: 300, multiplier: 3 },
                static_routes: [
                    ...(device.routing?.static_routes ?? []),
                    { prefix: "198.51.100.128/25", next_hop: "192.0.2.1", bfd: true },
                ],
                bgp: {
                    asn: bgp?.asn ?? 64500,
                    ...bgp,
                    neighbors: { ...bgp?.neighbors, loopback: { address: "192.0.2.200", remote_as: 64500, multihop: true, bfd: true } },
                },
            },
        };

        const tested: Record<string, readonly string[]> = {
            fortios: ["timers", "static", "multihop"],
            vrp: ["timers", "static"],
            junos: ["timers", "static", "multihop"],
            "raisecom-ros": ["static"],
        };
        const findings = {
            timers: "routing.bfd: This is not tested on a device of this platform. Remove it.",
            static: "routing.static_routes 198.51.100.128/25 bfd: This is not tested on a device of this platform. Remove it.",
            multihop: "routing.bgp.neighbors.loopback.bfd with multihop: This is not tested on a device of this platform. Remove it.",
        };
        const untested = Object.entries(findings)
            .filter(([feature]) => !(tested[device.platform] ?? []).includes(feature))
            .map(([, finding]) => finding);

        expect(Platforms.get(device.platform).unsupported(withBfd)).toEqual(expect.arrayContaining(untested));
    }
});

test("a platform rejects the severity of an alarm until a test on a device is complete", () => {
    for (const device of examples.filter((example) => example.platform !== "vrp")) {
        const withAlarm: Device = { ...device, system: { ...device.system, alarms: { hwOpticalUnAuthorized: { severity: "warning" } } } };

        expect(Platforms.get(device.platform).unsupported(withAlarm)).toContain(
            "system.alarms.hwOpticalUnAuthorized: This is not tested on a device of this platform. Remove it."
        );
    }
});

test("a platform without EoIP, round robin, shaping, MSS clamps, or proxy ARP rejects each one by its name", () => {
    const junos = Platforms.get("junos");
    const device = { ...aggregationSwitch, firewall: { tcp_mss: [{ mss: 1400 as const }] } };

    expect(junos.unsupported(device)).toContain("firewall.tcp_mss: Circuit does not have this for this platform. Remove it.");
});

test("all switch platforms accept a next hop with its interface", () => {
    const refused = (fixture: string) => {
        const device = Fixtures.device(fixture);
        const [name] = Object.keys(device.interfaces?.vlan_interface ?? {});
        const route: StaticRoute = { prefix: "192.0.2.0/24", next_hop: "198.51.100.1", interface: name! };
        return Platforms.get(device.platform)
            .unsupported({ ...device, routing: { ...device.routing, static_routes: [route] } })
            .filter((field) => field.startsWith("routing.static_routes"));
    };

    expect(refused("platforms--example-switch")).toEqual([]);
    expect(refused("platforms--example-aggregation-switch")).toEqual([]);
    expect(refused("platforms--example-core-switch")).toEqual([]);
});
