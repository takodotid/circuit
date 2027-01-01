import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { Duplex } from "node:stream";
import { Client } from "ssh2";
import type { ClientChannel } from "ssh2";
import { Secrets } from "../core/secrets";
import type { Console, Device, Jump } from "../model";
import { Ssh } from "./ssh";

export type ConsoleSession = { channel: ClientChannel; close: () => Promise<void> };

export type ConsoleDialect = {
    login: RegExp;
    password: RegExp;
    prompt: RegExp;
    logout: string;
    others?: readonly (readonly [RegExp, string])[];
    user?: (user: string) => string;
    refused?: RegExp;
};

type Channel = Pick<ClientChannel, "write"> & {
    on(event: "data", listener: (chunk: Buffer) => void): unknown;
    removeListener(event: "data", listener: (chunk: Buffer) => void): unknown;
};

export class SerialConsole {
    private static readonly RELAY_PATH = "/tmp/circuit-console.py";

    private static readonly RELAY_TIMEOUT_MS = 30_000;
    private static readonly BUSY_RETRY_MS = 5000;
    private static readonly KILL_AFTER_MS = 2000;

    private static readonly SILENCE_MS = 1000;
    private static readonly LOGIN_SILENCE_MS = 800;
    private static readonly SILENCE_LIMIT_MS = 5000;

    private static readonly PASSWORD_TIMEOUT_MS = 60_000;
    private static readonly LOGIN_STEPS = 10;
    private static readonly LOGIN_QUESTIONS = 5;
    private static readonly ERROR_TAIL_CHARS = 200;

    private static readonly RELAY = `import fcntl, os, select, sys, termios

port, baud = sys.argv[1], int(sys.argv[2])
fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)

try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    sys.stderr.write("busy: a different session uses " + port + "\\n")
    sys.exit(3)

attrs = termios.tcgetattr(fd)
attrs[0] = attrs[1] = attrs[3] = 0
attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
attrs[4] = attrs[5] = getattr(termios, "B%d" % baud)
termios.tcsetattr(fd, termios.TCSANOW, attrs)
termios.tcflush(fd, termios.TCIOFLUSH)

sys.stderr.write("ready\\n")
sys.stderr.flush()

while True:
    ready, _, _ = select.select([0, fd], [], [])

    if 0 in ready:
        data = os.read(0, 4096)
        if not data:
            break
        while data:
            try:
                data = data[os.write(fd, data):]
            except BlockingIOError:
                select.select([], [fd], [])

    if fd in ready:
        try:
            data = os.read(fd, 4096)
        except BlockingIOError:
            continue
        if data:
            os.write(1, data)
`;

    private static readonly WINDOWS_RELAY = `
$port = New-Object System.IO.Ports.SerialPort $env:CIRCUIT_PORT, ([int]$env:CIRCUIT_BAUD), 'None', 8, 'One'
try { $port.Open() } catch [System.UnauthorizedAccessException] { [Console]::Error.WriteLine("busy: a different program uses " + $env:CIRCUIT_PORT); exit 3 } catch { [Console]::Error.WriteLine("cannot open " + $env:CIRCUIT_PORT + ": " + $_.Exception.Message); exit 2 }
[Console]::Error.WriteLine("ready")
$in = [Console]::OpenStandardInput()
$out = [Console]::OpenStandardOutput()
$buffer = New-Object byte[] 4096
$reading = $in.ReadAsync($buffer, 0, $buffer.Length)
while ($true) {
    if ($reading.IsCompleted) {
        if ($reading.Result -le 0) { break }
        $port.Write($buffer, 0, $reading.Result)
        $reading = $in.ReadAsync($buffer, 0, $buffer.Length)
    }
    $waiting = $port.BytesToRead
    if ($waiting -gt 0) {
        $data = New-Object byte[] $waiting
        $got = $port.Read($data, 0, $waiting)
        $out.Write($data, 0, $got)
        $out.Flush()
    } else {
        Start-Sleep -Milliseconds 10
    }
}
$port.Close()
`;

    private static readonly PORT = /^\/dev\/[\w./:+-]+$/;
    private static readonly WINDOWS_PORT = /^COM\d+$/i;
    private static readonly USB_PORT = /^(?:tty(?:USB|ACM)\d+|cu\..*usb.*)$/i;

    static readonly NO_REPLY = "the console did not reply";

