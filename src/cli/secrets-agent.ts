import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { Installation } from "../core/installation";
import { App } from "./app";

export type Held = { values: Record<string, string>; passwords: Record<string, string> };
export type Request = { op: "get" | "put" | "stop"; values?: Record<string, string>; passwords?: Record<string, string>; until?: number };
export type Answer = { ok: true; until: number } & Partial<Held>;
export type Info = { endpoint: string; token: string; until: number };

/** The process that keeps secrets in memory for the next commands, as `ssh-agent` does. */
export class SecretsAgent {
    static readonly COMMAND = "__secrets-agent";

    static readonly LONGEST_MINUTES = 1440;

    private static readonly MAX_REQUEST_BYTES = 1_048_576;

    private static readonly MINUTE_MS = 60_000;

    private static readonly OWNER_ONLY_MODE = 0o600;

    private static readonly ANSWER_TIMEOUT_MS = 2000;

    private static readonly START_POLL_MS = 100;
    private static readonly START_TRIES = 50;

    private static readonly ID_BYTES = 8;
    private static readonly TOKEN_BYTES = 32;

    private static readonly ENVIRONMENT_WITHOUT_SECRETS = [
        "PATH",
        "Path",
        "SystemRoot",
        "SYSTEMROOT",
        "windir",
        "TEMP",
        "TMP",
        "HOME",
        "USERPROFILE",
        "CIRCUIT_HOME",
    ];

    static infoPath(): string {
        return join(Installation.home(), "secrets-agent.json");
    }

    private static info(): Info | undefined {
        try {
            const info = JSON.parse(readFileSync(SecretsAgent.infoPath(), "utf8")) as Info;
            return info.until > Date.now() ? info : undefined;
        } catch {
            return undefined;
        }
    }

    static ask(request: Request): Promise<Answer | undefined> {
        const info = SecretsAgent.info();
        if (!info) return Promise.resolve(undefined);

        return new Promise((done) => {
            let answer = "";
            const socket = connect(info.endpoint).setEncoding("utf8");
            const finish = (value?: Answer) => {
                clearTimeout(timer);
                socket.destroy();
                done(value);
            };
            const timer = setTimeout(() => finish(), SecretsAgent.ANSWER_TIMEOUT_MS);

            socket.on("connect", () => socket.write(`${JSON.stringify({ ...request, token: info.token })}\n`));
            socket.on("data", (chunk) => {
                answer += chunk;
                const end = answer.indexOf("\n");
                if (end === -1) return;
                try {
                    const parsed = JSON.parse(answer.slice(0, end)) as Answer;
                    finish(parsed.ok ? parsed : undefined);
                } catch {
                    finish();
                }
            });
            socket.on("error", () => finish());
            socket.on("close", () => finish());
        });
    }

    static async start(until: number): Promise<boolean> {
        const home = Installation.home();
        mkdirSync(home, { recursive: true });

        const id = randomBytes(SecretsAgent.ID_BYTES).toString("hex");
        const config = {
            endpoint: process.platform === "win32" ? `\\\\.\\pipe\\circuit-secrets-${id}` : join(home, `secrets-${id}.sock`),
            token: randomBytes(SecretsAgent.TOKEN_BYTES).toString("base64url"),
            until: SecretsAgent.limit(until),
        };

        const environment = Object.fromEntries(
            SecretsAgent.ENVIRONMENT_WITHOUT_SECRETS.filter((name) => process.env[name] !== undefined).map((name) => [
                name,
                process.env[name]!,
            ])
        );
        const [command, ...args] = App.self();
        const child = spawn(command!, [...args, SecretsAgent.COMMAND], {
            detached: true,
            windowsHide: true,
            stdio: ["pipe", "ignore", "ignore"],
            env: environment,
        });
        child.on("error", () => {});
        child.stdin!.end(JSON.stringify(config));
        child.unref();

        for (let tries = 0; tries < SecretsAgent.START_TRIES; tries++) {
            await new Promise((wait) => setTimeout(wait, SecretsAgent.START_POLL_MS));
            if (await SecretsAgent.ask({ op: "get" })) return true;
        }
        return false;
    }

    private static limit(until: number): number {
        return Math.min(until, Date.now() + SecretsAgent.LONGEST_MINUTES * SecretsAgent.MINUTE_MS);
    }

    private static same(given: unknown, token: string): boolean {
        if (typeof given !== "string") return false;
        const a = Buffer.from(given);
        const b = Buffer.from(token);
        return a.length === b.length && timingSafeEqual(a, b);
    }

    static async serve(): Promise<void> {
        let text = "";
        for await (const chunk of process.stdin) text += chunk;
        const { endpoint, token, until } = JSON.parse(text) as Info;

        const held: Held = { values: {}, passwords: {} };
        let deadline = SecretsAgent.limit(until);
        let timer: ReturnType<typeof setTimeout> | undefined;

        const write = () =>
            writeFileSync(SecretsAgent.infoPath(), JSON.stringify({ endpoint, token, until: deadline } satisfies Info), {
                mode: SecretsAgent.OWNER_ONLY_MODE,
            });
        const removeOwnInfoFile = () => {
            try {
                if ((JSON.parse(readFileSync(SecretsAgent.infoPath(), "utf8")) as Info).token === token) rmSync(SecretsAgent.infoPath());
            } catch {}
        };
        const stop = () => {
            server.close();
            removeOwnInfoFile();
            if (process.platform !== "win32") rmSync(endpoint, { force: true });
            process.exit(0);
        };
        const schedule = () => {
            clearTimeout(timer);
            timer = setTimeout(stop, Math.max(0, deadline - Date.now()));
        };

        const server = createServer((socket) => {
            let request = "";
            socket.setEncoding("utf8");
            socket.on("error", () => socket.destroy());
            socket.on("data", (chunk) => {
                request += chunk;
                if (request.length > SecretsAgent.MAX_REQUEST_BYTES) return socket.destroy();

                const end = request.indexOf("\n");
                if (end === -1) return;

                let asked: Request & { token?: unknown };
                try {
                    asked = JSON.parse(request.slice(0, end));
                } catch {
                    return socket.destroy();
                }
                if (!SecretsAgent.same(asked.token, token)) return socket.destroy();

                if (asked.op === "stop") {
                    removeOwnInfoFile();
                    socket.end(`${JSON.stringify({ ok: true, until: Date.now() })}\n`, stop);
                    return;
                }
                if (asked.op === "put") {
                    Object.assign(held.values, asked.values ?? {});
                    Object.assign(held.passwords, asked.passwords ?? {});
                    if (typeof asked.until === "number") {
                        deadline = SecretsAgent.limit(asked.until);
                        write();
                        schedule();
                    }
                }
                socket.end(`${JSON.stringify({ ok: true, until: deadline, ...held } satisfies Answer)}\n`);
            });
        });

        if (process.platform !== "win32") rmSync(endpoint, { force: true });
        server.listen(endpoint, () => {
            if (process.platform !== "win32") chmodSync(endpoint, SecretsAgent.OWNER_ONLY_MODE);
            write();
            schedule();
        });
        server.on("error", () => process.exit(1));
        await new Promise(() => {});
    }
}
