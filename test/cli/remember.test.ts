import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { App } from "../../src/cli/app";
import type { Remember } from "../../src/cli/remember";
import { SecretsAgent } from "../../src/cli/secrets-agent";
import { OnePassword } from "../../src/core/one-password";
import { SecretsFile } from "../../src/core/secrets-file";
import type { Answer } from "./terminal";
import { programs, removeFolders, screen } from "./terminal";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const TOKEN = "the token";
const REFERENCE = "op://Vault/Item/password";

let home = "";
const before = process.env.CIRCUIT_HOME;

beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "circuit-remember-"));
    process.env.CIRCUIT_HOME = home;
});

afterAll(() => {
    if (before === undefined) delete process.env.CIRCUIT_HOME;
    else process.env.CIRCUIT_HOME = before;
    rmSync(home, { recursive: true, force: true });
    removeFolders();
});

beforeEach(() => {
    SecretsFile.forget();
    OnePassword.forget();
});

const servers: Promise<number>[] = [];

afterEach(async () => {
    await SecretsAgent.ask({ op: "stop" });
    await Promise.all(servers.splice(0));
    mock.restore();
});

const endpointOf = (name: string) => (process.platform === "win32" ? `\\\\.\\pipe\\circuit-test-${process.pid}-${name}` : join(home, name));

/** The timer of the process calls `process.exit`, thus its time must be longer than the tests. */
async function serve(until = Date.now() + DAY_MS, endpoint = endpointOf("s")): Promise<{ stopped: Promise<number> }> {
    const { promise: stopped, resolve } = Promise.withResolvers<number>();
    servers.push(stopped);
    spyOn(process, "exit").mockImplementation(((code: number) => resolve(code)) as typeof process.exit);

    const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
    Object.defineProperty(process, "stdin", {
        value: Readable.from([JSON.stringify({ endpoint, token: TOKEN, until })]),
        configurable: true,
    });
    void SecretsAgent.serve();
    Object.defineProperty(process, "stdin", stdin);

    const answers = async () => {
        while (!existsSync(SecretsAgent.infoPath())) await Bun.sleep(1);
    };
    await Promise.race([answers(), stopped]);
    return { stopped };
}

const raw = (endpoint: string, line: string): Promise<string> =>
    new Promise((done) => {
        let answer = "";
        const socket = connect(endpoint, () => socket.write(line));
        socket.on("data", (chunk) => (answer += chunk.toString("utf8")));
        socket.on("close", () => done(answer));
        socket.on("error", () => done(answer));
    });

