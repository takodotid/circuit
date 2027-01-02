import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { Device } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";
import { FortiOsCli } from "../../src/platforms/fortios/cli";
import { FortiOsRender } from "../../src/platforms/fortios/render";
import type { Plan } from "../../src/platforms/platform";
import { Fixtures } from "../fixtures";
import { FakeConsole } from "./fake-console";
import { shortWaits } from "./short-waits";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10, console: true };
const VERSION = "Version: FortiGate-3700D v6.2.2,build1010,191008 (GA)\r\n";
const PROMPT = "fw-01 # ";
const LOGGED_OUT = "\r\nfw-01 login: ";

const REVERT = ["config system global", "set cfg-save revert", "set cfg-revert-timeout 600", "end"];
const AUTOMATIC = ["config system global", "set cfg-save automatic", "end"];
const CHANGE = ["config system dns", "set primary 192.0.2.53", "end"];

const RELOADS = "The device loads its saved configuration again in a maximum of 10 minutes. This removes the changes that Circuit sent.";
const AVAILABLE = "The device is available again, and saves changes automatically.";

const device: Device = {
    ...Fixtures.device("platforms--example-firewall"),
    connection: { user: "netops", console: FakeConsole.PORT },
};
const withVdoms: Device = {
    ...device,
    system: { ...device.system, vdoms: { management: { name: "mgmt", interfaces: ["mgmt-1"] } } },
};

let answers: Record<string, string> = {};
let level = "";
let entersVdoms = true;

/** After this command, the first session of the test stays closed. */
let lastCommand = "";

function answerOf(command: string): string {
    if (command === "config system dns") level = "dns";
    if (command === "config global") level = "global";
    if (command.startsWith("edit ") && entersVdoms) level = command.slice("edit ".length);
    if (command === "end") level = "";
    if (answers[command] !== undefined) return answers[command];
    if (command === "get system status") return VERSION;
    if (command === "diagnose sys vd list") return "name=root/root index=0\r\nname=mgmt/mgmt index=1\r\n";
    if (command === "execute cfg save") return "config saved.\r\n";
    if (command === "execute cfg reload") return "no config to be reloaded.\r\n";
    return "";
}

function promptOf(): string {
    const last = fake.commands.at(-1);
    if (fake.opened === 1 && fake.commands.includes(lastCommand)) return LOGGED_OUT;
    if (last === "exit") return LOGGED_OUT;
    if (last === "set opmode nat") return "Do you want to continue? (y/n)";
    return level ? `fw-01 (${level}) # ` : PROMPT;
}

const fake: FakeConsole = new FakeConsole(answerOf, promptOf);

let printed: ReturnType<typeof spyOn<Console, "log">>;

const planOf = (...send: string[]): Plan => ({ steps: [{ title: "system dns", show: [], send }], problems: [] });
const messageOf = (work: Promise<unknown>) =>
    work.then(
        () => "no error",
        (error: Error) => error.message
    );
const apply = (...send: string[]) => platform.apply(device, [device], planOf(...send), options);

let restoreWaits: (() => void)[] = [];

beforeAll(() => {
    process.env.EXAMPLE_NETOPS_PASSWORD = "lab-pass";
    restoreWaits = [shortWaits(FortiOs, { RELOAD_INTERVAL_MS: 0 }), shortWaits(FortiOsCli, { SETTLE_MS: 0 })];
});

beforeEach(() => {
    answers = {};
    level = "";
    entersVdoms = true;
    lastCommand = "";
    fake.reset();
    fake.connect();
    printed = spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    fake.disconnect();
    printed.mockRestore();
});

afterAll(() => {
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    for (const restore of restoreWaits) restore();
});

test("a read through the console gets each section, logs out, and closes the console", async () => {
    const lines = platform.render(device).split("\n");
    const shows = [...FortiOsRender.SECTIONS, ...FortiOsRender.OPTIONAL_SECTIONS].map((section) => {
        const start = lines.indexOf(`config ${section}`);
        const command = `${FortiOsRender.FULL.includes(section) ? "show full-configuration" : "show"} ${section}`;
        if (start !== -1) answers[command] = `${lines.slice(start, lines.indexOf("end", start) + 1).join("\r\n")}\r\n`;
        return command;
    });

    const current = await platform.read(device, [device], { console: true });

    expect(fake.commands).toEqual(["get system status", ...shows, "exit"]);
    expect(platform.plan(platform.render(device), current, options).steps).toEqual([]);
    expect([fake.opened, fake.closed]).toEqual([1, 1]);
});

test("a rejected console login stops the read, and Circuit closes the console", async () => {
    fake.logins = ["rejected"];

    expect(await messageOf(platform.read(device, [device], { console: true }))).toBe("the console rejected the login of netops");
    expect(fake.commands).toEqual([]);
    expect(fake.closed).toBe(1);
});

