import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";
import { FakeConsole } from "./fake-console";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10, console: true };

const router = Fixtures.device("single-site--router");
const device: Device = { ...router, connection: { host: "192.0.2.1", user: "operator", console: FakeConsole.PORT } };

const SEND = "/system identity set name=router";
const LOAD = /^\/system backup load name=pre-apply-\d+ password=""$/;

const serial = new FakeConsole(
    (command) => {
        if (command === ":put [/system resource get version]") return "7.24.8\r\n";
        if (command === "/export") return platform.render(device).replaceAll("\n", "\r\n");
        if (command.startsWith(":put [:parse ")) return "(evaluate)\r\n";
        return "";
    },
    () => "[operator@router] > "
);

const apply = () => {
    const plan = { problems: [], steps: [{ title: "/system identity", show: [], send: [SEND] }] };
    return platform.apply(device, [device], plan, options);
};

beforeAll(() => {
    process.env.ROUTER_PASSWORD = "lab-pass";
});

beforeEach(() => {
    serial.reset();
    serial.connect();
});

afterEach(() => serial.disconnect());

afterAll(() => {
    delete process.env.ROUTER_PASSWORD;
});

test("A read through the console gets the config, logs out, and closes the console", async () => {
    const current = await platform.read(device, [device], { console: true });

    expect(platform.plan(platform.render(device), current, options).steps).toEqual([]);
    expect(serial.commands).toContain("/export");
    expect(serial.commands.at(-1)).toBe("/quit");
    expect([serial.opened, serial.closed]).toEqual([1, 1]);
});

test("If the console rejects the login, the read stops, and Circuit closes the console", async () => {
    serial.logins = ["rejected"];

    await expect(platform.read(device, [device], { console: true })).rejects.toThrow("the console rejected the login of operator");
    expect(serial.commands).toEqual([]);
    expect(serial.closed).toBe(1);
});

test("An apply through the console logs in again on the same console, and then removes the rollback", async () => {
    serial.logins = ["accepted", "accepted", "rejected"];
    await apply();

    const removeRollback = '/system scheduler remove [find name="apply-rollback"]';
    expect(serial.logins).toEqual(["rejected"]);
    expect(serial.commands.lastIndexOf(removeRollback)).toBeGreaterThan(serial.commands.indexOf(SEND));
    expect([serial.opened, serial.closed]).toEqual([1, 1]);
});

test("If the second login fails, the rollback stays on the device, and the error gives its time", async () => {
    serial.logins = ["accepted", "rejected"];

    await expect(apply()).rejects.toThrow(/^Circuit could not log in again\. The device restores pre-apply-\d+ in 10 minutes or less\.$/);
    expect(serial.commands.at(-1)).toBe(SEND);
    expect(serial.commands.some((command) => LOAD.test(command))).toBe(false);
});

test("A session on the console runs a command, and logs out when it closes", async () => {
    const session = await platform.session(device, { console: true });
    expect(await session.run(":put [/system resource get version]")).toContain("7.24.8");

    session.close();
    expect(serial.commands.at(-1)).toBe("/quit");
    expect(serial.closed).toBe(1);
});
