import { EventEmitter } from "node:events";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FortiOs } from "../../src/platforms/fortios/index";
import { Vrp } from "../../src/platforms/vrp/index";
import { RouterOsConsole } from "../../src/platforms/routeros/console";
import { ConsoleScript, SerialConsole, ConsoleShell } from "../../src/transport/console";
import { Platforms } from "../../src/platforms";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Fixtures } from "../fixtures";
import { shortWaits } from "./short-waits";

let restoreWaits = () => {};

beforeAll(() => {
    restoreWaits = shortWaits(SerialConsole, { SILENCE_MS: 50, LOGIN_SILENCE_MS: 50 });
});
afterAll(() => restoreWaits());

function fakeConsole(answers: Record<string, string | string[] | (() => string | string[])>) {
    const emitter = new EventEmitter();
    const written: string[] = [];

    const channel = {
        write(data: string) {
            written.push(data);
            const given = answers[data];
            const answer = typeof given === "function" ? given() : given;
            const chunks = answer === undefined ? [] : Array.isArray(answer) ? answer : [answer];
            chunks.forEach((chunk, index) => setTimeout(() => emitter.emit("data", Buffer.from(chunk)), 5 * (index + 1)));
            return true;
        },
        on: (event: string, listener: (chunk: Buffer) => void) => emitter.on(event, listener),
        removeListener: (event: string, listener: (chunk: Buffer) => void) => emitter.removeListener(event, listener),
    };

    return { channel, written };
}

test("when a FortiOS console is in a config level, Circuit goes out of the level, logs out, and logs in again", async () => {
    const { channel, written } = fakeConsole({
        "\n": "\r\nFortiGate-3700D (mgmt1) # ",
        "end\n": "end\r\nFortiGate-3700D # ",
        "exit\n": "exit\r\n\r\nFortiGate-3700D login: ",
        "supertako\n": "supertako\r\nPassword: ",
        "secret\n": "*******\r\nWelcome !\r\n\r\nFortiGate-3700D # ",
    });

    await SerialConsole.login(channel, FortiOs.CONSOLE, "supertako", "secret");
    expect(written).toEqual(["\n", "end\n", "exit\n", "supertako\n", "secret\n"]);
});

test("Circuit accepts the banner of a FortiOS console before the login", async () => {
    const { channel, written } = fakeConsole({
        "\n": "\r\nAuthorised access only.\r\n(Press 'a' to accept):",
        a: "\r\nFortiGate-3700D login: ",
        "supertako\n": "supertako\r\nPassword: ",
        "secret\n": "*******\r\nFortiGate-3700D # ",
    });

    await SerialConsole.login(channel, FortiOs.CONSOLE, "supertako", "secret");
    expect(written).toEqual(["\n", "a", "supertako\n", "secret\n"]);
});

test("a rejected console login is an error", async () => {
    const { channel } = fakeConsole({
        "\n": "\r\nFortiGate-3700D login: ",
        "supertako\n": "supertako\r\nPassword: ",
        "wrong\n": "*****\r\nLogin incorrect\r\nFortiGate-3700D login: ",
    });

    await expect(SerialConsole.login(channel, FortiOs.CONSOLE, "supertako", "wrong")).rejects.toThrow("rejected the login");
});

test("a RouterOS console logs in with its flags after the user", async () => {
    const { channel, written } = fakeConsole({
        "\n": "\r\n\r\nMikroTik 7.23.5 (long-term)\r\ntako-bdr-01 Login: ",
        "supertako+cwt\n": "supertako+cwt\r\nPassword: ",
        "secret\n": "\r\n  MikroTik RouterOS 7.23.5\r\n\r\n[supertako@tako-bdr-01] > ",
    });

    await SerialConsole.login(channel, RouterOsConsole.DIALECT, "supertako", "secret");
    expect(written).toEqual(["\n", "supertako+cwt\n", "secret\n"]);
});

test("a console command gives the text that it printed, without its wrapped echo and without the prompt", async () => {
    const command = '/interface ethernet print without-paging where name~"sfp28-1|ether1"';
    const { channel } = fakeConsole({
        [`${command}\n`]: [
            '/interface ethernet print without-paging where name~"s\r\nfp28-1|ether1"\r\n',
            "Flags: X - DISABLED\r\n 0 X ether1\r\n",
            "[supertako@tako-bdr-01] > ",
        ],
    });

    const shell = new ConsoleShell(channel, RouterOsConsole.DIALECT);
    expect(await shell.run(command)).toBe("Flags: X - DISABLED\n 0 X ether1");
});

test("an echo that does not match does not change the text", () => {
    expect(SerialConsole.afterEcho("something else\nout", "/system print")).toBe("something else\nout");
});

