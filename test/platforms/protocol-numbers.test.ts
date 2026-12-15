// A protocol by number (#470), against what each device printed. The devices: a CHR on RouterOS 7.24.6, a CE6855 on V200R005C00SPC800, a RAX721 on ROS 6.5.2, and a QFX5100 on 21.4R3-S8.5 in a candidate. Last, a FG-3700D on 6.2.2 in a test VDOM.

import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { AclRule, Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

/** The device with one ACL, `ctest`, on its first switched port. */
function withAcl(device: Device, rules: AclRule[]): Device {
    const ports = device.interfaces?.ethernet ?? {};
    const [port, settings] = Object.entries(ports).find(([, each]) => !each?.in_lag && (each?.access_vlan || each?.trunk_vlans))!;
    return {
        ...device,
        switching: { ...device.switching, acls: { ctest: rules } },
        interfaces: { ...device.interfaces, ethernet: { ...ports, [port]: { ...settings, ingress_acl: "ctest" } } },
    };
}

const messages = (device: Device) => Checks.run([device], undefined).map((finding) => finding.message);

test("validate refuses a number with a name, one out of range, and a number with a port", () => {
    const router = Fixtures.device("platforms--example-router");
    const device: Device = {
        ...router,
        firewall: {
            ...router.firewall,
            filter: {
                input: {
                    rules: [
                        { if: { protocol: 6 }, then: "accept" },
                        { if: { protocol: 58 }, then: "accept" },
                        { if: { protocol: 256 }, then: "drop" },
                        { if: { protocol: 4.5 }, then: "drop" },
                        { if: { protocol: 132, dst_port: 9 }, then: "drop" },
                        { if: { protocol: 41 }, then: "accept" },
                    ],
                },
            },
        },
    };

    const found = messages(device).filter((message) => message.includes(".if.protocol"));
    expect(found).toEqual([
        'firewall.filter.input.rules[0].if.protocol 6 is tcp: write protocol: "tcp"',
        'firewall.filter.input.rules[1].if.protocol 58 is ICMPv6: write protocol: "icmp" in an IPv6 rule, where it is ICMPv6',
        "firewall.filter.input.rules[2].if.protocol 256 is not a whole number from 0 to 255",
        "firewall.filter.input.rules[3].if.protocol 4.5 is not a whole number from 0 to 255",
        'firewall.filter.input.rules[4].if.protocol 132 with a port: only "tcp" and "udp" take ports',
    ]);
});

test("RouterOS writes a number by its own name where it has one, as a CHR printed it, and refuses 0, which matches any protocol", () => {
    const platform = Platforms.get("routeros");
    const edge = Fixtures.device("edge-router--edge-01");
    const device: Device = {
        ...withAcl(edge, [{ description: "SCTP", if: { protocol: 132, dst: "198.51.100.0/24" }, then: "accept" }]),
        firewall: {
            ...edge.firewall,
            filter: {
                input: {
                    rules: [
                        { description: "IP in IP", if: { protocol: 4 }, then: "accept" },
                        { description: "6in4", if: { protocol: 41, src: "192.0.2.1/32" }, then: "accept" },
                        { description: "Experimental", if: { protocol: 253, family: "ipv6" }, then: "drop" },
                    ],
                },
            },
        },
    };

    const rendered = platform.render(device);
    expect(rendered).toContain('add action=accept chain=input comment="IP in IP" protocol=ipencap');
    expect(rendered).toContain("add action=accept chain=input comment=6in4 protocol=ipv6-encap src-address=192.0.2.1/32");
    expect(rendered).toContain("add action=drop chain=input comment=Experimental protocol=253");
    expect(rendered).toContain("protocol=sctp switch=switch1");
    expect(platform.plan(rendered, rendered, options).steps).toEqual([]);

    expect(platform.experimental!(device)).toContain(
        "switching.acls.ctest[0].if.protocol 132, a number in a switch rule, which no switch chip has printed back yet"
    );
    const zero: Device = { ...device, firewall: { filter: { input: { rules: [{ if: { protocol: 0 }, then: "drop" }] } } } };
    expect(platform.unsupported(zero)).toContain(
        "firewall.filter.input.rules[0].if.protocol 0, which RouterOS matches as any protocol (TRAPS.md)"
    );
});

test("VRP writes a number by the name each family's ACL printed, and refuses 0, which it prints as any protocol", () => {
    const platform = Platforms.get("vrp");
    const device = withAcl(Fixtures.device("platforms--example-switch"), [
        { if: { protocol: 4, dst: "198.51.100.0/24" }, then: "accept" },
        { if: { protocol: 41, dst: "198.51.100.0/24" }, then: "accept" },
        { if: { protocol: 132, dst: "2001:db8::/32" }, then: "accept" },
        { if: { protocol: "esp", dst: "2001:db8::/32" }, then: "accept" },
    ]);

    const rendered = platform.render(device);
    expect(rendered).toContain(" rule 5 permit ipinip destination 198.51.100.0 0.0.0.255");
    expect(rendered).toContain(" rule 10 permit 41 destination 198.51.100.0 0.0.0.255");
    expect(rendered).toContain(" rule 5 permit 132 destination 2001:DB8::/32");
    expect(rendered).toContain(" rule 10 permit ipv6-esp destination 2001:DB8::/32");
    expect(platform.plan(rendered, rendered, options).steps).toEqual([]);

    const zero = withAcl(device, [{ if: { protocol: 0 }, then: "drop" }]);
    expect(platform.unsupported(zero)).toContain("switching.acls.ctest[0].if.protocol 0, which the switch takes as any protocol");
});

test("Raisecom ROS writes a number by the name each family's list printed, and refuses 0, which the switch refuses", () => {
    const platform = Platforms.get("raisecom-ros");
    const device = withAcl(Fixtures.device("platforms--example-core-switch"), [
        { if: { protocol: 2, family: "ipv4" }, then: "accept" },
        { if: { protocol: 41, family: "ipv4" }, then: "accept" },
        { if: { protocol: 2, family: "ipv6" }, then: "accept" },
        { if: { protocol: 253, family: "ipv6" }, then: "drop" },
    ]);

    const rendered = platform.render(device);
    expect(rendered).toContain("  rule 10 permit igmp any any\n  rule 20 permit 41 any any\n");
    expect(rendered).toContain("  rule 10 permit 2 any any\n  rule 20 deny 253 any any\n");
    expect(platform.plan(rendered, rendered, options).steps).toEqual([]);

    const zero = withAcl(device, [{ if: { protocol: 0 }, then: "drop" }]);
    expect(platform.unsupported(zero)).toContain("switching.acls.ctest[0].if.protocol 0, which the switch refuses");
});

test("Junos writes a number as it is, which the switch showed as written, and marks it untested", () => {
    const platform = Platforms.get("junos");
    const device = withAcl(Fixtures.device("platforms--example-aggregation-switch"), [
        { if: { protocol: 41, family: "ipv4" }, then: "accept" },
        { if: { protocol: 0, family: "ipv6" }, then: "drop" },
    ]);

    const rendered = platform.render(device);
    expect(rendered).toContain("from ip-version ipv4 ip-protocol 41");
    expect(rendered).toContain("from ip-version ipv6 next-header 0");
    expect(platform.experimental!(device)).toEqual(
        expect.arrayContaining(["switching.acls.ctest[0].if.protocol 41, a number", "switching.acls.ctest[1].if.protocol 0, a number"])
    );
});

test("FortiOS writes a number as a custom service of both families, as a FG-3700D printed it, and refuses 0 and 255", () => {
    const platform = Platforms.get("fortios");
    const firewall = Fixtures.device("platforms--example-firewall");
    const device: Device = {
        ...firewall,
        firewall: {
            ...firewall.firewall,
            filter: {
                input: { rules: [{ description: "PIM", if: { protocol: 103 }, then: "accept" }] },
                forward: { rules: [{ description: "6in4", if: { protocol: 41 }, then: "accept" }] },
            },
        },
    };

    const rendered = platform.render(device);
    expect(rendered).toContain('    edit "protocol/41"\n        set protocol IP\n        set protocol-number 41\n    next');
    expect(rendered).toContain('set service "protocol/103"');
    for (const table of ["firewall policy", "firewall policy6"]) {
        const start = rendered.indexOf(`config ${table}\n`);
        expect(rendered.slice(start, rendered.indexOf("\nend\n", start))).toContain('set service "protocol/41"');
    }
    expect(platform.plan(rendered, rendered, options).steps).toEqual([]);

    const edges: Device = {
        ...device,
        firewall: {
            filter: {
                forward: {
                    rules: [
                        { if: { protocol: 0 }, then: "drop" },
                        { if: { protocol: 255 }, then: "drop" },
                    ],
                },
            },
        },
    };
    expect(platform.unsupported(edges)).toEqual(
        expect.arrayContaining([
            "firewall.filter.forward.rules[0].if.protocol 0, which a FortiOS service takes as any protocol",
            "firewall.filter.forward.rules[1].if.protocol 255: a FortiOS service takes 0 to 254",
        ])
    );
});