describe("SecretsAgent", () => {
    test("keeps the secrets, and removes them when it stops", async () => {
        expect(await SecretsAgent.ask({ op: "get" })).toBeUndefined();
        expect(await SecretsAgent.start(Date.now() + 60_000)).toBe(true);

        await SecretsAgent.ask({ op: "put", values: { "op://Vault/Item/password": "s3cret" }, passwords: { "/p/.circuit/secrets": "pw" } });
        const answer = await SecretsAgent.ask({ op: "get" });
        expect(answer?.values).toEqual({ "op://Vault/Item/password": "s3cret" });
        expect(answer?.passwords).toEqual({ "/p/.circuit/secrets": "pw" });

        await SecretsAgent.ask({ op: "stop" });
        expect(existsSync(SecretsAgent.infoPath())).toBe(false);
        expect(await SecretsAgent.ask({ op: "get" })).toBeUndefined();
    }, 15_000);

    test.skipIf(process.platform === "win32")(
        "only the user can read the token",
        async () => {
            expect(await SecretsAgent.start(Date.now() + 60_000)).toBe(true);

            const { endpoint } = JSON.parse(readFileSync(SecretsAgent.infoPath(), "utf8"));
            expect(statSync(SecretsAgent.infoPath()).mode & 0o777).toBe(0o600);
            expect(statSync(endpoint).mode & 0o777).toBe(0o600);
        },
        15_000
    );

    test("sends no data to a program without its token", async () => {
        await serve();
        await SecretsAgent.ask({ op: "put", values: { [REFERENCE]: "s3cret" } });

        for (const token of ["guess", TOKEN.toUpperCase(), undefined])
            expect(await raw(endpointOf("s"), `${JSON.stringify({ op: "get", token })}\n`)).toBe("");
        expect(await raw(endpointOf("s"), `${JSON.stringify({ op: "get", token: TOKEN })}\n`)).toContain("s3cret");
    });

    test("reads a request of 1 MiB, and closes the connection at one byte more", async () => {
        await serve();
        const request = JSON.stringify({ op: "get", token: TOKEN });
        const ofBytes = (bytes: number) => `${request.padEnd(bytes - 1)}\n`;

        expect(await raw(endpointOf("s"), ofBytes(1024 ** 2))).toContain('"ok":true');
        expect(await raw(endpointOf("s"), ofBytes(1024 ** 2 + 1))).toBe("");
        expect(await SecretsAgent.ask({ op: "get" })).toBeDefined();
    });

    test("does not change a long secret with characters of more than one byte", async () => {
        await serve();
        const secret = `x${"é".repeat(200_000)}`;
        await SecretsAgent.ask({ op: "put", values: { [REFERENCE]: secret } });
        expect((await SecretsAgent.ask({ op: "get" }))!.values![REFERENCE] === secret).toBe(true);
    });

    test("closes the connection if a request is not JSON", async () => {
        await serve();
        expect(await raw(endpointOf("s"), "get\n")).toBe("");
        expect(await SecretsAgent.ask({ op: "get" })).toBeDefined();
    });

    test("keeps the secrets for a maximum of 24 hours, and stops at the end of the time", async () => {
        const { stopped } = await serve(Date.now() + 2 * DAY_MS);
        const answer = await SecretsAgent.ask({ op: "get" });
        expect(answer!.until).toBeLessThanOrEqual(Date.now() + DAY_MS);

        await SecretsAgent.ask({ op: "put", until: Date.now() + 20 });
        expect(await stopped).toBe(0);
        expect(existsSync(SecretsAgent.infoPath())).toBe(false);
    });

    test("removes the secrets when a command tells it to stop", async () => {
        const { stopped } = await serve();
        expect(await SecretsAgent.ask({ op: "stop" })).toBeDefined();
        expect(await stopped).toBe(0);
        expect(existsSync(SecretsAgent.infoPath())).toBe(false);
    });

    test("stops with an error if it cannot listen", async () => {
        const { stopped } = await serve(undefined, join(home, "no folder", "s"));
        expect(await stopped).toBe(1);
    });

    test("Circuit ignores an answer that is not correct", async () => {
        for (const [name, answer] of [
            ["text", "hello\n"],
            ["no", '{"ok":false}\n'],
            ["closed", ""],
        ] as const) {
            const server = createServer((socket) =>
                socket
                    .on("error", () => {})
                    .resume()
                    .end(answer)
            );
            await new Promise<void>((done) => server.listen(endpointOf(name), done));
            writeFileSync(
                SecretsAgent.infoPath(),
                JSON.stringify({ endpoint: endpointOf(name), token: TOKEN, until: Date.now() + MINUTE_MS })
            );

            expect(await SecretsAgent.ask({ op: "get" })).toBeUndefined();
            await new Promise((done) => server.close(done));
            rmSync(SecretsAgent.infoPath());
        }
    });
});

describe("if the process does not answer", () => {
    const divideTimesBy100 = () => {
        const real = globalThis.setTimeout;
        const shorter = (work: () => void, time = 0) => real(work, time / 100);
        spyOn(globalThis, "setTimeout").mockImplementation(shorter as unknown as typeof setTimeout);
    };
    const infoOf = (name: string) =>
        writeFileSync(SecretsAgent.infoPath(), JSON.stringify({ endpoint: endpointOf(name), token: TOKEN, until: Date.now() + MINUTE_MS }));

    test("a command continues without its secrets", async () => {
        infoOf("stopped");
        expect(await SecretsAgent.ask({ op: "get" })).toBeUndefined();

        const server = createServer((socket) => socket.on("error", () => {}).resume());
        await new Promise<void>((done) => server.listen(endpointOf("silent"), done));
        infoOf("silent");
        divideTimesBy100();
        expect(await SecretsAgent.ask({ op: "get" })).toBeUndefined();

        await new Promise((done) => server.close(done));
        rmSync(SecretsAgent.infoPath());
    });

    test("a command does not wait for a program that cannot start", async () => {
        divideTimesBy100();
        spyOn(App, "self").mockReturnValue([join(home, "no such program")]);
        expect(await SecretsAgent.start(Date.now() + MINUTE_MS)).toBe(false);
    });
});

/** A new command starts with an empty memory, thus each test gets a new module. */
let commands = 0;
const newCommand = async () => {
    const module = (await import(`${join(import.meta.dir, "..", "..", "src", "cli", "remember.ts")}?command=${++commands}`)) as {
        Remember: typeof Remember;
    };
    return module.Remember;
};

