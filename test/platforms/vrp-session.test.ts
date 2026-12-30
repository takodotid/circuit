import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";
import { Ssh } from "../../src/transport/ssh";
import { FakeSshDevice } from "./fake-ssh";
import { shortWaits } from "./short-waits";

const platform = new Vrp();
const switchDevice = Fixtures.device("platforms--example-switch");
let device: Device;
let restoreWaits: (() => void)[] = [];

const SHORT_WAITS = {
    PROMPT_SETTLE_MS: 50,
    PASSWORD_SETTLE_MS: 50,
    LINE_SETTLE_MS: 50,
    SAVE_SETTLE_MS: 50,
    SLOW_SETTLE_MS: 50,
    WRITE_SETTLE_MS: 50,
};

const REJECTED_LINE = "vlan 4095";
const accounts = ["operator"];
let commitClosesLogin = false;

const fake = new FakeSshDevice(
    accounts,
    (command) => {
        if (command === REJECTED_LINE) return "Error: Wrong parameter found at '^' position.";
        if (command === "commit" && commitClosesLogin) accounts.length = 0;
        if (command === "undo ip vpn-instance ctest" || command === "save") return "Warning: Continue? [Y/N]:";
        if (command === "display current-configuration") {
            return `!Software Version V200R005C00SPC800\r\n!Last configuration was updated at 2026-10-23 10:00:00+07:00\r\n${platform.render(device).replace(/\n/g, "\r\n")}`;
        }

        return "";
    },
    {
        banner: "Info: The password has not been changed for a long time.\r\nChange now? [Y/N]:",
        prompt: () => "\r\n<example-switch>",
    }
);

const APPLY = { secrets: true, rollback: 10 };
const APPLY_TIMEOUT_MS = 90_000;

function applied(...send: string[]): Promise<void> {
    fake.commands.length = 0;
    return platform.apply(device, [device], { steps: [{ title: "Test step", show: [], send }], problems: [] }, APPLY);
}

beforeAll(async () => {
    restoreWaits = [shortWaits(Vrp, SHORT_WAITS), shortWaits(Ssh, { SETTLE_MS: 50, BANNER_SETTLE_MS: 50 })];
    process.env.VRP_TEST_SNMP_KEY = "snmp-test-key";
    process.env.EXAMPLE_OPERATOR_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...switchDevice, connection: { host: "127.0.0.1", port: await fake.listen(), user: "operator" } };
});

afterAll(() => {
    for (const restore of restoreWaits) restore();
    delete process.env.VRP_TEST_SNMP_KEY;
    delete process.env.EXAMPLE_OPERATOR_PASSWORD;
    fake.close();
});

test("a read through SSH answers no to a new password, stops the output pages, and gives an empty plan", async () => {
    const current = await platform.read(device, [device]);

    expect(fake.commands).toEqual(["N", "screen-length 0 temporary", "display current-configuration"]);
    expect(current).not.toContain("!Last configuration");
    expect(platform.plan(platform.render(device), current, { secrets: false, rollback: 10 }).steps).toEqual([]);
}, 30_000);

test(
    "an apply commits, logs in again, and then saves, and answers yes to each question of the switch",
    async () => {
        await applied("undo ip vpn-instance ctest", "sysname example-switch");

        expect(fake.commands).toEqual([
            "N",
            "screen-length 0 temporary",
            "system-view",
            "undo ip vpn-instance ctest",
            "Y",
            "sysname example-switch",
            "commit",
            "quit",
            "save",
            "Y",
        ]);
    },
    APPLY_TIMEOUT_MS
);

test(
    "an SNMPv3 key goes to the password prompt two times, and not into the command",
    async () => {
        const command = "snmp-agent usm-user v3 monitor authentication-mode sha";
        await applied(`${command} cipher <secret:VRP_TEST_SNMP_KEY>`);

        const start = fake.commands.indexOf(command);
        expect(fake.commands.slice(start, start + 4)).toEqual([command, "snmp-test-key", "snmp-test-key", "commit"]);
    },
    APPLY_TIMEOUT_MS
);

test(
    "a rejected line stops the apply, and VRP removes the candidate configuration without a commit",
    async () => {
        await expect(applied(REJECTED_LINE, "sysname example-switch")).rejects.toThrow(`Test step: ${REJECTED_LINE}`);

        expect(fake.commands.slice(-2)).toEqual([REJECTED_LINE, "clear configuration candidate"]);
        expect(fake.commands).not.toContain("commit");
    },
    APPLY_TIMEOUT_MS
);

test(
    "VRP does not save a commit that stops new logins",
    async () => {
        commitClosesLogin = true;

        await expect(applied("sysname example-switch")).rejects.toThrow("the commit is complete, but a new login failed");
        expect(fake.commands).toContain("commit");
        expect(fake.commands).not.toContain("save");
    },
    APPLY_TIMEOUT_MS
);
