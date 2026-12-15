// FortiOS administrators and the profiles Circuit writes for their roles (#485). The profiles below are how a FG-3700D on FortiOS 6.2.2, in multi-VDOM mode, printed the render's, under test names, so a device that runs the config plans nothing.

import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10 };

/** A firewall managed through a management VDOM, with a user of each role. */
const firewall: Device = {
    name: "fw-01",
    site: "lab",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "127.0.0.1", user: "netops" },
    system: {
        users: {
            netops: { role: "admin", password: { secret: "NETOPS_PASSWORD" } },
            noc: { role: "operator", password: { secret: "NOC_PASSWORD" } },
            "looking-glass": { role: "read-only", password: { secret: "LOOKING_GLASS_PASSWORD" } },
        },
        vdoms: { management: { name: "mgmt", interfaces: ["1g-1"] } },
    },
    management: { allow: ["192.0.2.0/24"], ssh: {} },
    interfaces: { ethernet: { "1g-1": { description: "Out-of-band", addresses: ["192.0.2.4/24"] } } },
};

const singleVdom: Device = { ...firewall, system: { ...firewall.system, vdoms: undefined } };

const PROFILES = /config system accprofile\n[\s\S]*?\nend\n/;

const PRINTED = `config system accprofile
    edit "circuit-operator"
        set scope global
        set secfabgrp read-write
        set ftviewgrp read-write
        set authgrp read-write
        set sysgrp custom
        set netgrp custom
        set loggrp read-write
        set fwgrp read-write
        set vpngrp read-write
        set utmgrp read-write
        set wanoptgrp read-write
        set wifi read-write
        config netgrp-permission
            set cfg read-write
            set route-cfg read-write
        end
        config sysgrp-permission
            set admin read
            set upd read-write
            set cfg read-write
        end
    next
    edit "circuit-read-only"
        set scope global
        set secfabgrp read
        set ftviewgrp read
        set authgrp read
        set sysgrp custom
        set netgrp custom
        set loggrp read
        set fwgrp read
        set vpngrp read
        set utmgrp read
        set wanoptgrp read
        set wifi read
        config netgrp-permission
            set cfg read
            set route-cfg read
        end
        config sysgrp-permission
            set admin read
            set upd read
            set cfg read
        end
    next
end
`;

/** The profiles Circuit wrote before #485, as the device printed them: no scope, and every group whole. */
const BEFORE = `config system accprofile
    edit "circuit-operator"
        set secfabgrp read-write
        set ftviewgrp read-write
        set authgrp read-write
        set sysgrp read
        set netgrp read-write
        set loggrp read-write
        set fwgrp read-write
        set vpngrp read-write
        set utmgrp read-write
        set wanoptgrp read-write
        set wifi read-write
    next
    edit "circuit-read-only"
        set secfabgrp read
        set ftviewgrp read
        set authgrp read
        set sysgrp read
        set netgrp read
        set loggrp read
        set fwgrp read
        set vpngrp read
        set utmgrp read
        set wanoptgrp read
        set wifi read
    next
end
`;

/** The render with its profiles replaced by `profiles`, as the device printed them. */
const printed = (device: Device, profiles: string) => platform.render(device).replace(PROFILES, profiles);

const sent = (desired: string, current: string) => platform.plan(desired, current, options).steps.flatMap((step) => step.send);

test("in multi-VDOM mode each profile reaches the whole device, and plans nothing against what the device printed", () => {
    const desired = platform.render(firewall);

    expect(desired.match(PROFILES)?.[0]).toBe(PRINTED);
    expect(sent(desired, printed(firewall, PRINTED))).toEqual([]);
});

test("in single-VDOM mode a profile has no scope, as before", () => {
    const profiles = platform.render(singleVdom).match(PROFILES)?.[0];

    expect(profiles).toBe(PRINTED.replaceAll("        set scope global\n", ""));
});

test("a profile Circuit wrote before turns global and custom in place, each group before its parts", () => {
    expect(sent(platform.render(firewall), printed(firewall, BEFORE))).toEqual([
        "config global",
        "config system accprofile",
        'edit "circuit-operator"',
        "set scope global",
        "set sysgrp custom",
        "set netgrp custom",
        "config netgrp-permission",
        "set cfg read-write",
        "set route-cfg read-write",
        "end",
        "config sysgrp-permission",
        "set admin read",
        "set upd read-write",
        "set cfg read-write",
        "end",
        "next",
        'edit "circuit-read-only"',
        "set scope global",
        "set sysgrp custom",
        "set netgrp custom",
        "config netgrp-permission",
        "set cfg read",
        "set route-cfg read",
        "end",
        "config sysgrp-permission",
        "set admin read",
        "set upd read",
        "set cfg read",
        "end",
        "next",
        "end",
        "end",
    ]);
});

test("a permission given by hand is taken back, and a group set back whole is split again", () => {
    const byHand = PRINTED.replace(
        "            set cfg read-write\n        end\n    next",
        "            set cfg read-write\n            set mnt read-write\n        end\n    next"
    ).replace(
        /(edit "circuit-read-only"[\s\S]*?)set sysgrp custom\n([\s\S]*?)        config sysgrp-permission\n[\s\S]*?        end\n/,
        "$1set sysgrp read\n$2"
    );

    expect(sent(platform.render(firewall), printed(firewall, byHand))).toEqual([
        "config global",
        "config system accprofile",
        'edit "circuit-operator"',
        "config sysgrp-permission",
        "unset mnt",
        "end",
        "next",
        'edit "circuit-read-only"',
        "set sysgrp custom",
        "config sysgrp-permission",
        "set admin read",
        "set upd read",
        "set cfg read",
        "end",
        "next",
        "end",
        "end",
    ]);
});