test("a device needs a management address or a console", () => {
    const firewall = Fixtures.device("platforms--example-firewall");
    const reach = (connection: Partial<Device["connection"]>) =>
        Checks.run([{ ...firewall, connection: { user: firewall.connection.user, ...connection } }], undefined);
    const message = "connection has no host and no console, thus Circuit cannot connect to the device. Write one of them.";

    expect(reach({}).map((finding) => finding.message)).toContain(message);
    expect(reach({ console: { port: "COM3", baud: 9600 } }).map((finding) => finding.message)).not.toContain(message);
});

test("Circuit logs in to a VRP console that needs a user name and a password", async () => {
    const { channel, written } = fakeConsole({
        "\n": "\r\nUsername:",
        "netops\n": "netops\r\nPassword:",
        "secret\n": "\r\nInfo: Current time.\r\n<tako-sw-01>",
    });

    await SerialConsole.login(channel, Vrp.CONSOLE, "netops", "secret");
    expect(written).toEqual(["\n", "netops\n", "secret\n"]);
});

test("a VRP console with only a password prompt gets the password and no name", async () => {
    const { channel, written } = fakeConsole({
        "\n": "\r\nPassword:",
        "secret\n": "\r\n<tako-sw-01>",
    });

    await SerialConsole.login(channel, Vrp.CONSOLE, "netops", "secret", true);
    expect(written).toEqual(["\n", "secret\n"]);
});

test("when a VRP console has an open session, Circuit logs out and gets the password prompt again", async () => {
    const screens = ["\r\n<tako-sw-01>", "\r\nUser interface con0 is available\r\n\r\nPlease Press ENTER.", "\r\nPassword:"];
    const { channel, written } = fakeConsole({
        "\n": () => screens.shift()!,
        "quit\n": "quit\r\nUser interface con0 is available\r\n\r\nPlease Press ENTER.",
        "secret\n": "\r\n<tako-sw-01>",
    });
    screens.splice(1, 1);

    await SerialConsole.login(channel, Vrp.CONSOLE, "netops", "secret", true);
    expect(written).toEqual(["\n", "quit\n", "\n", "secret\n"]);
});

test("the error shows that a VRP console rejected the password", async () => {
    const { channel } = fakeConsole({
        "\n": "\r\nPassword:",
        "wrong\n": "\r\nError: The password is invalid.\r\n\r\nUser interface con0 is available\r\n\r\nPlease Press ENTER.",
    });

    await expect(SerialConsole.login(channel, Vrp.CONSOLE, "netops", "wrong", true)).rejects.toThrow("rejected the password");
});

test("a console with a configured password prompt gives an error when its prompt is for a name", async () => {
    const { channel } = fakeConsole({ "\n": "\r\nUsername:" });

    await expect(SerialConsole.login(channel, Vrp.CONSOLE, "netops", "secret", true)).rejects.toThrow(
        "the console shows a login prompt, but password_only is set for it"
    );
});

test("a console line can wait longer for a slow command, and Circuit can send a line only after a prompt", () => {
    expect(ConsoleScript.parse("/system resource print")).toEqual({ text: "/system resource print", quiet: 1500 });
    expect(ConsoleScript.parse("@wait=4:secret")).toEqual({ text: "secret", quiet: 4000 });
    expect(ConsoleScript.parse("@if=(Press 'a' to accept):=>a")).toEqual({ text: "a", quiet: 1500, onlyAfter: "(Press 'a' to accept):" });
    expect(ConsoleScript.parse("@if=Login: =>@wait=0.5:admin")).toEqual({ text: "admin", quiet: 500, onlyAfter: "Login: " });
    expect(ConsoleScript.parse("@wait=x:y")).toEqual({ text: "@wait=x:y", quiet: 1500 });
});

test("Circuit sends console lines one at a time, and sends a line with `@if` only when the last answer ends with its text", async () => {
    const { channel, written } = fakeConsole({
        "\n": "\r\nFortiGate-3700D login: ",
        "admin\n": "admin\r\nPassword: ",
        "secret\n": ["*******\r\n", "Welcome !\r\n\r\nFortiGate-3700D # "],
    });
    const answers: string[] = [];

    await ConsoleScript.run(
        channel,
        ["", "@if=(Press 'a' to accept):=>a", "@if=login:=>admin", "@wait=0.2:secret"],
        (answer) => answers.push(answer),
        100
    );

    expect(written).toEqual(["\n", "admin\n", "secret\n"]);
    expect(answers).toEqual(["\nFortiGate-3700D login: ", "admin\nPassword: ", "*******\nWelcome !\n\nFortiGate-3700D # "]);
});

test("all platforms know the login prompts of their consoles", () => {
    expect(Platforms.all().filter((platform) => !platform.console)).toEqual([]);
});
