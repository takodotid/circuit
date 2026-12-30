import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { connect, createServer } from "node:net";
import type { AddressInfo } from "node:net";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Junos } from "../../src/platforms/junos";
import type { Plan } from "../../src/platforms/platform";
import { ConsoleShell, SerialConsole } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";
import { FakeConsole } from "./fake-console";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("junos");
const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");
let version = "21.4R3-S1.6";

let mode: "operational" | "configuration" | "load" = "operational";

let resetsAfterCommit = 0;
let resets = 0;
let logins = 0;

const answers = new Map<string, string>();

function answerOf(command: string): string {
    if (command === "show version | match Junos:") return `Junos: ${version}\n`;
    if (command === "show configuration | display set | no-more") return `set version 21.4R3-S1.6\n${platform.render(device)}`;

    if (command === "configure exclusive") {
        mode = "configuration";
        return "Entering configuration mode\n";
    }
    if (command === "exit configuration-mode") {
        mode = "operational";
        return "Exiting configuration mode\n";
    }
    if (command === "load set terminal") {
        mode = "load";
        return "[Type ^D at a new line to end input]\n";
    }
    if (command === "\u0004") {
        mode = "configuration";
        return "load complete\n";
    }
    if (command === "commit check") return "configuration check succeeds\n";
    if (command.startsWith("commit confirmed ")) {
        resets = resetsAfterCommit;
        return "commit confirmed will be automatically rolled back in 10 minutes unless confirmed\ncommit complete\n";
    }
    if (command.startsWith("commit ")) return "commit complete\n";
    if (command === "rollback 1") return "load complete\n";
    if (mode !== "operational") return "";
    if (command.startsWith("set cli ")) return "";

    return `error: unknown command: ${command}\n`;
}

const prompt = () => ({ operational: "netops@qfx> ", configuration: "\n[edit]\nnetops@qfx# ", load: "" })[mode];

const fake = new FakeSshDevice(
    "netops",
    (command) => {
        const answer = answerOf(command);
        return answers.get(command) ?? answer;
    },
    { banner: "netops@qfx> ", prompt }
);

const front = createServer((socket) => {
    logins++;
    if (resets > 0) {
        resets--;
        socket.resetAndDestroy();
        return;
    }

    const upstream = connect(fakePort, "127.0.0.1");
    socket.pipe(upstream).pipe(socket);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
});

const loginPauseMs = Ssh.loginPauseMs;
const TEST_PAUSE_MS = 10;
const ECHO_DELAY_MS = 5;
const CONSOLE_TIMEOUT_MS = 30_000;

const plan: Plan = { steps: [{ title: "interfaces", show: [], send: ["set interfaces xe-0/0/1 description Uplink"] }], problems: [] };
const options = { secrets: false, rollback: 10 };

let device: Device;
let fakePort = 0;

const SHORT_WAIT_MS = 50;
const WAITS = [
    [ConsoleShell, "SETTLE"],
    [Junos, "SETTLE_MS"],
    [Junos, "BANNER_SETTLE_MS"],
] as const;
const usualWaits = WAITS.map(([owner, name]) => [owner, name, Reflect.get(owner, name)] as const);

beforeAll(async () => {
    for (const [owner, name] of WAITS) Reflect.set(owner, name, SHORT_WAIT_MS);
    process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    Ssh.loginPauseMs = TEST_PAUSE_MS;
    fakePort = await fake.listen();
    await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
    device = { ...aggregationSwitch, connection: { host: "127.0.0.1", port: (front.address() as AddressInfo).port, user: "netops" } };
});

afterEach(() => {
    consoleSwitch.reset();
    stopsAt = undefined;
    stopsAfter = false;
    answers.clear();
    mode = "operational";
    resets = 0;
    resetsAfterCommit = 0;
});

afterAll(() => {
    for (const [owner, name, wait] of usualWaits) Reflect.set(owner, name, wait);
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    Ssh.loginPauseMs = loginPauseMs;
    front.close();
    fake.close();
});

