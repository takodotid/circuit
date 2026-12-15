// An address set whose members are written outside Circuit, such as by a DDoS detector. FortiOS's answers copy tako-fwl-01 (FG-3700D, 6.2.2), in a test VDOM.

import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { FortiOs } from "../../src/platforms/fortios";
import { Fixtures } from "../fixtures";

const fortiOs = new FortiOs();
const options = { secrets: false, rollback: 10 };

const firewall: Device = {
    name: "fw-01",
    site: "lab",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "127.0.0.1", user: "netops" },
    system: { users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } } },
    interfaces: { ethernet: { "10g-1": { description: "Upstream", addresses: ["203.0.113.2/30"] } } },
    firewall: {
        address_sets: { "ddos-targets": "external" },
        filter: { forward: { default_action: "drop", rules: [{ if: { dst_address_set: "ddos-targets" }, then: "drop" }] } },
    },
};

/** A section of the render, from its `config` line to its `end`. */
function section(text: string, name: string): string {
    const start = text.indexOf(`config ${name}\n`);
    return text.slice(start, text.indexOf("\nend\n", start) + 5);
}

test("on FortiOS the set is a group of each family holding the factory's none, which 6.2.2 needs, with the comment that marks it", () => {
    const rendered = fortiOs.render(firewall);

    for (const table of ["firewall addrgrp", "firewall addrgrp6"])
        expect(section(rendered, table)).toBe(
            `config ${table}\n    edit "ddos-targets"\n        set member "none"\n        set comment "Members written outside Circuit"\n    next\nend\n`
        );
    // A rule that uses it applies to both families.
    expect(section(rendered, "firewall policy6")).toContain('set dstaddr "ddos-targets"');
});

test("on FortiOS the plan keeps the members the device holds, and the addresses they are", () => {
    const rendered = fortiOs.render(firewall);
    const held = rendered
        .replace(
            section(rendered, "firewall address"),
            'config firewall address\n    edit "under-attack-1"\n        set subnet 192.0.2.7 255.255.255.255\n    next\nend\n'
        )
        .replace('set member "none"\n        set comment', 'set member "none" "under-attack-1"\n        set comment');

    expect(fortiOs.plan(rendered, held, options).steps).toEqual([]);
});

test("on FortiOS a new group is created holding none", () => {
    const rendered = fortiOs.render(firewall);
    const without = rendered.replace(section(rendered, "firewall addrgrp"), "config firewall addrgrp\nend\n");

    expect(fortiOs.plan(rendered, without, options).steps.flatMap((step) => step.send)).toEqual([
        "config firewall addrgrp",
        'edit "ddos-targets"',
        'set member "none"',
        'set comment "Members written outside Circuit"',
        "next",
        "end",
    ]);
});

test("on RouterOS the list's entries stay as the router holds them", () => {
    const router = { ...Fixtures.device("platforms--example-router"), firewall: firewall.firewall };
    const routerOs = Platforms.get("routeros");
    const rendered = routerOs.render(router);
    // Entries the detector added, printed after the rest.
    const held = `${rendered}/ip firewall address-list\nadd address=192.0.2.7 list=ddos-targets\n/ipv6 firewall address-list\nadd address=2001:db8::7/128 list=ddos-targets\n`;

    expect(rendered).toContain("# generated ddos-targets");
    expect(routerOs.plan(rendered, held, options).steps).toEqual([]);
});

test("validate says the set's members are left alone, and other platforms refuse it", () => {
    expect(Checks.run([firewall], undefined, {}).map((finding) => `${finding.level} ${finding.message}`)).toContain(
        "warning firewall.address_sets.ddos-targets: its members are written outside Circuit, so diff and apply leave them alone"
    );

    for (const platform of ["junos", "vrp", "raisecom-ros"])
        expect(
            Platforms.get(platform).unsupported({
                ...Fixtures.device(Fixtures.ofPlatform(platform)[0]!),
                firewall: { address_sets: { "ddos-targets": "external" } },
            })
        ).toContain('firewall.address_sets.ddos-targets "external", which only RouterOS and FortiOS build for now');
});
