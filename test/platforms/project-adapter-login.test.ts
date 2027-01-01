import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { adapter } from "../../src/config/adapter";
import { Secrets } from "../../src/core/secrets";
import type { Device } from "../../src/model";
import { ProjectPlatform } from "../../src/platforms/project-platform";
import { CliSession } from "../../src/transport/cli-session";
import { ConsoleShell, SerialConsole } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";
import { FakeSerialDevice } from "./fake-serial-device";
import { FakeSshDevice } from "./fake-ssh";
import { shortWaits } from "./short-waits";

const OPTIONS = { secrets: false, rollback: 10 };
const ENABLE_PASSWORD = "lab-enable";
const CONFIG = "hostname lab";
const PASSWORDS: Readonly<Record<string, string>> = { LOGIN: FakeSshDevice.PASSWORD, ENABLE: ENABLE_PASSWORD, WRONG: "other" };

const lab = new ProjectPlatform(
    adapter({
        name: "lab",
        os: "Lab OS 1",
        models: {},
        cli: {
            prompt: /^lab(\(config\))?[>#] $/m,
            console: { login: /login: $/, password: /Password: $/, logout: "exit" },
            enable: { command: "enable", password: /Password: $/ },
            start: ["terminal length 0"],
            identify: { command: "show version", answer: /^Lab OS 1/m },
            refused: /^% /m,
            read_only: /^show \w+$/,
        },
        read: "show running-config",
        secrets: [],
        plan: { known: [/^hostname /] },
        apply: {
            enter: ["configure terminal"],
            leave: ["end"],
            save: ["write memory"],
            rollback: { arm: (minutes) => [`reload in ${minutes}`], disarm: ["reload cancel"] },
        },
        render: () => CONFIG,
    })
);

const ANSWERS: Readonly<Record<string, string>> = {
    "terminal length 0": "",
    "show version": "Lab OS 1.2",
    "show running-config": CONFIG,
    "reload in 10": "",
    "configure terminal": "",
    "hostname lab2": "",
    end: "",
    "reload cancel": "",
    "write memory": "",
    exit: "",
};
const CLI = {
    login: "lab login: ",
    prompt: "lab> ",
    logout: "exit",
    answers: ANSWERS,
    prompts: { "configure terminal": "lab(config)# ", end: "lab# ", exit: "lab> " },
    enable: { command: "enable", password: ENABLE_PASSWORD, prompt: "lab# " },
};
const LOGIN = ["> operator", "> password", "> enable", "> password", "> terminal length 0", "> show version"];
const LOGOUT = ["> exit", "> exit"];

let written: Device;
let restore: (() => void)[] = [];

beforeAll(async () => {
    const value = spyOn(Secrets, "valueOf").mockImplementation((reference) => PASSWORDS[reference]!);
    const retrying = spyOn(Ssh, "retrying").mockImplementation((open) => open());
    written = (await Fixtures.example("route-server"))["rs-01"]!;
    restore = [
        shortWaits(ConsoleShell, { SETTLE: 30 }),
        shortWaits(SerialConsole, { SILENCE_MS: 50, LOGIN_SILENCE_MS: 50 }),
        shortWaits(CliSession, { PROMPT_TIMEOUT_MS: 300, LOGOUT_TIMEOUT_MS: 300 }),
        shortWaits(ProjectPlatform, { APPLY_CONSOLE_SETTLE_MS: 30 }),
        () => value.mockRestore(),
        () => retrying.mockRestore(),
    ];
});
afterAll(() => restore.forEach((each) => each()));

const deviceWith = (connection: object, secret: string | undefined = "ENABLE") =>
    ({
        ...written,
        connection: { user: "operator", ...connection },
        system: { users: { operator: { role: "admin", password: { secret: "LOGIN" } } } },
        management: secret ? { privilege_password: { secret } } : {},
    }) as unknown as Device;

describe.skipIf(process.platform === "win32")("through a serial console, an adapter", () => {
    const withConsole = async (work: (device: Device) => Promise<unknown>) => {
        const fake = await FakeSerialDevice.start(CLI, FakeSshDevice.PASSWORD);
        try {
            await work(deviceWith({ console: { port: fake.port, baud: 9600 } }));
            await Bun.sleep(100);
            return fake.lines.slice(fake.lines.indexOf(LOGIN[0]!)).filter((line) => line !== ">");
        } finally {
            fake.stop();
        }
    };

    test("reads the config with all permissions, and logs out", async () => {
        const lines = await withConsole(async (device) => expect(await lab.read(device, [device], { console: true })).toBe(`${CONFIG}\n`));
        expect(lines).toEqual([...LOGIN, "> show running-config", ...LOGOUT]);
    }, 30_000);

    test("applies the changes, and logs in again before it stops the rollback", async () => {
        const plan = { steps: [{ title: "", show: [], send: ["hostname lab2"] }], problems: [] };
        const lines = await withConsole((device) => lab.apply(device, [device], plan, { ...OPTIONS, console: true }));
        expect(lines).toEqual([
            ...LOGIN,
            ...["> reload in 10", "> configure terminal", "> hostname lab2", "> end"],
            ...LOGOUT,
            ...LOGIN,
            ...["> reload cancel", "> write memory"],
            ...LOGOUT,
        ]);
    }, 30_000);

    test("logs out of the configuration mode if the device rejects a command", async () => {
        const plan = { steps: [{ title: "", show: [], send: ["hostnam lab2"] }], problems: [] };
        const lines = await withConsole((device) =>
            expect(lab.apply(device, [device], plan, { ...OPTIONS, console: true })).rejects.toThrow("% Unknown command.")
        );
        expect(lines.slice(-3)).toEqual(["> hostnam lab2", ...LOGOUT]);
    }, 30_000);
});

describe("through SSH, the command `enable` of an adapter", () => {
    let prompt = "lab> ";
    let question = "Password: ";
    const answer = (command: string) => {
        if (command === "enable") {
            prompt = question;
            return question.startsWith("%") ? "% Unknown command.\r\n" : "";
        }
        if (prompt !== "Password: ") return `${ANSWERS[command] ?? "% Unknown command."}\r\n`;
        prompt = command === ENABLE_PASSWORD ? "lab# " : "lab> ";
        return command === ENABLE_PASSWORD ? "" : "% Bad secrets\r\n";
    };
    const server = new FakeSshDevice("operator", answer, { banner: "lab> ", prompt: () => prompt });
    let port = 0;

    beforeAll(async () => {
        port = await server.listen();
    });
    afterAll(() => server.close());

    const read = (shown: string, secret?: string | null) => {
        [prompt, question] = ["lab> ", shown];
        const device = deviceWith({ host: "127.0.0.1", port }, secret === null ? "" : secret);
        return lab.read(device);
    };

    test("replies with the password of the device", async () => {
        expect(await read("Password: ")).toBe(`${CONFIG}\n`);
    });

    test("continues if the device shows no question", async () => {
        expect(await read("lab# ", null)).toBe(`${CONFIG}\n`);
    });

    test("stops without a password, or with an incorrect password", async () => {
        await expect(read("Password: ", null)).rejects.toThrow(
            "needs a password for the command enable. Write management.privilege_password."
        );
        await expect(read("Password: ", "WRONG")).rejects.toThrow("rs-01 rejected management.privilege_password for the command enable.");
    });

    test("stops if the prompt does not agree with the pattern", async () => {
        const other = new FakeSshDevice("operator", () => "", { banner: "switch% ", prompt: () => "switch% " });
        const device = deviceWith({ host: "127.0.0.1", port: await other.listen() });
        await expect(lab.read(device)).rejects.toThrow(
            'rs-01: cli.prompt of the adapter lab does not agree with the text of the device: "switch% "'
        );
        other.close();
    });
});

test("`circuit validate` accepts the password for `enable`, which is not in the config", () => {
    expect(lab.unsupported(deviceWith({ host: "192.0.2.1" }))).not.toContain("management.privilege_password");
});
