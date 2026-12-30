import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, PolicyRule, Prefix } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

function withImports(fixture: string, imports: { from: string; to: string; policy: string }[]): Device {
    const device = Fixtures.device(fixture);
    const accepting = (prefix: Prefix): PolicyRule[] => [{ if: { prefix }, then: "accept" }, { then: "reject" }];
    return {
        ...device,
        interfaces: {
            ...device.interfaces,
            loopback: {
                ...device.interfaces?.loopback,
                "terramix-loopback": { addresses: ["10.20.0.1/32"], vrf: "terramix" },
                "services-loopback": { addresses: ["10.0.5.1/24"], vrf: "services" },
            },
        },
        routing: {
            ...device.routing,
            vrfs: { terramix: {}, services: {} },
            vrf_imports: imports,
            policies: {
                ...device.routing!.policies,
                "management-network": accepting("10.0.0.0/24"),
                "monitoring-network": accepting("10.0.5.0/24"),
                "terramix-private-network": accepting("10.20.0.1/32"),
            },
        },
    };
}

const BOTH_WAYS = [
    { from: "services", to: "terramix", policy: "monitoring-network" },
    { from: "terramix", to: "services", policy: "terramix-private-network" },
];

const WITH_MAIN = [
    { from: "main", to: "terramix", policy: "management-network" },
    { from: "terramix", to: "main", policy: "terramix-private-network" },
];

test("RouterOS moves routes between tables through the BGP VPN table, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const desired = routeros.render(withImports("edge-router--edge-01", BOTH_WAYS));

    expect(desired).toContain(`/routing bgp vpn
add export.filter-chain=monitoring-network-VRF export.redistribute="connected,static,ospf,bgp" export.route-targets=64500:1 instance=default label-allocation-policy=per-vrf name=services-to-terramix route-distinguisher=64500:1 vrf=services
add export.filter-chain=terramix-private-network-VRF export.redistribute="connected,static,ospf,bgp" export.route-targets=64500:2 instance=default label-allocation-policy=per-vrf name=terramix-to-services route-distinguisher=64500:2 vrf=terramix
add import.route-targets=64500:1 instance=default label-allocation-policy=per-vrf name=terramix route-distinguisher=64500:3 vrf=terramix
add import.route-targets=64500:2 instance=default label-allocation-policy=per-vrf name=services route-distinguisher=64500:4 vrf=services
`);
    expect(desired).toContain(`add chain=monitoring-network-VRF rule="if (afi ipv4) { jump monitoring-network-V4 }"
add chain=monitoring-network-VRF rule="if (afi ipv6) { jump monitoring-network-V6 }"
add chain=monitoring-network-VRF rule=reject
`);

    const printed = desired.replace(/export\.redistribute="([^"]+)" export\.route-targets=/g, ".redistribute=$1 .route-targets=");
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("RouterOS rejects an import from or to `main`, because a CHR moved no routes in the two directions", () => {
    const refused = Platforms.get("routeros").unsupported(withImports("edge-router--edge-01", WITH_MAIN));
    expect(refused).toContain(
        "routing.vrf_imports[0] with main: On RouterOS 7.24, the VPN table of BGP sends routes only between VRFs. In a test, no route left or entered the main routing table. Use only VRFs in from and to."
    );
});

test("RouterOS needs BGP to import routes between tables", () => {
    const device = withImports("platforms--example-router", BOTH_WAYS);
    const { bgp: _bgp, ...routing } = device.routing!;
    expect(Platforms.get("routeros").unsupported({ ...device, routing })).toContain(
        "routing.vrf_imports without routing.bgp: RouterOS sends routes between tables through BGP. Write bgp: {} in routing."
    );
});

test("Junos imports into each table through one policy, and its terms match the source instance of the routes", () => {
    const junos = Platforms.get("junos");
    const device = withImports("platforms--example-aggregation-switch", WITH_MAIN);
    const desired = junos.render(device);

    for (const line of [
        "set routing-options instance-import circuit-vrf-import-main",
        "set routing-instances terramix routing-options instance-import circuit-vrf-import-terramix",
        "set policy-options policy-statement circuit-vrf-import-terramix term main from instance master",
        "set policy-options policy-statement circuit-vrf-import-terramix term main from policy management-network",
        "set policy-options policy-statement circuit-vrf-import-terramix term main then accept",
        "set policy-options policy-statement circuit-vrf-import-terramix term others then reject",
        "set policy-options policy-statement circuit-vrf-import-main term terramix from instance terramix",
        "set policy-options policy-statement circuit-vrf-import-main term terramix from policy terramix-private-network",
    ])
        expect(desired).toContain(line);
    expect(desired).toContain("set policy-options policy-statement terramix-private-network term");
    expect(junos.experimental?.(device)).toEqual(["routing.vrf_imports"]);
});

test("FortiOS, VRP, and Raisecom ROS reject imports between tables, and FortiOS gives the version that has them", () => {
    expect(Platforms.get("fortios").unsupported(withImports("platforms--example-firewall", BOTH_WAYS))).toContain(
        "routing.vrf_imports: FortiOS 6.2 cannot import routes from one VRF into a different VRF. FortiOS 6.4 adds this. Remove vrf_imports."
    );
    for (const [platform, fixture] of [
        ["vrp", "platforms--example-switch"],
        ["raisecom-ros", "platforms--example-core-switch"],
    ] as const)
        expect(Platforms.get(platform).unsupported(withImports(fixture, BOTH_WAYS))).toContain(
            "routing.vrf_imports: Circuit does not have this for this platform. Remove it."
        );
});

test("validate rejects a table that imports from the same table, and two imports between the same tables", () => {
    const device = withImports("edge-router--edge-01", [
        { from: "terramix", to: "terramix", policy: "management-network" },
        { from: "main", to: "terramix", policy: "management-network" },
        { from: "main", to: "terramix", policy: "terramix-private-network" },
    ]);
    const messages = Checks.run([device], undefined).map((finding) => finding.message);

    expect(messages).toContain("routing.vrf_imports[0] imports routes from terramix into the same table. Write a different table in to.");
    expect(messages).toContain(
        "routing.vrf_imports[2] imports routes from main into terramix, and routing.vrf_imports[1] does the same. Write one import, and put the rules of the two policies in its policy."
    );
});