describe.skipIf(process.platform === "win32")("Circuit asks if it can keep the secrets", () => {
    const PATH = () => programs({ op: 'printf "value of $3"' });
    const readFromOnePassword = (...references: string[]) => {
        for (const reference of references) OnePassword.read(reference, "The secret");
    };
    const offer = async (remember: Awaited<ReturnType<typeof newCommand>>, answers: Answer[], ...references: string[]) =>
        screen(
            () => {
                readFromOnePassword(...references);
                return remember.offer();
            },
            answers,
            { PATH: PATH() }
        );

    test("only in a terminal, and only one time in a command", async () => {
        const remember = await newCommand();
        const script = await screen(
            () => {
                readFromOnePassword(REFERENCE);
                return remember.offer();
            },
            undefined,
            { PATH: PATH() }
        );
        expect(script.output).toBe("");

        const { output } = await offer(remember, ["Do not keep them"]);
        expect(output).toContain("Circuit can keep the value that it read from 1Password. Then the next commands do not show a prompt.");
        expect(output).toContain("? Select how long Circuit keeps them.");
        expect((await offer(remember, [])).output).toBe("");
        expect(existsSync(SecretsAgent.infoPath())).toBe(false);
    });

    test("and then gives them to the process, also the values that it reads later", async () => {
        const start = spyOn(SecretsAgent, "start");
        const remember = await newCommand();
        remember.typedPassword(SecretsFile.at(home), "typed password");

        const { output } = await offer(remember, ["For 10 minutes"], REFERENCE, `${REFERENCE}2`);
        expect(output).toContain("Circuit can keep the 2 values that it read from 1Password and the password that you typed.");
        expect(output).toMatch(/✔ Circuit keeps the secrets until \S+.*\. To remove them, run `circuit secrets forget`\./);
        expect(start.mock.calls[0]![0]).toBeGreaterThan(Date.now() + 9 * MINUTE_MS);

        expect((await offer(remember, [], `${REFERENCE}3`)).output).toBe("");
        expect(await SecretsAgent.ask({ op: "get" })).toMatchObject({
            values: {
                [REFERENCE]: `value of ${REFERENCE}`,
                [`${REFERENCE}2`]: `value of ${REFERENCE}2`,
                [`${REFERENCE}3`]: `value of ${REFERENCE}3`,
            },
            passwords: { [join(home, SecretsFile.DEFAULT)]: "typed password" },
        });
    });

    test("and continues if the process does not start, or if it stopped", async () => {
        const start = spyOn(SecretsAgent, "start").mockResolvedValue(false);
        const failed = await offer(await newCommand(), ["For 30 minutes"], REFERENCE);
        expect(failed.output).toContain("Circuit cannot start the process that keeps the secrets. Thus Circuit does not keep them.");
        expect(failed.exitCode).toBe(0);

        start.mockResolvedValue(true);
        expect((await offer(await newCommand(), ["For 24 hours"])).exitCode).toBe(0);
        expect(Object.keys(OnePassword.unheld())).toEqual([REFERENCE]);
    });

    test("and the next command uses them, and tells you how to remove them", async () => {
        await SecretsAgent.start(Date.now() + DAY_MS);
        await SecretsAgent.ask({ op: "put", values: { [REFERENCE]: "s3cret" } });

        const remember = await newCommand();
        await remember.load();
        expect(OnePassword.read(REFERENCE, "The secret")).toBe("s3cret");

        const used = await offer(remember, []);
        expect(used.output).toMatch(
            /^Circuit used the secrets that it keeps until \S+ .+\. To remove them, run `circuit secrets forget`\.\n$/
        );
        expect((await offer(remember, [])).output).toBe("");

        expect((await screen(() => remember.forget())).output).toBe("✔ Circuit removed all secrets from memory.\n");
        expect((await screen(() => remember.forget())).output).toBe("✔ Circuit had no secrets in memory.\n");
    });
});

describe("the secrets in memory", () => {
    test("Circuit reads a value in memory without 1Password, and does not add it again", () => {
        OnePassword.hold({ "op://Vault/Item/password": "s3cret" });
        expect(OnePassword.read("op://Vault/Item/password", "test")).toBe("s3cret");
        expect(OnePassword.usedHeld).toBe(true);
        expect(OnePassword.unheld()).toEqual({});
    });

    test("a password in memory opens its secrets file, and Circuit removes an incorrect password", () => {
        const root = mkdtempSync(join(tmpdir(), "circuit-remember-file-"));
        try {
            const file = SecretsFile.at(root);
            file.unlock("correct horse battery staple");
            file.set("EDGE_PASSWORD", "value");

            SecretsFile.forget();
            SecretsFile.hold({ [file.path]: "correct horse battery staple" });
            expect(SecretsFile.at(root).tryUnlock()).toBe(true);
            expect(SecretsFile.at(root).reveal("EDGE_PASSWORD")).toBe("value");
            expect(SecretsFile.usedHeld).toBe(true);

            SecretsFile.forget();
            SecretsFile.hold({ [file.path]: "a password that changed" });
            expect(SecretsFile.at(root).tryUnlock()).toBe(false);
            expect(SecretsFile.holds(file.path, "a password that changed")).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
