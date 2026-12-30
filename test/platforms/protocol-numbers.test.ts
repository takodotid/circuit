import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { AclRule, Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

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

test("validate rejects a protocol number that has a name, a number out of range, and a number with a port", () => {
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
        'firewall.filter.input.rules[0].if.protocol 6 is tcp. Write protocol: "tcp".',
        'firewall.filter.input.rules[1].if.protocol 58 is ICMPv6. Write protocol: "icmp", which is ICMPv6 in an IPv6 rule.',
        "firewall.filter.input.rules[2].if.protocol 256 is not an integer from 0 to 255.",
        "firewall.filter.input.rules[3].if.protocol 4.5 is not an integer from 0 to 255.",
        'firewall.filter.input.rules[4].if.protocol 132 is set with a port, but only "tcp" and "udp" have ports. Remove the port, or change the protocol.',
    ]);
});

test("RouterOS writes a protocol number with its name on a CHR when it has one, and rejects 0, because 0 matches all protocols", () => {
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

    expect(platform.experimental!(device)).toContain("switching.acls.ctest[0].if.protocol 132, a number in a switch rule");
    const zero: Device = { ...device, firewall: { filter: { input: { rules: [{ if: { protocol: 0 }, then: "drop" }] } } } };
    expect(platform.unsupported(zero)).toContain(
        "firewall.filter.input.rules[0].if.protocol 0: RouterOS matches 0 as all protocols. Remove protocol, or write a different number."
    );
});

test("VRP writes a protocol number with the name in the ACL of each family, and rejects 0, because the switch prints it as all protocols", () => {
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
    expect(platform.unsupported(zero)).toContain(
        "switching.acls.ctest[0].if.protocol 0: The switch reads 0 as all protocols. Remove protocol."
    );
});

test("Raisecom ROS writes a protocol number with the name in the list of each family, and rejects 0, as the switch does", () => {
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
    expect(platform.unsupported(zero)).toContain(
        "switching.acls.ctest[0].if.protocol 0: The switch rejects protocol 0. Write a different protocol."
    );
});

test("Junos writes a protocol number without a name, as the switch shows it, and marks it as not tested on a device", () => {
    const platform = Platforms.get("junos");
    const device = withAcl(Fixtures.device("platforms--example-aggregation-switch"), [
        { if: { protocol: 41, family: "ipv4" }, then: "accept" },
        { if: { protocol: 0, family: "ipv6" }, then: "drop" },
    ]);

    const rendered = platform.render(device);
    expect(rendered).toContain("from ip-version ipv4 ip-protocol 41");
    expect(rendered).toContain("from ip-version ipv6 next-header 0");
    expect(platform.experimental!(device)).toEqual(
        expect.arrayContaining(["switching.acls.ctest[0].if.protocol 41", "switching.acls.ctest[1].if.protocol 0"])
    );
});

test("FortiOS writes a protocol number as a custom service of the two families, as a FG-3700D printed it, and rejects 0 and 255", () => {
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
            "firewall.filter.forward.rules[0].if.protocol 0: A FortiOS service reads 0 as all protocols. Remove protocol.",
            "firewall.filter.forward.rules[1].if.protocol 255: A FortiOS service accepts only 0 to 254. Remove protocol.",
        ])
    );
});
