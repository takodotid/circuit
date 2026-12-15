// The command levels that make VRP's levels 1 and 2 match decision 300 (#486). Tested on a CE6855 on V200R005C00SPC800 with `commit trial`: the switch printed each line below as Circuit sends it, sorted by command, and the plan after was empty.

import { expect, test } from "bun:test";
import type { Device, User } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const options = { secrets: false, rollback: 10 };
const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

const LEVELS = [
    "command-privilege level 1 view global display configuration commit list",
    "command-privilege level 1 view global display current-configuration",
    "command-privilege level 1 view global display logbuffer",
    "command-privilege level 1 view global display saved-configuration",
    "command-privilege level 1 view global display trapbuffer",
    "command-privilege level 3 view shell local-user change-password",
    "command-privilege level 2 view shell reboot",
    "command-privilege level 3 view shell stelnet",
    "command-privilege level 3 view system stelnet",
    "command-privilege level 3 view shell telnet",
];

const UNDONE = [
    "undo command-privilege view global display configuration commit list",
    "undo command-privilege view global display current-configuration",
    "undo command-privilege view global display logbuffer",
    "undo command-privilege view global display saved-configuration",
    "undo command-privilege view global display trapbuffer",
    "undo command-privilege view shell local-user change-password",
    "undo command-privilege view shell reboot",
    "undo command-privilege view shell stelnet",
    "undo command-privilege view system stelnet",
    "undo command-privilege view shell telnet",
];

const admins = Fixtures.device("single-site--switch");

function withUser(role: User["role"]): Device {
    const user: User = { role, password: { secret: "NOC_PASSWORD" } };
    return { ...admins, system: { ...admins.system, users: { ...admins.system?.users, noc: user } } };
}

test("a read-only user or an operator sets the command levels for the whole switch, as one group after SSH", () => {
    for (const role of ["read-only", "operator"] as const) {
        const rendered = vrp.render(withUser(role));
        expect(rendered)
            .toContain(`ssh server key-exchange dh_group_exchange_sha256 ecdh_sha2_nistp256 ecdh_sha2_nistp384 ecdh_sha2_nistp521
#
${LEVELS.join("\n")}
#
user-interface con 0`);
    }
});

test("users a server accepts as read-only set the levels too, and admins alone set none", () => {
    const remote: Device = {
        ...admins,
        system: {
            ...admins.system,
            aaa: { radius: [{ address: "192.0.2.10", secret_key: { secret: "RADIUS_KEY" } }], remote_role: "read-only" },
        },
    };

    expect(vrp.render(remote)).toContain(LEVELS.join("\n"));
    expect(vrp.render(admins)).not.toContain("command-privilege");
    expect(vrp.render(withUser("admin"))).not.toContain("command-privilege");
});

test("a switch that printed the levels plans nothing", () => {
    const desired = vrp.render(withUser("read-only"));
    // The switch sorts the lines by command, as the render does, and the plan does not depend on their order.
    const printed = desired.replace(LEVELS.join("\n"), [...LEVELS].reverse().join("\n"));

    expect(sent(desired, printed)).toEqual([]);
});

test("without a read-only user or an operator, each level is undone, which gives the command back the switch's own", () => {
    const desired = vrp.render(admins);
    const current = desired.replace("#\nuser-interface con 0", `#\n${LEVELS.join("\n")}\n#\nuser-interface con 0`);

    // A plan undoes lines from the last.
    expect(sent(desired, current)).toEqual([...UNDONE].reverse());
});

test("a level set by hand is reset: a changed one is sent over it, and another command's is undone", () => {
    const desired = vrp.render(withUser("operator"));
    const current = desired
        .replace("command-privilege level 2 view shell reboot", "command-privilege level 3 view shell reboot")
        .replace(
            "command-privilege level 3 view shell telnet",
            "command-privilege level 3 view shell telnet\ncommand-privilege level 1 view shell save"
        );

    expect(sent(desired, current)).toEqual(["undo command-privilege view shell save", "command-privilege level 2 view shell reboot"]);
});
