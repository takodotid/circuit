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

test("a read-only user or an operator sets the command levels for the full switch, as one group after SSH", () => {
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

test("users that a server accepts as read-only also set the levels, and administrators do not set them", () => {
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

test("a switch that printed the levels gives an empty plan", () => {
    const desired = vrp.render(withUser("read-only"));
    const printed = desired.replace(LEVELS.join("\n"), [...LEVELS].reverse().join("\n"));

    expect(sent(desired, printed)).toEqual([]);
});

test("without a read-only user or an operator, VRP removes each level, and the command gets its default level again", () => {
    const desired = vrp.render(admins);
    const current = desired.replace("#\nuser-interface con 0", `#\n${LEVELS.join("\n")}\n#\nuser-interface con 0`);

    expect(sent(desired, current)).toEqual([...UNDONE].reverse());
});

test("VRP corrects a level that a person set manually, and removes the level of a different command", () => {
    const desired = vrp.render(withUser("operator"));
    const current = desired
        .replace("command-privilege level 2 view shell reboot", "command-privilege level 3 view shell reboot")
        .replace(
            "command-privilege level 3 view shell telnet",
            "command-privilege level 3 view shell telnet\ncommand-privilege level 1 view shell save"
        );

    expect(sent(desired, current)).toEqual(["undo command-privilege view shell save", "command-privilege level 2 view shell reboot"]);
});