    private static readonly ESCAPES = /\u001b(?:\[[0-9;?]*[A-Za-z]|[()][A-Z0-9]|[=>78c])/g;

    private static connectJump(jump: Jump): Promise<Client> {
        return new Promise((done, fail) => {
            const port = jump.port ?? Ssh.PORT;
            const hostKey = Ssh.hostKey(jump.host, port);
            const client = new Client();
            const login = {
                username: jump.user,
                password: Secrets.reveal(jump.password),
                readyTimeout: Ssh.READY_TIMEOUT_MS,
                ...hostKey.options,
            };

            client
                .on("handshake", hostKey.signed)
                .on("ready", () => done(client))
                .on("error", (error) => fail(hostKey.explain(error)));

            if (!jump.cloudflared) {
                client.connect({ ...login, host: jump.host, port });
                return;
            }

            const tunnel = spawn("cloudflared", ["access", "ssh", "--hostname", jump.host], { stdio: ["pipe", "pipe", "ignore"] });
            tunnel.on("error", (error) => fail(new Error(`cloudflared did not start: ${error.message}`)));
            client.on("close", () => tunnel.kill());

            client.connect({ ...login, sock: Duplex.from({ readable: tunnel.stdout, writable: tunnel.stdin }) });
        });
    }

    static portProblem(port: string, windows = process.platform === "win32"): string | undefined {
        if ((windows ? SerialConsole.WINDOWS_PORT : SerialConsole.PORT).test(port)) return undefined;
        return `console port ${port} is not ${windows ? "a COM port" : "a path in /dev"}`;
    }

    /** These are the names that Linux and macOS give to a USB adapter. */
    static usbPorts(names: readonly string[] = existsSync("/dev") ? readdirSync("/dev") : []): string[] {
        return names
            .filter((name) => SerialConsole.USB_PORT.test(name))
            .toSorted()
            .map((name) => `/dev/${name}`);
    }

    static explain(error: unknown, port: string): string {
        const { message } = error as Error;
        return message.startsWith("busy:") ? `a different program uses ${port}. Close that program, and then try again.` : message;
    }

    static async open(console: Console, attempts = 5): Promise<ConsoleSession> {
        const problem = SerialConsole.portProblem(console.port, !console.jump && process.platform === "win32");
        if (problem) throw new Error(problem);
        if (!Number.isInteger(console.baud) || console.baud <= 0) throw new Error(`console baud ${console.baud} is not a line speed`);

        for (let attempt = 1; ; attempt++) {
            try {
                return await (console.jump ? SerialConsole.openOnJump(console, console.jump) : SerialConsole.openHere(console));
            } catch (error) {
                const busy = /busy: .*/.exec((error as Error).message);
                if (busy && attempt >= attempts) throw new Error(busy[0], { cause: error });
                if (!busy) throw error;
                await new Promise((done) => setTimeout(done, SerialConsole.BUSY_RETRY_MS));
            }
        }
    }

    private static async openOnJump(console: Console, jump: Jump): Promise<ConsoleSession> {
        const client = await SerialConsole.connectJump(jump);

        try {
            const encoded = Buffer.from(SerialConsole.RELAY).toString("base64");
            await Ssh.exec(
                client,
                `sh -c 'printf %s ${encoded} | base64 -d > ${SerialConsole.RELAY_PATH}'`,
                SerialConsole.RELAY_TIMEOUT_MS
            );

            const channel = await new Promise<ClientChannel>((done, fail) => {
                client.exec(`python3 ${SerialConsole.RELAY_PATH} ${console.port} ${console.baud}`, (error, stream) =>
                    error ? fail(error) : done(stream)
                );
            });

            await SerialConsole.relayReady(channel);

            return {
                channel: SerialConsole.asTerminal(channel),
                close: () =>
                    SerialConsole.quiet(channel, SerialConsole.SILENCE_MS).then(() => {
                        channel.end();
                        client.end();
                    }),
            };
        } catch (error) {
            client.end();
            throw error;
        }
    }

    private static async openHere(console: Console): Promise<ConsoleSession> {
        const child =
            process.platform === "win32"
                ? spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", SerialConsole.WINDOWS_RELAY], {
                      env: { ...process.env, CIRCUIT_PORT: console.port, CIRCUIT_BAUD: String(console.baud) },
                  })
                : spawn("python3", ["-c", SerialConsole.RELAY, console.port, String(console.baud)]);

        const channel = Object.assign(new EventEmitter(), {
            stderr: child.stderr,
            write: (data: string | Buffer) => child.stdin.write(data),
            end: () => child.stdin.end(),
        });
        child.stdout.on("data", (chunk: Buffer) => channel.emit("data", chunk));
        child.on("close", () => channel.emit("close"));
        child.on("error", (error) => channel.emit("close", error));

        const asChannel = channel as unknown as ClientChannel;

        try {
            await SerialConsole.relayReady(asChannel);
        } catch (error) {
            child.kill();
            throw error;
        }