test("a device with more than one VDOM must have system.vdoms", async () => {
    answers["get system status"] = `${VERSION}Virtual domain configuration: multiple\r\n`;

    expect(await messageOf(platform.read(device, [device], { console: true }))).toBe(
        `${device.name} has more than one VDOM, but its config has no system.vdoms. Write system.vdoms.management.`
    );
    expect(fake.closed).toBe(1);
});

test("an apply through the console sends the plan, logs in again on the console, and then saves", async () => {
    fake.logins = ["accepted", "accepted", "rejected"];
    await apply(...CHANGE);

    expect(fake.commands).toEqual(["get system status", ...REVERT, ...CHANGE, "execute cfg save", ...AUTOMATIC, "exit"]);
    expect(fake.logins).toEqual(["rejected"]);
    expect([fake.opened, fake.closed]).toEqual([1, 1]);
});

test("when the second console login fails, Circuit reloads the saved configuration and saves nothing", async () => {
    fake.logins = ["accepted", "rejected"];

    expect(await messageOf(apply(...CHANGE))).toBe(
        ["Circuit could not log in again: the console rejected the login of netops", RELOADS, AVAILABLE].join("\n    ")
    );
    expect(fake.commands).not.toContain("execute cfg save");
    expect(fake.commands.filter((command) => command === "execute cfg reload")).toHaveLength(2);
    expect(fake.closed).toBe(2);
});

test("when the device shows a question, the error contains the question, and Circuit replies n", async () => {
    expect(await messageOf(apply("config system settings", "set opmode nat", "end"))).toBe(
        ["system dns: set opmode nat", "The device showed a question: Do you want to continue? (y/n)", RELOADS, AVAILABLE].join("\n    ")
    );
    expect(fake.commands[fake.commands.indexOf("set opmode nat") + 1]).toBe("n");
    expect(fake.commands).not.toContain("execute cfg save");
});

for (const [name, last, send, reason] of [
    ["in a plan", "set primary 192.0.2.53", CHANGE, "The device closed the session."],
    ["after a question", "n", ["config system settings", "set opmode nat"], "The device showed a question: Do you want to continue? (y/n)"],
] as const)
    test(`when the device closes the session ${name}, Circuit makes a new session and enables the automatic save again`, async () => {
        lastCommand = last;

        expect(await messageOf(apply(...send))).toBe([`system dns: ${send[1]}`, reason, RELOADS, AVAILABLE].join("\n    "));
        expect([fake.opened, fake.closed]).toEqual([2, 2]);
        expect(fake.commands.slice(-5)).toEqual(["execute cfg reload", ...AUTOMATIC, "exit"]);
    });

test("when the device does not become available again, the error tells you how to enable the automatic save", async () => {
    answers = { "set primary 192.0.2.53": "Command fail. Return code -651\r\n", "execute cfg reload": "" };

    expect(await messageOf(apply(...CHANGE))).toEndWith(
        "The device was not available again in time, and it continues to remove each change. Set `cfg-save automatic` in `config system global`. On a device with VDOMs, that is in `config global`. If the ports of the device are down, restart it with `execute reboot` on its serial console."
    );
    expect(fake.commands).not.toContain("set cfg-save automatic");
});

test("a console session runs its commands in the VDOM, and goes out of the VDOM before it logs out", async () => {
    const session = await platform.session(withVdoms, { console: true, context: { vdom: "mgmt" } });
    fake.commands.length = 0;
    answers = { "get router info routing-table all": "S 0.0.0.0/0 [10/0] via 192.0.2.1\r\n" };

    expect(await session.run("get router info routing-table all")).toBe("S 0.0.0.0/0 [10/0] via 192.0.2.1");
    session.close();
    while (!fake.closed) await Bun.sleep(1);

    expect(fake.commands).toEqual(["get router info routing-table all", "end", "exit"]);
});

test("when the device closed a console session, Circuit also closes the console", async () => {
    const session = await platform.session(withVdoms, { console: true, context: { vdom: "mgmt" } });
    lastCommand = "get system performance status";

    expect(await messageOf(session.run(lastCommand))).toBe("The device closed the session.");
    session.close();
    while (!fake.closed) await Bun.sleep(1);
    expect(fake.commands.slice(-2)).toEqual(["end", "exit"]);
});

test("a console session without a VDOM sends no command before the first command of the user", async () => {
    const session = await platform.session(device, { console: true });
    await session.run("get system status");

    expect(fake.commands).toEqual(["get system status"]);
});

test("when the device does not go into the VDOM, the error shows its prompt, and Circuit closes the console", async () => {
    entersVdoms = false;

    expect(await messageOf(platform.session(withVdoms, { console: true, context: { vdom: "mgmt" } }))).toBe(
        `${device.name} did not go into mgmt. Its prompt is ${PROMPT.trim()}`
    );
    while (!fake.closed) await Bun.sleep(1);
    expect(fake.commands.at(-1)).toBe("exit");
});
