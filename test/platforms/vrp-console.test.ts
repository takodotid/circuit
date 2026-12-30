import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { Device } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { ConsoleShell } from "../../src/transport/console";
import { Fixtures } from "../fixtures";
import { FakeConsole } from "./fake-console";
import { shortWaits } from "./short-waits";

const platform = new Vrp();
const options = { secrets: false, rollback: 10, console: true };
const PROMPT = "\r\n<example-switch>";

const device: Device = {
    ...Fixtures.device("platforms--example-switch"),
    connection: { user: "operator", console: FakeConsole.PORT },
};

const NEIGHBORS = [
    "10GE1/0/1 has 1 neighbor(s):",
    "",
    "Neighbor index                     :1",
    "Port ID                            :ether1",
    "System name                        :office-router",
    "",
].join("\r\n");

const answers: Record<string, string> = {
    "display current-configuration": `!Software Version V200R005C00SPC800\r\n!Last configuration was updated at 2026-10-23 10:00:00+07:00\r\n${platform.render(device).replace(/\n/g, "\r\n")}`,
    "display lldp neighbor": NEIGHBORS,
    save: "Warning: The current configuration will be written to the device.\r\nAre you sure to continue? [Y/N]:",
};

const fake = new FakeConsole(
    (command) => answers[command] ?? "",
    () => PROMPT
);

const SHORT_WAITS = {
    PROMPT_SETTLE_MS: 0,
    PASSWORD_SETTLE_MS: 0,
    LINE_SETTLE_MS: 0,
    SAVE_SETTLE_MS: 0,
    SLOW_SETTLE_MS: 0,
    WRITE_SETTLE_MS: 0,
};
let restoreWaits: (() => void)[] = [];

let printed: ReturnType<typeof spyOn<Console, "log">>;

const messageOf = (work: Promise<unknown>) =>
    work.then(
        () => "no error",
        (error: Error) => error.message
    );
const apply = (...send: string[]) =>
    platform.apply(device, [device], { steps: [{ title: "Test step", show: [], send }], problems: [] }, options);

beforeAll(() => {
    process.env.EXAMPLE_OPERATOR_PASSWORD = "lab-pass";
    restoreWaits = [shortWaits(Vrp, SHORT_WAITS), shortWaits(ConsoleShell, { SETTLE: 0 })];
});

beforeEach(() => {
    fake.reset();
    fake.connect();
    printed = spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    fake.disconnect();
    printed.mockRestore();
});

afterAll(() => {
    delete process.env.EXAMPLE_OPERATOR_PASSWORD;
    for (const restore of restoreWaits) restore();
});

test("a read through the console stops the output pages, logs out, and gives an empty plan", async () => {
    const current = await platform.read(device, [device], { console: true });

    expect(fake.commands).toEqual(["screen-length 0 temporary", "display current-configuration", "quit"]);
    expect(platform.plan(platform.render(device), current, options).steps).toEqual([]);
    expect([fake.opened, fake.closed]).toEqual([1, 1]);
});

test("a rejected console login stops the read, and Circuit closes the console", async () => {
    fake.logins = ["rejected"];

    expect(await messageOf(platform.read(device, [device], { console: true }))).toBe("the console rejected the login of operator");
    expect(fake.commands).toEqual([]);
    expect(fake.closed).toBe(1);
});

test("an apply through the console commits, logs in again on the console, and then saves", async () => {
    await apply("sysname example-switch");

    expect(fake.commands).toEqual([
        "screen-length 0 temporary",
        "system-view",
        "sysname example-switch",
        "commit",
        "quit",
        "screen-length 0 temporary",
        "save",
        "Y",
        "quit",
    ]);
    expect(printed.mock.calls.flat()).toEqual(["  committed, logged in again, saved"]);
    expect([fake.opened, fake.closed]).toEqual([1, 1]);
});

test("when the second console login fails, Circuit does not save the commit", async () => {
    fake.logins = ["accepted", "rejected"];

    expect(await messageOf(apply("sysname example-switch"))).toBe(
        "the commit is complete, but a new login on the console failed: the console rejected the login of operator. Not saved: a reboot restores the previous configuration."
    );
    expect(fake.commands).toContain("commit");
    expect(fake.commands).not.toContain("save");
    expect(printed).not.toHaveBeenCalled();
    expect(fake.closed).toBe(1);
});

test("a console session gives the output of a command, and logs out when Circuit closes it", async () => {
    const session = await platform.session(device, { console: true });

    expect(await session.run("display lldp neighbor")).toBe(NEIGHBORS.replaceAll("\r", ""));
    session.close();
    expect(fake.commands.at(-1)).toBe("quit");
    expect(fake.closed).toBe(1);
});

test("Circuit reads the LLDP neighbors through the console", async () => {
    expect(await platform.neighbors(device, [device], { console: true })).toEqual([
        { port: "10g-1", system: "office-router", remote_port: "ether1" },
    ]);
    expect(fake.closed).toBe(1);
});