        return {
            channel: SerialConsole.asTerminal(asChannel),
            close: () =>
                SerialConsole.quiet(asChannel, SerialConsole.SILENCE_MS).then(() => {
                    channel.end();
                    setTimeout(() => child.kill(), SerialConsole.KILL_AFTER_MS).unref();
                }),
        };
    }

    private static drain(channel: ClientChannel): void {
        channel.on("data", () => {});
    }

    private static relayReady(channel: ClientChannel): Promise<void> {
        return new Promise((done, fail) => {
            let said = "";
            const limit = setTimeout(
                () => fail(new Error(`the console relay did not start: ${said.trim()}`)),
                SerialConsole.RELAY_TIMEOUT_MS
            );

            channel.stderr.on("data", (chunk: Buffer) => {
                said += chunk.toString("utf8");
                if (said.includes("ready")) {
                    clearTimeout(limit);
                    done();
                }
            });
            channel.on("close", () => {
                clearTimeout(limit);
                fail(new Error(`the console relay stopped: ${said.trim() || "no cause given"}`));
            });
            SerialConsole.drain(channel);
        });
    }

    private static asTerminal(channel: ClientChannel): ClientChannel {
        const write = channel.write.bind(channel);
        channel.write = ((data: unknown, ...rest: unknown[]) =>
            write(typeof data === "string" ? data.replace(/\r?\n/g, "\r") : data, ...(rest as []))) as typeof channel.write;
        return channel;
    }

    static of(device: Device) {
        const { console, user, password } = Secrets.loginOf(device);
        if (!console) throw new Error(`${device.name}: no connection.console`);

        return { console, user, password: password() };
    }

    static plain(text: string): string {
        return text.replace(/\r/g, "").replace(SerialConsole.ESCAPES, "");
    }

    static expect(channel: Channel, write: string, patterns: readonly RegExp[], timeout = 30_000, settle = 0) {
        return new Promise<{ index: number; text: string }>((done, fail) => {
            let text = "";
            let settled: ReturnType<typeof setTimeout> | undefined;

            const stop = () => {
                clearTimeout(limit);
                clearTimeout(settled);
                channel.removeListener("data", onData);
            };

            const onData = (chunk: Buffer) => {
                text += SerialConsole.plain(chunk.toString("utf8"));
                clearTimeout(settled);

                const index = patterns.findIndex((pattern) => pattern.test(text));
                if (index === -1) return;

                const finish = () => {
                    stop();
                    done({ index, text });
                };

                if (settle) settled = setTimeout(finish, settle);
                else finish();
            };

            const limit = setTimeout(() => {
                stop();
                fail(new Error(`${SerialConsole.NO_REPLY}: ${text.slice(-SerialConsole.ERROR_TAIL_CHARS)}`));
            }, timeout);

            channel.on("data", onData);
            if (write) channel.write(write);
        });
    }

    static async login(channel: Channel, dialect: ConsoleDialect, user: string, password: string, passwordOnly = false): Promise<void> {
        const others = dialect.others ?? [];
        const states = [dialect.login, dialect.password, ...others.map(([pattern]) => pattern), dialect.prompt];

        const toward = (index: number) => {
            if (index === 1) return "\n";
            if (index < 2 + others.length) return others[index - 2]![1];
            return `${dialect.logout}\n`;
        };

        await SerialConsole.quiet(channel, SerialConsole.SILENCE_MS);

        const start = passwordOnly ? 1 : 0;

        let state = (await SerialConsole.expect(channel, "\n", states)).index;
        for (let step = 0; state !== start; step++) {
            if (passwordOnly && state === 0) throw new Error("the console shows a login prompt, but password_only is set for it");
            if (step >= SerialConsole.LOGIN_STEPS)
                throw new Error(`the console did not show a ${passwordOnly ? "password" : "login"} prompt`);
            state = (await SerialConsole.expect(channel, toward(state), states)).index;
        }

        await SerialConsole.quiet(channel, SerialConsole.SILENCE_MS);

        if (!passwordOnly) {
            const name = dialect.user ? dialect.user(user) : user;
            if ((await SerialConsole.expect(channel, `${name}\n`, [dialect.password, dialect.login, dialect.prompt])).index !== 0) {
                throw new Error("the console did not show a password prompt");
            }
        }

        const refusal = dialect.refused ? [dialect.refused] : [];
        const first = 2 + refusal.length;
        const answers = [dialect.prompt, dialect.login, ...refusal, ...others.map(([pattern]) => pattern)];

        let answer = await SerialConsole.expect(channel, `${password}\n`, answers, SerialConsole.PASSWORD_TIMEOUT_MS);
        for (let step = 0; answer.index >= first; step++) {
            if (step >= SerialConsole.LOGIN_QUESTIONS) throw new Error("the console continued to show questions after the login");
            answer = await SerialConsole.expect(channel, others[answer.index - first]![1], answers);
        }

        if (answer.index === 1) throw new Error(`the console rejected the login of ${user}`);
        if (answer.index === 2 && dialect.refused) throw new Error("the console rejected the password");

        await SerialConsole.quiet(channel, SerialConsole.LOGIN_SILENCE_MS);
    }

    private static quiet(channel: Channel, silence: number): Promise<void> {
        return new Promise((done) => {
            let timer = setTimeout(finish, silence);
            const limit = setTimeout(finish, SerialConsole.SILENCE_LIMIT_MS);

            function finish() {
                clearTimeout(timer);
                clearTimeout(limit);
                channel.removeListener("data", onData);
                done();
            }

            function onData() {
                clearTimeout(timer);
                timer = setTimeout(finish, silence);
            }

            channel.on("data", onData);
        });
    }

    static listen(channel: Channel, write: string, silence: number, limit = 300_000): Promise<string> {
        return new Promise((done) => {
            let text = "";
            let timer = setTimeout(finish, silence);
            const cap = setTimeout(finish, limit);

            function finish() {
                clearTimeout(timer);
                clearTimeout(cap);
                channel.removeListener("data", onData);
                done(text);
            }

            function onData(chunk: Buffer) {
                text += chunk.toString("utf8").replace(/\r/g, "").replace(SerialConsole.ESCAPES, "");
                clearTimeout(timer);
                timer = setTimeout(finish, silence);
            }

            channel.on("data", onData);
            if (write) channel.write(write);
        });
    }

    static afterEcho(text: string, command: string): string {
        for (let start = text.indexOf(command[0] ?? ""); start >= 0; start = text.indexOf(command[0]!, start + 1)) {
            const end = SerialConsole.echoEnd(text, command, start);
            if (end !== undefined) return text.slice(end).replace(/^\r?\n/, "");
        }

        return text;
    }

    private static echoEnd(text: string, command: string, start: number): number | undefined {
        let at = start;

        for (const character of command) {
            while (at < text.length && text[at] !== character && /[\r\n]/.test(text[at]!)) at++;
            if (text[at] !== character) return undefined;
            at++;
        }

        return at;
    }
}

