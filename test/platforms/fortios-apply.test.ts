import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { Device } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";
import { FortiOsCli } from "../../src/platforms/fortios/cli";
import { FortiOsRender } from "../../src/platforms/fortios/render";
import type { Plan } from "../../src/platforms/platform";
import { FakeSshDevice } from "./fake-ssh";
import { shortWaits } from "./short-waits";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10 };
const VERSION = "Version: FortiGate-3700D v6.2.2,build1010,191008 (GA)\r\n";
const PROMPT = "fw-01 # ";

const REVERT = ["config system global", "set cfg-save revert", "set cfg-revert-timeout 600", "end"];
const AUTOMATIC = ["config system global", "set cfg-save automatic", "end"];
const CHANGE = ["config system dns", "set primary 192.0.2.53", "end"];

let answers: Record<string, string | string[]> = {};
let question = "";

const fake = new FakeSshDevice(
    "netops",
    (command) => {
        if (command === "get system status") return VERSION;
        question = command === "set opmode nat" ? "Do you want to continue? (y/n)" : "";
        const answer =
            answers[command] ?? { "execute cfg save": "config saved.\r\n", "execute cfg reload": "no config to be reloaded.\r\n" }[command];
        return (Array.isArray(answer) ? answer.shift() : answer) ?? "";
    },
    { banner: PROMPT, prompt: () => question || PROMPT }
);

let device: Device;
let restoreWaits: (() => void)[] = [];
let printed: ReturnType<typeof spyOn<Console, "log">>;

const planOf = (...send: string[]): Plan => ({
    steps: [{ title: "system dns", show: send.map((line) => `+ ${line}`), send }],
    problems: [],
});
const messageOf = (work: Promise<unknown>) =>
    work.then(
        () => "no error",
        (error: Error) => error.message
    );
const apply = (plan: Plan, on = device) => platform.apply(on, [on], plan, options);

beforeAll(async () => {
    process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    restoreWaits = [shortWaits(FortiOs, { RELOAD_INTERVAL_MS: 1 }), shortWaits(FortiOsCli, { SETTLE_MS: 20 })];
    device = {
        name: "fw-01",
        site: "lab",
        platform: "fortios",
        model: "FG-3700D",
        connection: { host: "127.0.0.1", port: await fake.listen(), user: "netops" },
        system: { users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } } },
    };
});

beforeEach(() => {
    answers = {};
    question = "";
    fake.commands.length = 0;
    printed = spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    printed.mockRestore();
});

afterAll(() => {
    for (const restore of restoreWaits) restore();
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    fake.close();
});

test("an apply sets the device to revert, sends the plan, logs in again, and then saves", async () => {
    await apply(planOf(...CHANGE));

    expect(fake.commands).toEqual(["get system status", ...REVERT, ...CHANGE, "execute cfg save", ...AUTOMATIC]);
    expect(printed.mock.calls.flat()).toEqual([
        "  Circuit sent the changes. If Circuit cannot log in again in 10 minutes, the device loads its saved configuration again.",
        "  Circuit logged in again, and the device saved the changes.",
    ]);
}, 60_000);

test("in multi-VDOM mode, an apply saves and reverts in the global settings", async () => {
    await apply(planOf(...CHANGE), {
        ...device,
        system: { ...device.system, vdoms: { management: { name: "mgmt", interfaces: ["mgmt-1"] } } },
    });

    expect(fake.commands).toEqual([
        "get system status",
        "config global",
        ...REVERT,
        "end",
        ...CHANGE,
        "config global",
        "execute cfg save",
        "config global",
        ...AUTOMATIC,
        "end",
    ]);
}, 60_000);

test("when the device rejects a line, Circuit reloads the saved configuration and enables the automatic save again", async () => {
    answers = { "set primary 192.0.2.53": "Command fail. Return code -651\r\n" };

    expect(await messageOf(apply(planOf(...CHANGE)))).toBe(
        [
            "system dns: set primary 192.0.2.53",
            "The device replied: Command fail. Return code -651",
            "The device loads its saved configuration again in a maximum of 10 minutes. This removes the changes that Circuit sent.",
            "The device is available again, and saves changes automatically.",
        ].join("\n    ")
    );
    expect(fake.commands).toEqual([
        "get system status",
        ...REVERT,
        ...CHANGE.slice(0, 2),
        "execute cfg reload",
        "execute cfg reload",
        ...AUTOMATIC,
    ]);
}, 60_000);

