import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("junos");
const options = { secrets: false, rollback: 10 };
const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");

const READ_ONLY_PRINTED = `set system login class circuit-read-only permissions trace
set system login class circuit-read-only permissions view
set system login class circuit-read-only permissions view-configuration
set system login class circuit-read-only allow-commands "(^ping)|(^traceroute)"
set system login class circuit-read-only deny-commands "(^clear)|(^file)|(^load (access-security|dhcp|ssl))|(^monitor traffic)|(^op)|(^request)|(^save)|(^test)"
set system login class circuit-read-only deny-configuration "(snmp community)|(snmp trap-group)"`;

const OPERATOR_PRINTED = `set system login class circuit-operator permissions access-control
set system login class circuit-operator permissions configure
set system login class circuit-operator permissions firewall-control
set system login class circuit-operator permissions flow-tap-control
set system login class circuit-operator permissions interface-control
set system login class circuit-operator permissions pgcp-session-mirroring-control
set system login class circuit-operator permissions routing-control
set system login class circuit-operator permissions security-control
set system login class circuit-operator permissions snmp-control
set system login class circuit-operator permissions storage-control
set system login class circuit-operator permissions system-control
set system login class circuit-operator permissions trace
set system login class circuit-operator permissions trace-control
set system login class circuit-operator permissions unified-edge-control
set system login class circuit-operator permissions view
set system login class circuit-operator permissions view-configuration
set system login class circuit-operator allow-commands "(^ping)|(^traceroute)|(^request system reboot)"
set system login class circuit-operator deny-commands "(^clear)|(^file)|(^load (access-security|dhcp|ssl))|(^monitor traffic)|(^op)|(^request)|(^save)|(^test)"
set system login class circuit-operator allow-configuration "system login message"
set system login class circuit-operator deny-configuration "(snmp community)|(snmp trap-group)"`;

const withUsers: Device = {
    ...aggregationSwitch,
    system: {
        ...aggregationSwitch.system,
        users: { ...aggregationSwitch.system?.users, noc: { role: "operator", password: { secret: "NOC_PASSWORD" } } },
        aaa: { tacacs: [{ address: "192.0.2.10", secret_key: { secret: "TACACS_KEY" } }], remote_role: "operator" },
    },
};

function printed(rendered: string): string {
    return `set version 21.4R3-S8.5
set system login user monitor uid 2001
set system login user noc uid 2002
${rendered
    .replace(/plain-text-password-value \S+/g, "encrypted-password <redacted>")
    .replace(/(tacplus-server \S+ secret) \S+/g, "$1 <redacted>")
    .replace(/^set snmp community \S+/m, "set snmp community <redacted>")}`;
}

const sent = (desired: string, current: string) => platform.plan(desired, current, options).steps.flatMap((step) => step.send);

test("Junos writes a class for each role of the users and of the AAA users, but not for admin, as the switch prints it", () => {
    const rendered = platform.render(withUsers);
    const classes = rendered
        .split("\n")
        .filter((line) => line.startsWith("set system login class "))
        .join("\n");

    expect(classes).toBe(`${OPERATOR_PRINTED}\n${READ_ONLY_PRINTED}`);
    expect(rendered).toContain("set system login user monitor class circuit-read-only\n");
    expect(rendered).toContain("set system login user noc class circuit-operator\n");
    expect(rendered).toContain("set system login user remote class circuit-operator\n");
    expect(rendered).toContain("set system login user netops class super-user\n");

    const admins: Device = {
        ...aggregationSwitch,
        system: { ...aggregationSwitch.system, users: { root: aggregationSwitch.system!.users!.root! } },
    };
    expect(platform.render(admins)).not.toContain("system login class");
});

test("the plan is empty if the switch has the config", () => {
    const desired = platform.render(withUsers);
    expect(sent(desired, printed(desired))).toEqual([]);
});

test("users with the read-only and operator classes of Junos get the classes of Circuit", () => {
    const desired = platform.render(withUsers);
    const before = printed(desired)
        .split("\n")
        .filter((line) => !line.startsWith("set system login class "))
        .join("\n")
        .replace(/ class circuit-(read-only|operator)$/gm, " class $1");

    expect(sent(desired, before)).toEqual([
        "delete system login user monitor class read-only",
        "delete system login user noc class operator",
        "delete system login user remote class operator",
        ...OPERATOR_PRINTED.split("\n"),
        ...READ_ONLY_PRINTED.split("\n"),
        "set system login user monitor class circuit-read-only",
        "set system login user noc class circuit-operator",
        "set system login user remote class circuit-operator",
    ]);
});

test("Circuit resets a class that a person changed manually, and deletes a class that no role uses", () => {
    const desired = platform.render(withUsers);
    const changed = printed(desired)
        .replace('allow-commands "(^ping)|(^traceroute)"', 'allow-commands "(^ping)|(^traceroute)|(^ssh)"')
        .replace('set system login class circuit-operator allow-configuration "system login message"\n', "")
        .concat("set system login class circuit-read-only permissions secret\n");

    expect(sent(desired, changed)).toEqual([
        'delete system login class circuit-read-only allow-commands "(^ping)|(^traceroute)|(^ssh)"',
        "delete system login class circuit-read-only permissions secret",
        'set system login class circuit-operator allow-configuration "system login message"',
        'set system login class circuit-read-only allow-commands "(^ping)|(^traceroute)"',
    ]);

    const withoutOperators: Device = {
        ...withUsers,
        system: { ...withUsers.system, users: aggregationSwitch.system?.users, aaa: undefined },
    };
    expect(sent(platform.render(withoutOperators), printed(desired))).toEqual([
        "delete system login class circuit-operator",
        "delete system login user noc",
        "delete system login user remote",
        "delete system authentication-order",
        "delete system tacplus-server",
    ]);
});