/** Runs one command and reads its output to the next prompt. */
export class ConsoleShell {
    static readonly SETTLE = 1000;

    constructor(
        private readonly channel: Channel,
        private readonly dialect: ConsoleDialect,
        private readonly settle = 0,
        public prompt = ""
    ) {}

    async run(command: string, timeout = 120_000): Promise<string> {
        const pagers = (this.dialect.others ?? []).filter(([, reply]) => !reply.endsWith("\n"));
        const patterns = [this.dialect.prompt, ...pagers.map(([pattern]) => pattern)];

        let { index, text } = await SerialConsole.expect(this.channel, `${command}\n`, patterns, timeout, this.settle);
        let output = "";

        while (index > 0) {
            const [pattern, reply] = pagers[index - 1]!;
            output += text.replace(pattern, "");
            ({ index, text } = await SerialConsole.expect(this.channel, reply, patterns, timeout, this.settle));
        }
        output += text;

        const lines = SerialConsole.afterEcho(output, command).split("\n");
        this.prompt = lines.at(-1)!;
        return lines.slice(0, -1).join("\n");
    }

    logout(): void {
        this.channel.write(`${this.dialect.logout}\n`);
    }
}

export type ScriptLine = { text: string; quiet: number; onlyAfter?: string };

export class ConsoleScript {
    static readonly QUIET_MS = 1500;

    private static readonly MS_PER_SECOND = 1000;

    static parse(line: string, quiet = ConsoleScript.QUIET_MS): ScriptLine {
        let text = line;
        let onlyAfter: string | undefined;

        const condition = /^@if=(.*?)=>/s.exec(text);
        if (condition) {
            onlyAfter = condition[1]!;
            text = text.slice(condition[0].length);
        }

        const wait = /^@wait=(\d+(?:\.\d+)?):/.exec(text);
        if (wait) {
            text = text.slice(wait[0].length);
        }

        const silence = wait ? Number(wait[1]) * ConsoleScript.MS_PER_SECOND : quiet;
        return { text, quiet: silence, ...(onlyAfter === undefined ? {} : { onlyAfter }) };
    }

    static async run(
        channel: Channel,
        lines: readonly string[],
        answered: (answer: string) => void,
        quiet = ConsoleScript.QUIET_MS
    ): Promise<void> {
        let last = "";

        for (const line of lines.map((written) => ConsoleScript.parse(written, quiet))) {
            if (line.onlyAfter !== undefined && !last.trimEnd().endsWith(line.onlyAfter.trimEnd())) continue;

            last = await SerialConsole.listen(channel, `${line.text}\n`, line.quiet);
            answered(last);
        }
    }
}