test("Circuit waits until the device has no configuration to reload", async () => {
    answers = {
        "set primary 192.0.2.53": "Command fail. Return code -651\r\n",
        "execute cfg reload": ["", "", "no config to be reloaded.\r\n"],
    };

    expect(await messageOf(apply(planOf(...CHANGE)))).toEndWith("The device is available again, and saves changes automatically.");
    expect(fake.commands.filter((command) => command === "execute cfg reload")).toHaveLength(3);
    expect(fake.commands.slice(-AUTOMATIC.length)).toEqual(AUTOMATIC);
}, 60_000);

test("when the device shows a question, Circuit replies n and reloads the saved configuration", async () => {
    const answer = spyOn(FortiOsCli.prototype, "answer").mockImplementation(function (this: FortiOsCli, reply) {
        return this.run(reply);
    });
    const message = await messageOf(apply(planOf("config system settings", "set opmode nat", "end")));
    expect(answer.mock.calls).toEqual([["n"]]);
    answer.mockRestore();

    expect(message).toStartWith("system dns: set opmode nat\n    The device showed a question: Do you want to continue? (y/n)\n");
    expect(fake.commands).not.toContain("execute cfg save");
}, 60_000);

test("when the rollback time ends before the full plan is on the device, the apply is an error", async () => {
    answers = { "set primary 192.0.2.53": "System will reload.\r\n" };

    expect(await messageOf(apply(planOf(...CHANGE)))).toBe(
        [
            "system dns: set primary 192.0.2.53",
            "The rollback time was too short to send the full plan. The device loads its saved configuration again.",
            "The device is available again, and saves changes automatically.",
        ].join("\n    ")
    );
}, 60_000);

test("when the device does not save, Circuit keeps the revert mode and tells you when the device removes the changes", async () => {
    answers = { "execute cfg save": "Command fail. Return code -1\r\n" };

    expect(await messageOf(apply(planOf(...CHANGE)))).toBe(
        "Circuit logged in again, but the device did not save the changes. The device removes them in 10 minutes:\n    Command fail. Return code -1"
    );
    expect(fake.commands).not.toContain("set cfg-save automatic");
}, 60_000);

test("when the device rejects the revert mode, Circuit sends no change", async () => {
    answers = { "set cfg-save revert": "Command fail. Return code -61\r\n" };

    expect(await messageOf(apply(planOf(...CHANGE)))).toBe("The device rejected set cfg-save revert: Command fail. Return code -61");
    expect(fake.commands).not.toContain("config system dns");
}, 60_000);

test("Circuit replaces each secret only when it sends the line", async () => {
    await apply(planOf("config system admin", "edit netops", `set password "<secret:EXAMPLE_NETOPS_PASSWORD>"`, "end"));

    expect(fake.commands).toContain(`set password "${FakeSshDevice.PASSWORD}"`);
}, 60_000);

test("when the plan changes the operation mode, Circuit reads the device again and applies the settings that the device added", async () => {
    const lines = platform.render(device).split("\n");
    const shown = (section: string) => {
        const start = lines.indexOf(`config ${section}`);
        return start === -1 ? "" : `${lines.slice(start, lines.indexOf("end", start) + 1).join("\r\n")}\r\n`;
    };
    for (const section of [...FortiOsRender.SECTIONS, ...FortiOsRender.OPTIONAL_SECTIONS])
        answers[`${FortiOsRender.FULL.includes(section) ? "show full-configuration" : "show"} ${section}`] = shown(section);
    answers["show router static"] = "config router static\r\n    edit 1\r\n        set gateway 192.0.2.1\r\n    next\r\nend\r\n";

    await apply(planOf("config system settings", "set opmode transparent", "end"));

    const second = fake.commands.slice(fake.commands.lastIndexOf("set cfg-save revert"));
    expect(second).toContain("config router static");
    expect(second).toContain("delete 1");
    expect(fake.commands.filter((command) => command === "execute cfg save")).toHaveLength(2);
    expect(printed.mock.calls.flat()).toContain(
        "  The operation mode changed, and the device added settings. Circuit applies the config again to correct them."
    );
}, 120_000);

test("Circuit reads the LLDP neighbors through SSH, in the global settings if the device has more than one VDOM", async () => {
    answers = {
        "diagnose lldprx neighbor details":
            "lldprx.neighbor.1.port.txt: port1\r\nlldprx.neighbor.1.system.name.data: core-01\r\nlldprx.neighbor.1.port.id.data: sfp28-2\r\n",
    };
    const vdoms = { management: { name: "mgmt", interfaces: ["mgmt-1"] } };

    expect(await platform.neighbors({ ...device, system: { ...device.system, vdoms } })).toEqual([
        { port: "qsfp-1", system: "core-01", remote_port: "sfp28-2" },
    ]);
    expect(fake.commands).toEqual(["get system status", "config global", "diagnose lldprx neighbor details"]);
}, 60_000);
