import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Server } from "ssh2";
import type { ServerChannel } from "ssh2";
import { ConsoleShell, SerialConsole } from "../../src/transport/console";
import type { ConsoleDialect } from "../../src/transport/console";
import type { Jump } from "../../src/model";
import { FakeSshDevice } from "../platforms/fake-ssh";

const SETTLE_MS = 40;

const DIALECT: ConsoleDialect = {
    login: /login:\s*$/i,
    password: /password:\s*$/i,
    prompt: /[#>]\s*$/,
    logout: "exit",
    others: [[/--More--\s*$/, " "]],
};

function consoleOf(answers: Record<string, readonly string[]>) {
    const emitter = new EventEmitter();
    const written: string[] = [];

    return {
        written,
        emitter,
        channel: {
            write(data: string) {
                written.push(data);
                (answers[data] ?? []).forEach((chunk, index) =>
                    setTimeout(() => emitter.emit("data", Buffer.from(chunk)), 5 * (index + 1))
                );
                return true;
            },
            on: (event: string, listener: (chunk: Buffer) => void) => emitter.on(event, listener),
            removeListener: (event: string, listener: (chunk: Buffer) => void) => emitter.removeListener(event, listener),
        },
    };
}

test("the read does not stop at a line of the output that agrees with the prompt pattern", async () => {
    const { channel } = consoleOf({ "show\n": ["show\r\nport #", " 1 up\r\n", "switch#"] });

    expect(await new ConsoleShell(channel, DIALECT, SETTLE_MS).run("show")).toBe("port # 1 up");
});

test("the output does not contain a prompt that comes before the echo of the command", async () => {
    const { channel } = consoleOf({ "show\n": ["switch#\r\nswitch#show\r\nport 1 up\r\nswitch#"] });

    expect(await new ConsoleShell(channel, DIALECT, SETTLE_MS).run("show")).toBe("port 1 up");
});

test("Circuit replies to a page stop without a new line, and removes its text from the output", async () => {
    const { channel, written } = consoleOf({ "show\n": ["show\r\nport 1 up\r\n--More-- "], " ": ["port 2 up\r\nswitch#"] });

    expect(await new ConsoleShell(channel, DIALECT, SETTLE_MS).run("show")).toBe("port 1 up\nport 2 up");
    expect(written).toEqual(["show\n", " "]);
});

test("the login sends the name only after the console stops its output", async () => {
    const { channel, written, emitter } = consoleOf({
        "\n": ["\r\nlogin: "],
        "operator\n": ["\r\nPassword: "],
        "lab-pass\n": ["\r\nswitch#"],
    });
    const second = setTimeout(() => {
        written.push("second prompt");
        emitter.emit("data", Buffer.from("\r\nlogin: "));
    }, 1400);

    await SerialConsole.login(channel, DIALECT, "operator", "lab-pass");
    clearTimeout(second);
    expect(written).toEqual(["\n", "second prompt", "operator\n", "lab-pass\n"]);
}, 20_000);

test("when a different session uses the console, Circuit tries again, and then gives an error", async () => {
    const pause = Reflect.get(SerialConsole, "BUSY_RETRY_MS");
    const opening = spyOn(SerialConsole as unknown as { openHere: () => Promise<never> }, "openHere").mockImplementation(() =>
        Promise.reject(new Error("the console relay stopped: busy: a different session uses /dev/ttyUSB0"))
    );
    Object.assign(SerialConsole, { BUSY_RETRY_MS: 1 });

    try {
        const port = process.platform === "win32" ? "COM3" : "/dev/ttyUSB0";
        await expect(SerialConsole.open({ port, baud: 9600 }, 3)).rejects.toThrow("busy: a different session uses /dev/ttyUSB0");
        expect(opening).toHaveBeenCalledTimes(3);
    } finally {
        Object.assign(SerialConsole, { BUSY_RETRY_MS: pause });
        opening.mockRestore();
    }
});

const withWaits = async (waits: Record<string, number>, work: () => Promise<void>) => {
    const before = Object.fromEntries(Object.keys(waits).map((name) => [name, Reflect.get(SerialConsole, name)]));
    Object.assign(SerialConsole, waits);
    try {
        await work();
    } finally {
        Object.assign(SerialConsole, before);
    }
};
const QUICK = { SILENCE_MS: 20, LOGIN_SILENCE_MS: 20 };

test("when a console does not reply, the error gives the last text of the console", async () => {
    const { channel } = consoleOf({ "\n": ["\r\nBoot loader"] });

    await expect(SerialConsole.expect(channel, "\n", [/login:/], 50)).rejects.toThrow("the console did not reply: \nBoot loader");
});

test("a console that is at its password prompt goes back to its login prompt first", () =>
    withWaits(QUICK, async () => {
        const prompts = ["\r\nPassword: ", "\r\nlogin: "];
        const { channel, written, emitter } = consoleOf({ "operator\n": ["\r\nPassword: "], "lab-pass\n": ["\r\nswitch#"] });
        const write = channel.write.bind(channel);
        channel.write = (data: string) => {
            if (data === "\n") setTimeout(() => emitter.emit("data", Buffer.from(prompts.shift()!)), 1);
            return write(data);
        };

        await SerialConsole.login(channel, DIALECT, "operator", "lab-pass");
        expect(written).toEqual(["\n", "\n", "operator\n", "lab-pass\n"]);
    }));

test("a console that shows no login prompt, or no password prompt after the name, gives an error", () =>
    withWaits(QUICK, async () => {
        const busy = consoleOf({ "\n": ["\r\nswitch#"], "exit\n": ["\r\nswitch#"] });
        await expect(SerialConsole.login(busy.channel, DIALECT, "operator", "lab-pass")).rejects.toThrow(
            "the console did not show a login prompt"
        );
        expect(busy.written.filter((line) => line === "exit\n")).toHaveLength(10);

        const named = consoleOf({ "\n": ["\r\nlogin: "], "operator\n": ["\r\nlogin: "] });
        await expect(SerialConsole.login(named.channel, DIALECT, "operator", "lab-pass")).rejects.toThrow(
            "the console did not show a password prompt"
        );
    }));

test("a console that continues to show questions after the login gives an error", () =>
    withWaits(QUICK, async () => {
        const { channel, written } = consoleOf({
            "\n": ["\r\nlogin: "],
            "operator\n": ["\r\nPassword: "],
            "lab-pass\n": ["\r\n--More-- "],
            " ": ["\r\n--More-- "],
        });

        await expect(SerialConsole.login(channel, DIALECT, "operator", "lab-pass")).rejects.toThrow(
            "the console continued to show questions after the login"
        );
        expect(written.filter((line) => line === " ")).toHaveLength(5);
    }));

test("the logout of a shell sends the logout command of the platform", () => {
    const { channel, written } = consoleOf({});
    new ConsoleShell(channel, DIALECT).logout();

    expect(written).toEqual(["exit\n"]);
});

test("a console needs the path of its port and a line speed", async () => {
    const jump = { host: "192.0.2.1", user: "netops", password: { secret: "CONSOLE_JUMP_PASSWORD" } };

    await expect(SerialConsole.open({ port: "ttyUSB0; reboot", baud: 9600, jump })).rejects.toThrow(
        "console port ttyUSB0; reboot is not a path in /dev"
    );
    await expect(SerialConsole.open({ port: "/dev/ttyUSB0", baud: 0, jump })).rejects.toThrow("console baud 0 is not a line speed");
});

test("the list of console cables has only the USB adapters of Linux and macOS", () => {
    const names = ["tty", "ttyUSB1", "ttyUSB0", "ttyACM0", "ttyS0", "cu.usbserial-10", "cu.SLAB_USBtoUART", "cu.Bluetooth-Incoming-Port"];
    expect(SerialConsole.usbPorts(names)).toEqual(
        ["cu.SLAB_USBtoUART", "cu.usbserial-10", "ttyACM0", "ttyUSB0", "ttyUSB1"].map((name) => `/dev/${name}`)
    );
});

const SWITCH = `import os, pty, sys
main, port = pty.openpty()
print(os.ttyname(port))
sys.stdout.flush()
while True:
    os.write(main, os.read(main, 1024).replace(b"\\r", b" from the switch"))
`;

describe.skipIf(process.platform === "win32")("a serial port on this computer", () => {
    let device: ChildProcess;
    let port = "";

    beforeAll(async () => {
        device = spawn("python3", ["-c", SWITCH], { stdio: ["ignore", "pipe", "ignore"] });
        port = await new Promise<string>((done) => device.stdout!.once("data", (chunk: Buffer) => done(chunk.toString().trim())));
    });
    afterAll(() => void device.kill());

    test("the relay sends each line with a carriage return and gives the output, and only one session uses the port", () =>
        withWaits(QUICK, async () => {
            const session = await SerialConsole.open({ port, baud: 9600 });
            const reply = await SerialConsole.expect(session.channel, "show version\n", [/switch$/]);
            expect(reply.text).toBe("show version from the switch");

            await expect(SerialConsole.open({ port, baud: 9600 }, 1)).rejects.toThrow(`busy: a different session uses ${port}`);

            const closed = new Promise((done) => session.channel.on("close", done));
            await session.close();
            await closed;
            const again = await SerialConsole.open({ port, baud: 9600 }, 1);
            await again.close();
        }));

    test("a missing port gives the error of the relay", async () => {
        await expect(SerialConsole.open({ port: "/dev/no-such-port", baud: 9600 })).rejects.toThrow(
            /^the console relay stopped: [^]*No such file or directory/
        );
    });
});

describe("a serial port on a jump host", () => {
    const folder = mkdtempSync(join(tmpdir(), "circuit-jump-"));
    const path = process.env.PATH;
    const key = Reflect.get(FakeSshDevice, "HOST_KEY") as string;
    const commands: string[] = [];
    let relay: (stream: ServerChannel) => void = () => {};
    const clients = new Set<object>();
    let server: Server;
    let jump: Jump;

    beforeAll(async () => {
        process.env.CONSOLE_JUMP_PASSWORD = FakeSshDevice.PASSWORD;
        server = new Server({ hostKeys: [key] }, (client) => {
            clients.add(client);
            client.on("authentication", (context) => {
                if (context.method === "password" && context.password === FakeSshDevice.PASSWORD) context.accept();
                else context.reject(["password"]);
            });
            client.on("session", (accept) => {
                accept().on("exec", (acceptExec, _reject, info) => {
                    commands.push(info.command);
                    const stream = acceptExec();
                    if (info.command.startsWith("python3 ")) return relay(stream);
                    stream.exit(0);
                    stream.end();
                });
            });
            client.on("close", () => clients.delete(client));
            client.on("error", () => {});
        });
        await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
        const { port } = server.address() as AddressInfo;
        jump = { host: "127.0.0.1", port, user: "netops", password: { secret: "CONSOLE_JUMP_PASSWORD" } };
    });

    afterAll(() => {
        delete process.env.CONSOLE_JUMP_PASSWORD;
        process.env.PATH = path;
        server.close();
        rmSync(folder, { recursive: true, force: true });
    });

    const works = (stream: ServerChannel) => {
        stream.stderr.write("ready\n");
        stream.on("data", (chunk: Buffer) => stream.write(`${chunk.toString().replace("\r", "")} from the switch`));
    };
    const disconnected = async () => {
        while (clients.size) await new Promise((done) => setTimeout(done, 5));
    };

    test("Circuit writes the relay to the jump host, opens the port through it, and disconnects at the end", () =>
        withWaits(QUICK, async () => {
            relay = works;
            commands.length = 0;
            const session = await SerialConsole.open({ port: "/dev/ttyUSB0", baud: 9600, jump });

            expect(commands[0]).toMatch(/^sh -c 'printf %s [\w+/=]+ \| base64 -d > \/tmp\/circuit-console\.py'$/);
            expect(commands[1]).toBe("python3 /tmp/circuit-console.py /dev/ttyUSB0 9600");
            expect((await SerialConsole.expect(session.channel, "show version\n", [/switch$/])).text).toBe("show version from the switch");

            await session.close();
            await disconnected();
        }));

    test("when the relay stops or does not start, the error gives its text, and Circuit disconnects from the jump host", () =>
        withWaits({ RELAY_TIMEOUT_MS: 200 }, async () => {
            relay = (stream) => {
                stream.stderr.write("sh: python3: not found\n");
                stream.exit(127);
                stream.end();
            };
            const open = () => SerialConsole.open({ port: "/dev/ttyUSB0", baud: 9600, jump });
            await expect(open()).rejects.toThrow("the console relay stopped: sh: python3: not found");

            relay = (stream) => void stream.stderr.write("Python starts");
            await expect(open()).rejects.toThrow("the console relay did not start: Python starts");
            await disconnected();
        }));

    test.skipIf(process.platform === "win32")(
        "a jump host behind Cloudflare Access gets its connection from the program of Cloudflare",
        () =>
            withWaits(QUICK, async () => {
                relay = works;
                const program = join(folder, "cloudflared");
                const tunnel = `const s = require("node:net").connect(${jump.port}, "127.0.0.1"); process.stdin.pipe(s).pipe(process.stdout);`;
                writeFileSync(program, `#!/bin/sh\necho "$@" > "${folder}/arguments"\nexec "${process.execPath}" -e '${tunnel}'\n`);
                chmodSync(program, 0o755);
                process.env.PATH = `${folder}${delimiter}${path}`;

                const session = await SerialConsole.open({ port: "/dev/ttyUSB0", baud: 9600, jump: { ...jump, cloudflared: true } });
                expect((await SerialConsole.expect(session.channel, "show\n", [/switch$/])).text).toBe("show from the switch");
                expect(readFileSync(join(folder, "arguments"), "utf8")).toBe("access ssh --hostname 127.0.0.1\n");
                await session.close();
                await disconnected();
            })
    );

    test("if the program of Cloudflare is missing, the error gives its name", async () => {
        process.env.PATH = join(folder, "empty");
        try {
            await expect(SerialConsole.open({ port: "/dev/ttyUSB0", baud: 9600, jump: { ...jump, cloudflared: true } })).rejects.toThrow(
                "cloudflared did not start: "
            );
        } finally {
            process.env.PATH = path;
        }
    });
});
