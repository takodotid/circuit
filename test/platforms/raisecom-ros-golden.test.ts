import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Derive } from "../../src/core/derive";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("raisecom-ros");

const V1_PATHS: Record<string, string> = {
    "system.dns, logging.local, release_channel, banner and ntp.serve":
        "system.dns, system.logging.local, system.release_channel, system.banner, and services.dns_server: Circuit does not build them on Raisecom ROS at this time. Remove them.",
    "routing.ospf for IPv6": "routing.ospf.address_families ipv6: OSPF runs only for IPv4 on this platform. Remove ipv6.",
};

const V1_PREFIXES: [RegExp, string][] = [
    [/^ports\.(\S+)\.acl\b/, "interfaces.ethernet.$1.ingress_acl"],
    [/^ports\./, "interfaces.ethernet."],
    [/^users\./, "system.users."],
    [/^vlans\./, "switching.vlans."],
    [/^lldp\./, "switching.lldp."],
    [/^stp\./, "switching.stp."],
    [/^management\.snmp/, "monitoring.snmp"],
    [/^management\.native$/, "management.native_protocol"],
    [
        /^routing\.static (\S+), only an IPv4 next hop/,
        "routing.static_routes $1: A static route on this platform has only an IPv4 next_hop or blackhole. Write one of them, or remove this route.",
    ],
    [/^routing\.static (\S+) table,/, "routing.static_routes $1 routing_table,"],
    [/^routing\.rules, routing rules are/, "routing.policy_routing, policy routing is"],
    [/^vdoms,/, "system.vdoms,"],
    [/^routing\.static /, "routing.static_routes "],
    [/^routing\.ospf\.areas\.(\S+?)\.(\S+),/, "routing.ospf.areas.$1.interfaces.$2,"],
    [/^system\.ip$/, "system.ip_stack"],
    [/^dhcp$/, "services.dhcp_server"],
    [/^dhcp_relay$/, "services.dhcp_relay"],
    [/^acls$/, "switching.acls"],
    [/^policies$/, "routing.policies"],
    [/^prefix_sets$/, "routing.prefix_sets"],
    [/^vrfs$/, "routing.vrfs"],
    [/^hardware_offload$/, "system.hardware_offload"],
    [/^certificates$/, "system.certificates"],
    [/^flow_export$/, "monitoring.flow_export"],
];

function v1Path(finding: string, device: Device): string {
    if (V1_PATHS[finding]) return V1_PATHS[finding];

    const iface = /^interfaces\.([^.,\s]+)(.*)$/.exec(finding);
    if (iface) {
        const kind = Derive.interfaces(device).find((entry) => entry.name === iface[1])?.kind;
        const rest = iface[2]!.replace(/^, a bridge,/, ",").replace(/^, a \w+$/, "");
        return `interfaces.${kind}.${iface[1]}${rest}`;
    }

    return V1_PREFIXES.reduce((text, [old, now]) => text.replace(old, now), finding);
}

const ORDER_ONLY: Record<string, string> = {};

const fixtures = Fixtures.ofPlatform("raisecom-ros");

test("the test uses each Raisecom ROS fixture", () => {
    expect(fixtures.length).toBeGreaterThan(0);
});

for (const name of fixtures) {
    test(`the configuration of ${name} agrees with Circuit 0.x`, () => {
        const device = Fixtures.device(name);
        const rendered = platform.render(device);
        const old = Fixtures.render(name);

        if (ORDER_ONLY[name]) {
            const plan = platform.plan(rendered, old, { secrets: false, rollback: 10 });
            expect(plan.steps).toEqual([]);
            expect(plan.problems).toEqual([]);
        } else expect(rendered).toBe(old);
    });

    test(`Circuit rejects the same fields of ${name} as Circuit 0.x, with v1 paths`, () => {
        const device = Fixtures.device(name);
        expect(platform.unsupported(device)).toEqual(Fixtures.unsupported(name).map((finding) => v1Path(finding, device)));
    });
}

test("Circuit rejects a v1 field that Circuit 0.x did not have, and uses v1 paths", () => {
    const device = Fixtures.device("platforms--example-core-switch");
    const unsupported = (change: Partial<Device>) => platform.unsupported({ ...device, ...change } as Device);

    expect(unsupported({ role: "core", switching: { ...device.switching, vlans: { native: { id: 999, untrusted: true } } } })).toEqual([]);

    expect(unsupported({ services: { dns_server: true } })).toEqual([
        "system.dns, system.logging.local, system.release_channel, system.banner, and services.dns_server: Circuit does not build them on Raisecom ROS at this time. Remove them.",
    ]);

    expect(unsupported({ firewall: { address_sets: { admins: ["192.0.2.0/24"] } } })).toEqual([]);
    expect(unsupported({ firewall: { filter: { input: { default_action: "drop" } } } })).toEqual(["firewall"]);

    const ports = { ...device.interfaces?.ethernet, "10g-1": { ingress_acl: "guests" } };
    expect(unsupported({ interfaces: { ...device.interfaces, ethernet: ports } })).toEqual([
        "interfaces.ethernet.10g-1.ingress_acl on a port that does not switch: Circuit tested an ACL only on switched ports. Remove ingress_acl.",
    ]);
});

test("Circuit rejects the fields that a Raisecom switch does not accept", () => {
    const core = Fixtures.device("platforms--example-core-switch");
    const [port] = Object.keys(core.interfaces?.ethernet ?? {});
    const device = {
        ...core,
        interfaces: {
            ...core.interfaces,
            ethernet: { ...core.interfaces?.ethernet, [port!]: { ...core.interfaces?.ethernet?.[port!], ipv6_ra: true } },
        },
        routing: { ...core.routing, ospf: undefined, router_id: "192.0.2.1" },
    } as Device;

    const found = platform.unsupported(device);
    expect(found).toContain(
        `interfaces.ethernet.${port}.ipv6_ra: ROS 6.5.2 has no setting that enables or disables router advertisements. Remove ipv6_ra.`
    );
    expect(found).toContain(
        "routing.router_id without routing.ospf or routing.bgp: Only OSPF and BGP use the router ID on this platform. Remove router_id."
    );
});
