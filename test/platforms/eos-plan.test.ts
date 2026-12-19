import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

const adapter = Platforms.get("eos");

const lab = {
    name: "lab-7060",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    system: {
        banner: "Lab switch\nAuthorized access only",
        users: { admin: { role: "admin", password: { secret: "LAB_ADMIN_PASSWORD" } } },
    },
    monitoring: { snmp: { community: { secret: "LAB_SNMP_COMMUNITY" } }, syslog: [{ address: "192.0.2.10", level: "info" }] },
    management: { ssh: {} },
    switching: { vlans: { default: { id: 1 }, servers: { id: 10 } }, lldp: true },
    interfaces: {
        ethernet: {
            "100g-1": { description: "uplink", addresses: ["198.51.100.1/31"] },
            "100g-2": { trunk_vlans: ["default", "servers"] },
        },
    },
} as Device;

// The config as the DCS-7060CX-32S printed it after an apply. It has a header, a `!` before each block, and the factory lines. The password is hashed with a salt of its own, and the read hides the community.
function printed(device: Device): string {
    const body = adapter
        .render(device)
        .trim()
        .split("\n")
        .map((line) =>
            line
                .replace(/secret sha512 \S+/, "secret sha512 <redacted>")
                .replace(/^snmp-server community \S+/, "snmp-server community <redacted>")
        )
        .flatMap((line) => (line.startsWith("interface ") ? ["!", line] : [line]));
    return [
        "! Command: show running-config",
        "no aaa root",
        "service routing protocols model ribd",
        "spanning-tree mode mstp",
        "no ip routing",
        ...body,
        "end",
    ].join("\n");
}

test("the switch as it prints the config after an apply plans nothing", () => {
    const plan = adapter.plan(adapter.render(lab), printed(lab), { secrets: false, rollback: 10 });
    expect(plan.steps).toEqual([]);
});

test("a change shows only the lines that differ, and sends the whole config", () => {
    const changed = {
        ...lab,
        interfaces: {
            ethernet: { ...lab.interfaces!.ethernet, "100g-1": { description: "core-01 Ethernet1/1", addresses: ["198.51.100.1/31"] } },
        },
    } as Device;
    const desired = adapter.render(changed);
    const plan = adapter.plan(desired, printed(lab), { secrets: false, rollback: 10 });

    expect(plan.steps.flatMap((step) => step.show).filter((line) => !line.startsWith("="))).toEqual(["+ description core-01 Ethernet1/1"]);
    expect(plan.steps.flatMap((step) => step.send)).toEqual(desired.trim().split("\n"));
});

test("with --secrets, a password alone is enough to send the whole config", () => {
    expect(adapter.plan(adapter.render(lab), printed(lab), { secrets: true, rollback: 10 }).steps.flatMap((step) => step.send)).not.toEqual(
        []
    );
});

test("a banner compares as one setting, so a changed line in it plans its change", () => {
    const changed = { ...lab, system: { ...lab.system, banner: "Lab switch\nNo entry" } } as Device;
    const shown = adapter.plan(adapter.render(changed), printed(lab), { secrets: false, rollback: 10 }).steps.flatMap((step) => step.show);

    expect(shown).toContain('+ banner login "Lab switch\\nNo entry"');
    expect(shown).not.toContain("+ No entry");
});

test("a config without a user admin removes the factory's admin, which has no password", () => {
    const users = { noc: { role: "admin", password: { secret: "LAB_NOC_PASSWORD" } } };
    const withoutAdmin = { ...lab, connection: { ...lab.connection, user: "noc" }, system: { ...lab.system, users } } as Device;

    expect(adapter.render(withoutAdmin)).toContain("\nno username admin\n");
    expect(adapter.render(lab)).not.toContain("no username admin");
});

test("a trunk that carries VLAN 1 keeps its frames tagged", () => {
    expect(adapter.render(lab)).toContain(
        "interface Ethernet2/1\n   switchport trunk native vlan tag\n   switchport trunk allowed vlan 1,10\n"
    );
});

test("only the admin role is built: EOS's network-operator also reloads the switch and sees its secrets", () => {
    const readOnly = {
        ...lab,
        system: { ...lab.system, users: { ...lab.system!.users, noc: { role: "read-only", password: { secret: "LAB_NOC_PASSWORD" } } } },
    } as Device;

    expect(adapter.unsupported(readOnly)).toContain(
        "system.users.noc.role read-only, which Circuit doesn't build on EOS yet: EOS's own roles are admin or run every EXEC command"
    );
});