test("a read through SSH checks the version, ignores the lines that the device adds, and gives an empty plan", async () => {
    const current = await platform.read(device, [device]);

    expect(fake.commands).toEqual(["show version | match Junos:", "show configuration | display set | no-more"]);
    expect(current).not.toContain("set version");
    expect(platform.plan(platform.render(device), current, { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("Circuit rejects a device with an incorrect Junos release before it reads the config", async () => {
    version = "18.4R2";
    const count = fake.commands.length;

    await expect(platform.read(device, [device])).rejects.toThrow("runs Junos 18.4R2, but this adapter renders for Junos 21");
    expect(fake.commands.slice(count)).toEqual(["show version | match Junos:"]);

    version = "21.4R3-S1.6";
});

test("if the switch resets the login after the commit, Circuit tries again and makes the commit permanent", async () => {
    resetsAfterCommit = 1;
    const count = fake.shellLines.length;
    logins = 0;

    await platform.apply(device, [device], plan, options);

    const typed = fake.shellLines.slice(count);
    expect(typed).toContain("commit comment circuit-confirmed");
    expect(typed).not.toContain("rollback 1");
    expect(logins).toBe(3);
});

test("if the switch resets each login after the commit, the commit rolls back", async () => {
    resetsAfterCommit = Ssh.LOGIN_TRIES;
    const count = fake.shellLines.length;
    logins = 0;

    await expect(platform.apply(device, [device], plan, options)).rejects.toThrow(
        new RegExp(
            `A new login failed \\(\\w+ (ECONNRESET|EPIPE), on all ${Ssh.LOGIN_TRIES} tries\\)\\. The device restores the previous configuration`
        )
    );

    const typed = fake.shellLines.slice(count);
    expect(typed).toContain("rollback 1");
    expect(typed).toContain("commit comment circuit-restore");
    expect(typed).not.toContain("commit comment circuit-confirmed");
    expect(logins).toBe(1 + Ssh.LOGIN_TRIES);
});

test("if the switch resets the first login of a command, Circuit tries again", async () => {
    Ssh.loggedIn.clear();
    resets = 1;
    logins = 0;

    await platform.read(device, [device]);

    expect(logins).toBe(2);
});

test("if the switch rejects the first login, Circuit does not try again, because the device can lock the account", async () => {
    Ssh.loggedIn.clear();
    process.env.EXAMPLE_NETOPS_PASSWORD = "wrong";
    logins = 0;

    try {
        await expect(platform.read(device, [device])).rejects.toThrow("The device accepts password. Check the password");
    } finally {
        process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    }
    expect(logins).toBe(1);
});

test("Circuit rejects a device that does not show its Junos release", async () => {
    answers.set("show version | match Junos:", "\n");

    await expect(platform.read(device, [device])).rejects.toThrow("did not show its Junos release");
});

const FAILED_ANSWERS = {
    "configure exclusive": ["error: configuration database locked by: netops", "Circuit cannot lock the candidate"],
    "\u0004": ["terminal:1:(32) syntax error: xe-0/0/1", "The device rejected the plan, and Circuit applied no change"],
    "commit check": ["error: configuration check-out failed", "The commit check failed, and Circuit applied no change"],
    "commit confirmed 10 comment circuit": ["error: commit failed", "The commit failed, and Circuit applied no change"],
    "commit comment circuit-confirmed": ["error: commit failed", "Circuit logged in again, but the last commit failed"],
} as const;

for (const [command, [answer, message]] of Object.entries(FAILED_ANSWERS)) {
    test(`an apply gives the error "${message}"`, async () => {
        answers.set(command, `${answer}\n`);
        const applying = platform.apply(device, [device], plan, options);

        await expect(applying).rejects.toThrow(message);
        await expect(applying).rejects.toThrow(answer);
    });
}

test("if the device rejects a plan, Circuit discards the candidate and does not commit", async () => {
    answers.set("commit check", "error: configuration check-out failed\n");
    const count = fake.shellLines.length;

    await expect(platform.apply(device, [device], plan, options)).rejects.toThrow();

    const typed = fake.shellLines.slice(count);
    expect(typed.slice(-2)).toEqual(["rollback 0", "exit configuration-mode"]);
    expect(typed.filter((line) => /^commit (?!check)/.test(line))).toEqual([]);
});

test("a warning of the load does not stop the apply", async () => {
    answers.set("\u0004", "terminal:1:(9) warning: statement not found\nload complete\n");
    const count = fake.shellLines.length;

    await platform.apply(device, [device], plan, options);

    expect(fake.shellLines.slice(count)).toContain("commit comment circuit-confirmed");
});

test("Circuit sends `activate` lines, then deletions, then settings, and deletes a redacted name by the names on the device", async () => {
    answers.set(
        "show snmp | display set",
        "set snmp community first authorization read-only\nset snmp community second\nset snmp contact noc\n"
    );
    const send = ["set snmp community third", "delete snmp community <redacted>", "activate snmp"];
    const count = fake.shellLines.length;

    await platform.apply(device, [device], { steps: [{ title: "snmp", show: [], send }], problems: [] }, options);

    const typed = fake.shellLines.slice(count);
    const from = typed.indexOf("load set terminal") + 1;
    expect(typed.slice(from, typed.indexOf("\u0004"))).toEqual([
        "activate snmp",
        "delete snmp community first",
        "delete snmp community second",
        "set snmp community third",
    ]);
});

test(
    "on a console, Circuit sends each statement after the echo of the statement before it",
    async () => {
        const emitter = new EventEmitter();
        const typed: string[] = [];
        let waiting = 0;
        let mostWaiting = 0;
        const channel = {
            write(data: string) {
                const line = data.replace(/\n$/, "");
                typed.push(line);
                waiting++;
                mostWaiting = Math.max(mostWaiting, waiting);
                setTimeout(() => {
                    waiting--;
                    emitter.emit("data", Buffer.from(`${line}\r\n${line ? answerOf(line) : ""}${prompt()}`));
                }, ECHO_DELAY_MS);
                return true;
            },
            on: emitter.on.bind(emitter),
            removeListener: emitter.removeListener.bind(emitter),
        };
        const opening = spyOn(SerialConsole, "open").mockResolvedValue({ channel, close: async () => {} } as never);
        const login = spyOn(SerialConsole, "login").mockResolvedValue(undefined);
        const send = ["set system host-name lab-switch", "set interfaces xe-0/0/1 description Uplink", "set protocols lldp"];

        try {
            await platform.apply(
                { ...device, connection: { ...device.connection, console: { port: "/dev/ttyUSB0", baud: 9600 } } },
                [device],
                { steps: [{ title: "system", show: [], send }], problems: [] },
                { ...options, console: true }
            );
            expect(login).toHaveBeenCalledTimes(2);
        } finally {
            opening.mockRestore();
            login.mockRestore();
        }

        expect(typed).toContain("commit comment circuit-confirmed");
        expect(typed.filter((line) => line.startsWith("set ") && !line.startsWith("set cli "))).toEqual(send);
        expect(mostWaiting).toBe(1);
    },
    CONSOLE_TIMEOUT_MS
);

let stopsAt: string | undefined;
let stopsAfter = false;

const consoleSwitch = new FakeConsole((line) => {
    if (line === stopsAt) stopsAfter = true;
    if (stopsAfter) throw new Error("the console relay stopped");
    const answer = line ? answerOf(line) : "";
    return answers.get(line) ?? answer;
}, prompt);

async function onConsole(work: (target: Device) => Promise<void>): Promise<void> {
    consoleSwitch.connect();
    try {
        await work({ ...device, connection: { ...device.connection, console: FakeConsole.PORT } });
    } finally {
        consoleSwitch.disconnect();
    }
}

test(
    "a read on a console gives the config without the echo and the prompt, and then logs out",
    () =>
        onConsole(async (target) => {
            const current = await platform.read(target, [target], { console: true });

            expect(platform.plan(platform.render(device), current, options).steps).toEqual([]);
            expect(current.split("\n").filter((line) => line && !line.startsWith("set "))).toEqual([]);
            expect(consoleSwitch.commands.slice(-3)).toEqual([
                "show version | match Junos:",
                "show configuration | display set | no-more",
                "exit",
            ]);
            expect(consoleSwitch.closed).toBe(1);
        }),
    CONSOLE_TIMEOUT_MS
);

test(
    "a device that gives no statement through SSH or on its console is an error, not an empty config",
    async () => {
        answers.set("show configuration | display set | no-more", "\n");
        await expect(platform.read(device, [device])).rejects.toThrow("example-aggregation-switch gave no configuration.");

        await onConsole(async (target) => {
            await expect(platform.read(target, [target], { console: true })).rejects.toThrow(
                "example-aggregation-switch gave no configuration."
            );
            expect(consoleSwitch.closed).toBe(1);
        });
    },
    CONSOLE_TIMEOUT_MS
);

test(
    "a session on a console gives the answer of each command, and logs out when it closes",
    () =>
        onConsole(async (target) => {
            answers.set("show system uptime", "Current time: 2026-12-20 02:22:10 UTC\n");
            const session = await platform.session(target, { console: true });

            expect(await session.run("show system uptime")).toBe("Current time: 2026-12-20 02:22:10 UTC");
            expect(consoleSwitch.closed).toBe(0);

            session.close();
            expect(consoleSwitch.commands.at(-1)).toBe("exit");
            expect(consoleSwitch.closed).toBe(1);
        }),
    CONSOLE_TIMEOUT_MS
);

test("a rejected login on a console closes the line, and Circuit sends no command", () =>
    onConsole(async (target) => {
        consoleSwitch.logins = ["rejected"];

        await expect(platform.read(target, [target], { console: true })).rejects.toThrow("the console rejected the login of netops");
        expect(consoleSwitch.commands).toEqual([]);
        expect(consoleSwitch.closed).toBe(1);
    }));

test(
    "if the console stops while Circuit discards a rejected plan, the error is the answer of the device",
    () =>
        onConsole(async (target) => {
            answers.set("commit check", "error: configuration check-out failed\n");
            stopsAt = "rollback 0";

            await expect(platform.apply(target, [target], plan, { ...options, console: true })).rejects.toThrow(
                "error: configuration check-out failed"
            );
            expect(consoleSwitch.commands.slice(-2)).toEqual(["rollback 0", "exit configuration-mode"]);
            expect(consoleSwitch.closed).toBe(1);
        }),
    CONSOLE_TIMEOUT_MS
);

test(
    "if the console stops after a failed login, the error tells that the device restores the previous configuration",
    () =>
        onConsole(async (target) => {
            consoleSwitch.logins = ["accepted", "rejected"];
            stopsAt = "rollback 1";

            await expect(platform.apply(target, [target], plan, { ...options, console: true })).rejects.toThrow(
                "A new login failed (the console rejected the login of netops). The device restores the previous configuration in a maximum of 10 minutes."
            );
            expect(consoleSwitch.commands.slice(-3)).toEqual(["rollback 1", "commit comment circuit-restore", "exit configuration-mode"]);
        }),
    CONSOLE_TIMEOUT_MS
);
