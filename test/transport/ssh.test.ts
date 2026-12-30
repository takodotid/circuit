import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo, Server as SocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProtocol, Server, utils } from "ssh2";
import type { AuthenticationType, Client, ParsedKey, Prompt } from "ssh2";
import { DeviceChecks } from "../../src/checks/device";
import type { SshPublicKey } from "../../src/config/system";
import { Secrets } from "../../src/core/secrets";
import { SerialConsole } from "../../src/transport/console";
import { KnownHosts } from "../../src/transport/known-hosts";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "../platforms/fake-ssh";

const home = mkdtempSync(join(tmpdir(), "circuit-ssh-login-"));
const knownHosts = join(home, ".ssh", "known_hosts");
const saved = { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK };
const keyFolder = Ssh.keyFolder;
const knownHostsFiles = KnownHosts.files;

const DRAWS = 8;

function keyPair(comment?: string): utils.KeyPairReturn {
    for (let draw = 0; draw < DRAWS; draw++) {
        const pair = utils.generateKeyPairSync("ed25519", { comment });
        if (!(utils.parseKey(pair.public) instanceof Error) && !(utils.parseKey(pair.private) instanceof Error)) return pair;
    }
    throw new Error(`ssh2 made no Ed25519 key pair that reads back in ${DRAWS} tries`);
}

const mine = keyPair("netops@laptop");
const other = keyPair("someone else");
const device = keyPair();

const fingerprint = (line: string) => KnownHosts.fingerprint(Buffer.from(Ssh.blob(line), "base64"));

let accepted = "";
let methods: AuthenticationType[] = [];
let rounds: Prompt[][] = [];
let answers: string[][] = [];
let tries: string[] = [];
let reports: string[] = [];
let server: Server;
let port = 0;

