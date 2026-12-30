import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("junos");

const ORDER_ONLY: Record<string, string> = {};

const PATHS: [RegExp, string][] = [
    [/^users without root/, "system.users without root"],
    [/^users\./, "system.users."],
    [/^management\.native\./, "management.native_protocol."],
    [/^management\.snmp\./, "monitoring.snmp."],
    [/^system\.transceiver_monitoring/, "monitoring.transceivers"],
    [/^system\.dns\.serve/, "services.dns_server"],
    [/^system\.ip\./, "system.ip_stack."],
    [/^system\.ntp\.servers by name while not serving/, "system.ntp.servers by name without services.ntp_server"],
    [/^ports\.([^.]+)\.lag\b/, "interfaces.ethernet.$1.in_lag"],
    [/^ports\.([^.]+)\.acl\b/, "interfaces.ethernet.$1.ingress_acl"],
    [/^ports\.([^.]+)\.ethertypes with an acl/, "interfaces.ethernet.$1.ethertypes with an ingress_acl"],
    [/^ports\./, "interfaces.ethernet."],
    [/^acls\./, "switching.acls."],
    [/^interfaces, two LAGs/, "interfaces.lag, two LAGs"],
    [/^stp\./, "switching.stp."],
    [/^routing\.static /, "routing.static_routes "],
    [/^routing\.bgp\.neighbors\.([^.]+)\.families/, "routing.bgp.neighbors.$1.address_families"],
    [/^policies\.([^.]+)\.match\./, "routing.policies.$1.if."],
    [/^policies\./, "routing.policies."],
    [/^hardware_offload$/, "system.hardware_offload"],
    [/^certificates$/, "system.certificates"],
    [/^dhcp\./, "services.dhcp_server."],
    [/^dhcp_relay\./, "services.dhcp_relay."],
    [/^flow_export\./, "monitoring.flow_export."],
];

function withBuiltInClasses(text: string): string {
    return text
        .split("\n")
        .filter((line) => !line.startsWith("set system login class circuit-"))
        .join("\n")
        .replace(/ class circuit-(read-only|operator)$/gm, " class $1");
}

function v1Path(found: string, device: ReturnType<typeof Fixtures.device>): string {
    const iface = /^interfaces\.([^.,\s]+)(.*)$/s.exec(found);
    if (iface && iface[1] !== "ethernet") {
        const kind = Object.entries(device.interfaces ?? {}).find(([group, names]) => group !== "ethernet" && names?.[iface[1]!])?.[0];
        if (kind) return `interfaces.${kind}.${iface[1]}${iface[2]}`;
    }

    for (const [old, now] of PATHS) if (old.test(found)) return found.replace(old, now);
    return found;
}

const fixtures = Fixtures.ofPlatform("junos");

test("there are fixtures for Junos", () => {
    expect(fixtures.length).toBeGreaterThan(0);
});

for (const name of fixtures) {
    test(`${name} gives the same config as Circuit 0.x`, () => {
        const device = Fixtures.device(name);
        const rendered = withBuiltInClasses(platform.render(device));
        const before = Fixtures.render(name);

        if (!ORDER_ONLY[name]) {
            expect(rendered).toBe(before);
            return;
        }

        expect(rendered.split("\n").sort()).toEqual(before.split("\n").sort());
        expect(platform.plan(rendered, before, { secrets: false, rollback: 10 })).toEqual({ steps: [], problems: [] });
    });

    test(`Circuit rejects the same keys of ${name} as Circuit 0.x`, () => {
        const device = Fixtures.device(name);
        const before = Fixtures.unsupported(name).map((found) => v1Path(found, device));

        expect(platform.unsupported(device)).toEqual(before);
    });
}

test("each path of Circuit 0.x becomes its path in version 1", () => {
    const device = Fixtures.device(fixtures[0]!);

    expect(
        [
            "users.root.role, root is always admin",
            "ports.10g-1.lag, a management port only routes",
            "ports.10g-1.ethertypes with an acl, the port takes one filter",
            "interfaces.management.mac, which only RouterOS sets for now",
            "interfaces.uplink.mac_limit, on a port or LAG that switches no VLAN",
            "policies.transit-in[1].match.prefix with prefix_length",
            "routing.bgp.neighbors.customer-1.families ipv4 over an IPv6 session",
            "management.snmp.port",
            "dhcp.management.network, IPv6",
        ].map((found) => v1Path(found, device))
    ).toEqual([
        "system.users.root.role, root is always admin",
        "interfaces.ethernet.10g-1.in_lag, a management port only routes",
        "interfaces.ethernet.10g-1.ethertypes with an ingress_acl, the port takes one filter",
        "interfaces.vlan_interface.management.mac, which only RouterOS sets for now",
        "interfaces.lag.uplink.mac_limit, on a port or LAG that switches no VLAN",
        "routing.policies.transit-in[1].if.prefix with prefix_length",
        "routing.bgp.neighbors.customer-1.address_families ipv4 over an IPv6 session",
        "monitoring.snmp.port",
        "services.dhcp_server.management.network, IPv6",
    ]);
});