beforeAll(async () => {
    mkdirSync(join(home, ".ssh"));
    writeFileSync(join(home, ".ssh", "id_ed25519"), mine.private);
    writeFileSync(join(home, ".ssh", "id_ed25519.pub"), mine.public);
    Ssh.keyFolder = () => join(home, ".ssh");
    process.env.SSH_AUTH_SOCK = join(home, "no-agent");

    server = new Server({ hostKeys: [device.private] }, (client) => {
        client.on("authentication", (context) => {
            if (context.method === "publickey") {
                const blob = context.key.data.toString("base64");
                tries.push(`key ${blob === Ssh.blob(mine.public) ? "mine" : "other"}`);
                if (blob === accepted && !context.signature) return context.accept();
                if (blob === accepted && context.signature) {
                    const key = utils.parseKey(mine.public);
                    if (!(key instanceof Error) && context.blob && key.verify(context.blob, context.signature, context.hashAlgo))
                        return context.accept();
                }
                return context.reject(methods);
            }
            if (context.method === "password") {
                tries.push("password");
                const taken = methods.includes("password") && context.password === "lab-pass";
                return taken ? context.accept() : context.reject(methods);
            }
            if (context.method === "keyboard-interactive") {
                tries.push("keyboard-interactive");
                const ask = (round: number) => {
                    const questions = rounds[round];
                    if (!questions) return answers[0]?.[0] === "lab-pass" ? context.accept() : context.reject(methods);
                    context.prompt(questions, (given) => {
                        answers.push(given);
                        ask(round + 1);
                    });
                };
                return ask(0);
            }
            context.reject(methods);
        });
        client.on("ready", () => client.end());
        client.on("error", () => {});
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address: AddressInfo | string | null = server.address();
    port = typeof address === "object" && address ? address.port : 0;
    Ssh.report = (message) => reports.push(message);
    KnownHosts.files = () => new KnownHosts(knownHosts);
});

beforeEach(() => {
    tries = [];
    reports = [];
    methods = ["publickey", "password"];
    rounds = [[{ prompt: "Password: ", echo: false }]];
    answers = [];
    const key = `ssh-ed25519 ${Ssh.blob(device.public)}`;
    writeFileSync(knownHosts, `[127.0.0.1]:${port} ${key}\n[localhost]:${port} ${key}\n`);
});

afterAll(() => {
    server.close();
    Ssh.report = undefined;
    Ssh.keyFolder = keyFolder;
    KnownHosts.files = knownHostsFiles;
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
});

async function login(keys: string[], host = "127.0.0.1") {
    let revealed = 0;
    const client = await Ssh.connect({
        host,
        port,
        user: "netops",
        keys,
        password: () => {
            revealed++;
            return "lab-pass";
        },
    });
    client.end();
    return revealed;
}

test("a key of the user logs in, and Circuit does not read the password", async () => {
    accepted = Ssh.blob(mine.public);

    expect(await login([mine.public])).toBe(0);
    expect(tries).toEqual(["key mine", "key mine"]);
    expect(reports).toEqual(["Circuit logged in to 127.0.0.1 with ~/.ssh/id_ed25519."]);
});

test("when the device rejects a key, Circuit uses the password and tells the user", async () => {
    accepted = "";

    expect(await login([mine.public], "localhost")).toBe(1);
    expect(tries).toEqual(["key mine", "password"]);
    expect(reports).toEqual([
        "Circuit logged in to localhost with the password, because the device rejected ~/.ssh/id_ed25519. It is possible that the device does not have the key.",
    ]);
});

test("Circuit does not use a key that is not in the ssh_keys of the user", async () => {
    accepted = Ssh.blob(mine.public);

    expect(await login([other.public])).toBe(1);
    expect(tries).toEqual(["password"]);
    expect(reports).toEqual([
        "Circuit logged in to 127.0.0.1 with the password. The SSH agent and ~/.ssh on this computer have none of the ssh_keys of the user.",
    ]);

    expect(await login([])).toBe(1);
    expect(tries).toEqual(["password", "password"]);
});

test("when the device rejects a login, Circuit does not try again, because a device can lock the account", async () => {
    accepted = "";
    const proof = Ssh.retrying(() => Ssh.connect({ host: "127.0.0.1", port, user: "netops", password: () => "wrong" }));

    await expect(proof).rejects.toThrow(
        "127.0.0.1 rejected the login of netops with the password. The device accepts publickey and password."
    );
    expect(tries).toEqual(["password"]);
});

test("when a device accepts keyboard-interactive only, Circuit gives the password at its prompt", async () => {
    methods = ["publickey", "keyboard-interactive"];

    expect(await login([])).toBeGreaterThan(0);
    expect(answers).toEqual([["lab-pass"]]);
    expect(tries).toEqual(["password", "keyboard-interactive"]);
});

test("after a rejected key shows that the device does not accept the password method, Circuit uses only the prompt", async () => {
    accepted = "";
    methods = ["publickey", "keyboard-interactive"];

    expect(await login([mine.public])).toBe(1);
    expect(tries).toEqual(["key mine", "keyboard-interactive"]);
});

test("the empty last message of OpenSSH does not stop the login", async () => {
    methods = ["publickey", "keyboard-interactive"];
    rounds = [[{ prompt: "Password: ", echo: false }], []];

    await login([]);
    expect(answers).toEqual([["lab-pass"], []]);
});

const refusal = (password: () => string) =>
    Ssh.retrying(() => Ssh.connect({ host: "127.0.0.1", port, user: "netops", password })).then(
        () => "logged in",
        (error: unknown) => (error as Error).message
    );

test("a device with the two password methods gets an incorrect password only one time", async () => {
    methods = ["publickey", "password", "keyboard-interactive"];

    expect(await refusal(() => "wrong")).toContain("The device accepts publickey and password and keyboard-interactive.");
    expect(tries).toEqual(["password"]);
    expect(answers).toEqual([]);
});

test("when the device rejects the password at its prompt, Circuit does not try again", async () => {
    methods = ["publickey", "keyboard-interactive"];

    expect(await refusal(() => "wrong")).toBe(
        "127.0.0.1 rejected the login of netops with the password. The device accepts publickey and keyboard-interactive. Check the password and the ssh_keys of the user, and the login methods of the SSH server on the device"
    );
    expect(tries).toEqual(["password", "keyboard-interactive"]);
    expect(answers).toEqual([["wrong"]]);
});

test("Circuit gives the password only to one password prompt without echo", async () => {
    methods = ["publickey", "keyboard-interactive"];
    const unknown: Prompt[][] = [
        [{ prompt: "Password: ", echo: true }],
        [{ prompt: "Verification code: ", echo: false }],
        [{ prompt: "New password: ", echo: false }],
        [
            { prompt: "Password: ", echo: false },
            { prompt: "Token: ", echo: false },
        ],
    ];

    for (const questions of unknown) {
        tries = [];
        rounds = [questions];
        const asked = questions.map((question) => JSON.stringify(question.prompt.trim())).join(" and ");

        expect(await refusal(() => "lab-pass")).toBe(
            `127.0.0.1 showed ${asked} at the login of netops. Circuit replies only to one password question without echo. Configure the device to show only that question, or give the user ssh_keys`
        );
        expect(tries).toEqual(["password", "keyboard-interactive"]);
    }
    expect(answers).toEqual([]);
});

test("Circuit does not reply to a second prompt after the password", async () => {
    methods = ["publickey", "keyboard-interactive"];
    rounds = [[{ prompt: "Password: ", echo: false }], [{ prompt: "Password: ", echo: false }]];

    expect(await refusal(() => "lab-pass")).toBe(
        '127.0.0.1 got the password of netops, and then showed "Password:". The password is incorrect, or the device wants a second authentication factor, which Circuit cannot give'
    );
    expect(answers).toEqual([["lab-pass"]]);
});

test("a first login adds the host key to a private known_hosts file and tells the user, and the next login checks the key", async () => {
    accepted = Ssh.blob(mine.public);
    rmSync(knownHosts);
    const first = `First login to 127.0.0.1 on port ${port}: its ED25519 key ${fingerprint(device.public)} was not in ${knownHosts}. Circuit added it.`;

    expect(await login([mine.public])).toBe(0);
    expect(reports).toContain(first);
    expect(readFileSync(knownHosts, "utf8")).toBe(`[127.0.0.1]:${port} ssh-ed25519 ${Ssh.blob(device.public)}\n`);
    if (process.platform !== "win32") expect(statSync(knownHosts).mode & 0o777).toBe(0o600);

    expect(await login([mine.public])).toBe(0);
    expect(reports.filter((report) => report.startsWith("First login"))).toEqual([first]);
});

test("when the host key of a device changed, Circuit stops before it sends a password or a key, and does not try again", async () => {
    accepted = Ssh.blob(mine.public);
    writeFileSync(knownHosts, `# Kept by hand\n[127.0.0.1]:${port} ssh-ed25519 ${Ssh.blob(other.public)}\n`);
    let revealed = 0;

    const password = () => {
        revealed++;
        return "lab-pass";
    };

    const refused = Ssh.retrying(() => Ssh.connect({ host: "127.0.0.1", port, user: "netops", keys: [mine.public], password }));

    await expect(refused).rejects.toThrow(
        `The host key of 127.0.0.1 on port ${port} changed: it shows the ED25519 key ${fingerprint(device.public)}, but ${knownHosts} line 2 contains ${fingerprint(other.public)}. It is possible that an attacker between you and the device wants the password. Thus Circuit sent no password and no key. If you replaced the device or installed it again, remove the previous key with \`ssh-keygen -f ${knownHosts} -R '[127.0.0.1]:${port}'\`, and connect again.`
    );
    expect(revealed).toBe(0);
    expect(tries).toEqual([]);
});

test("when the host key of a jump host changed, Circuit stops before it sends the password", async () => {
    writeFileSync(knownHosts, `[127.0.0.1]:${port} ssh-ed25519 ${Ssh.blob(other.public)}\n`);
    const reveal = spyOn(Secrets, "reveal").mockReturnValue("lab-pass");

    try {
        const opening = SerialConsole.open({
            jump: { host: "127.0.0.1", port, user: "netops", password: { secret: "JUMP_PASSWORD" } },
            port: "/dev/ttyUSB0",
            baud: 9600,
        });

        await expect(opening).rejects.toThrow(`The host key of 127.0.0.1 on port ${port} changed`);
        expect(tries).toEqual([]);
    } finally {
        reveal.mockRestore();
    }
});

test("when known_hosts has only a key type that the platform does not accept, Circuit does not connect", async () => {
    const refused = Ssh.connect({ host: "127.0.0.1", port, user: "netops", password: () => "lab-pass", hostKeys: ["ssh-rsa"] });

    await expect(refused).rejects.toThrow(
        `Circuit cannot check the host key of 127.0.0.1 on port ${port}. ${knownHosts} line 1 contains its ssh-ed25519 key, and Circuit logs in to it only with a host key of type ssh-rsa.`
    );
    expect(tries).toEqual([]);
});

test("an SSH key is one public key line, not a private key", () => {
    const router = Fixtures.device("platforms--example-router");
    const admin = Object.values(router.system?.users ?? {})[0];
    if (!admin) throw new Error("the example router has no user");

    const keysOf = (ssh_keys: string[]) =>
        DeviceChecks.run({ ...router, system: { ...router.system, users: { admin: { ...admin, ssh_keys: ssh_keys as SshPublicKey[] } } } })
            .map((finding) => finding.message)
            .filter((message) => message.includes("ssh_keys"));

    expect(keysOf([mine.public, other.public.trim()])).toEqual([]);
    expect(keysOf([mine.private, "ssh-ed25519 AAAA laptop"])).toEqual([
        "system.users.admin.ssh_keys[0] is a private key. Write the public key, which is the line in the .pub file.",
        'system.users.admin.ssh_keys[1] is not a public key. Copy the full line of the .pub file, such as "ssh-ed25519 AAAAC3Nza... alice@laptop".',
    ]);
});

describe.skipIf(process.platform === "win32")("the SSH agent", () => {
    const socket = join(home, "agent");
    const noAgent = join(home, "no-agent");
    const parsed = utils.parseKey(mine.private) as ParsedKey;
    let signs: (data: Buffer) => Buffer | "declines" | "waits" = () => "declines";
    let agent: SocketServer;
    let isListing = true;

    beforeAll(async () => {
        agent = createServer((stream) => {
            const protocol = new AgentProtocol(false);
            protocol.on("identities", (request) => isListing && protocol.getIdentitiesReply(request, [parsed]));
            protocol.on("sign", (request, _key, data) => {
                const answer = signs(data);
                if (answer === "declines") protocol.failureReply(request);
                else if (answer !== "waits") protocol.signReply(request, answer);
            });
            stream.on("error", () => {});
            stream.pipe(protocol).pipe(stream);
        });
        await new Promise<void>((resolve) => agent.listen(socket, () => resolve()));
    });

    beforeEach(() => {
        accepted = Ssh.blob(mine.public);
        process.env.SSH_AUTH_SOCK = socket;
        Ssh.keyFolder = () => join(home, "no-keys");
        (Reflect.get(Ssh, "reported") as Set<string>).clear();
        Reflect.set(Ssh, "agentDeclined", false);
    });

    afterEach(() => {
        process.env.SSH_AUTH_SOCK = noAgent;
        Ssh.keyFolder = () => join(home, ".ssh");
        Reflect.set(Ssh, "agentDeclined", false);
    });

    afterAll(() => agent.close());

    test("a key of the user in the agent logs in, and Circuit does not read the password", async () => {
        signs = (data) => parsed.sign(data) as Buffer;

        expect(await login([mine.public])).toBe(0);
        expect(tries).toEqual(["key mine", "key mine"]);
        expect(reports).toEqual(["Circuit logged in to 127.0.0.1 with the key netops@laptop from the SSH agent."]);
    });

    test("Circuit does not give a key of the agent that is not in the ssh_keys of the user", async () => {
        signs = (data) => parsed.sign(data) as Buffer;

        expect(await login([other.public])).toBe(1);
        expect(tries).toEqual(["password"]);
    });

    test("when the agent does not give its keys, Circuit uses the password", async () => {
        const limit: unknown = Reflect.get(Ssh, "AGENT_TIMEOUT_MS");
        Object.assign(Ssh, { AGENT_TIMEOUT_MS: 50 });
        isListing = false;

        try {
            expect(await login([mine.public])).toBe(1);
            expect(tries).toEqual(["password"]);
        } finally {
            isListing = true;
            Object.assign(Ssh, { AGENT_TIMEOUT_MS: limit });
        }
    });

    test("when the agent declines, Circuit uses the password, tells the user, and does not use the agent again", async () => {
        signs = () => "declines";

        expect(await login([mine.public])).toBe(1);
        expect(reports).toHaveLength(1);
        expect(reports[0]).toStartWith(
            "Circuit logged in to 127.0.0.1 with the password, because the SSH agent did not sign with the key netops@laptop from the SSH agent ("
        );
        expect(reports[0]).toEndWith("). In 1Password, accept the request for the key.");

        tries = [];
        expect(await login([mine.public])).toBe(1);
        expect(tries).toEqual(["password"]);
    });

    test("when the agent does not reply, Circuit tells that it waits, and then uses the password", async () => {
        const limits = { SIGN_TIMEOUT_MS: Ssh.SIGN_TIMEOUT_MS, SLOW_SIGN_MS: Ssh.SLOW_SIGN_MS };
        const shown: string[] = [];
        signs = () => "waits";
        Object.assign(Ssh, { SIGN_TIMEOUT_MS: 100, SLOW_SIGN_MS: 10 });
        Ssh.waiting = (message) => {
            shown.push(message);
            return () => shown.push("cleared");
        };

        try {
            expect(await login([mine.public])).toBe(1);
            expect(shown).toEqual(["Circuit waits for the SSH agent to sign with netops@laptop", "cleared"]);
            expect(reports[0]).toContain("(the SSH agent did not sign in time)");
        } finally {
            Object.assign(Ssh, limits);
            Ssh.waiting = undefined;
        }
    });
});

test("when a device closes the connection, Circuit tries four times and tells the user each time", async () => {
    let connections = 0;
    const closing = createServer((stream) => {
        connections++;
        stream.destroy();
    });
    await new Promise<void>((resolve) => closing.listen(0, "127.0.0.1", () => resolve()));
    const { port: closed } = closing.address() as AddressInfo;
    const pause = Ssh.loginPauseMs;
    const shown: string[] = [];
    Ssh.loginPauseMs = 1;
    Ssh.waiting = (message) => {
        shown.push(message);
        return () => {};
    };

    try {
        const refused = Ssh.connect({ host: "127.0.0.1", port: closed, user: "netops", password: () => "lab-pass" });
        await expect(refused).rejects.toThrow(/, on all 4 tries$/);
        expect(connections).toBe(4);
        expect(shown).toHaveLength(3);
        for (const message of shown) expect(message).toMatch(/^The login stopped \(.+\)\. Circuit tries again$/);
    } finally {
        Ssh.loginPauseMs = pause;
        Ssh.waiting = undefined;
        closing.close();
    }
});

test("a device without a management address gives an error that names its console", () => {
    const router = { ...Fixtures.device("platforms--example-router"), connection: { user: "netops" } };

    expect(() => Ssh.hostOf(router)).toThrow(`${router.name} has no management address. Connect to it through its console`);
});

test("Circuit writes a file to a device and reads it again, and gives the error of the device for a missing file", async () => {
    const files = new FakeSshDevice("netops", () => "");
    const filePort = await files.listen();
    const client = await Ssh.connect({ host: "127.0.0.1", port: filePort, user: "netops", password: () => FakeSshDevice.PASSWORD });

    try {
        await Ssh.upload(client, "circuit.rsc", "/system identity set name=edge-01\n");
        expect(files.files.get("circuit.rsc")?.toString()).toBe("/system identity set name=edge-01\n");
        expect((await Ssh.download(client, "circuit.rsc")).toString()).toBe("/system identity set name=edge-01\n");

        await expect(Ssh.download(client, "missing.rsc")).rejects.toThrow("No such file");
        await expect(Ssh.upload(client, "flash/", "text")).rejects.toThrow("No such file");
    } finally {
        client.end();
        files.close();
    }
});

test("Circuit gives the output that it has if a command does not end before the time limit", async () => {
    const silent = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
    const client = {
        exec: (_command: string, opened: (error: undefined, stream: typeof silent) => void) => {
            opened(undefined, silent);
            silent.emit("data", Buffer.from("first line\n"));
        },
    } as unknown as Client;

    expect(await Ssh.exec(client, "monitor", 20)).toBe("first line");
});
