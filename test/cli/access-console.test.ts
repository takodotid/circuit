import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { ClientChannel } from "ssh2";
import { SerialConsole } from "../../src/transport/console";
import { ProjectCommands } from "../../src/cli/project-commands";
import { circuit, newFolder, removeFolders, screen } from "./terminal";

const PORT = "/dev/ttyUSB0";
const CTRL_RIGHT_BRACKET = "\x1d";
const LAB_PASSWORD = "lab password";

const project = (connection: string) =>
    newFolder({
        "circuit.ts": "export const as64500 = circuit({ asn: 64500, sites: { lab: {} } });\n",
        "sites/lab/edge-01.ts": `import { as64500 } from "../../circuit";

export default as64500.device({
    name: "edge-01",
    site: "lab",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { user: "netops", ${connection} },
    system: { users: { netops: { role: "admin", password: secret("LAB_PASSWORD") } } },
});
`,
    });
const withConsole = () => project(`console: { port: "${PORT}", baud: 115200 }`);
const environment = { LAB_PASSWORD };

class FakeConsole extends EventEmitter {
    readonly written: string[] = [];
    closed = false;

    write(data: string | Buffer): boolean {
        const text = String(data);
        this.written.push(text);
        if (text.startsWith("/")) this.emit("data", Buffer.from(`answer of ${text}`));
        return true;
    }
}

let device: FakeConsole;
let login: { mock: { calls: unknown[][] } };

beforeEach(() => {
    device = new FakeConsole();
    const close = async () => {
        device.closed = true;
    };
    spyOn(SerialConsole, "open").mockResolvedValue({ channel: device as unknown as ClientChannel, close });
    login = spyOn(SerialConsole, "login").mockResolvedValue(undefined);
});

type Emitter = Pick<NodeJS.EventEmitter, "listeners" | "removeListener">;
const HEARD = [
    ...["SIGINT", "SIGTERM", "SIGHUP"].map((event) => ({ emitter: process as Emitter, event })),
    ...["data", "end"].map((event) => ({ emitter: process.stdin as Emitter, event })),
].map((each) => ({ ...each, before: each.emitter.listeners(each.event) }));

afterEach(() => {
    mock.restore();
    for (const { emitter, event, before } of HEARD)
        for (const listener of emitter.listeners(event))
            if (!before.includes(listener)) emitter.removeListener(event, listener as () => void);
    process.stdin.pause();
});
afterAll(removeFolders);

test("access-console logs in, sends each line, prints the output, and logs out", async () => {
    const lines = ["@wait=0.01:/ip address print", "@wait=0.01:/ip route print"];
    const { output, exitCode } = await circuit(withConsole(), ["access-console", "edge-01", ...lines], { environment });
    expect(login.mock.calls[0]!.slice(2)).toEqual(["netops", LAB_PASSWORD, undefined]);
    expect(output).toEndWith("answer of /ip address print\nanswer of /ip route print\n");
    expect(device.written).toEqual(["/ip address print\n", "/ip route print\n", "/quit\n"]);
    expect(device.closed).toBe(true);
    expect(exitCode).toBe(0);
});

test("with `--raw`, access-console does not log in and does not log out", async () => {
    const { exitCode } = await circuit(withConsole(), ["access-console", "edge-01", "@wait=0.01:/ip address print", "--raw"]);
    expect(login.mock.calls).toEqual([]);
    expect(device.written).toEqual(["/ip address print\n"]);
    expect(exitCode).toBe(0);
});

test("access-console tells you if a different program uses the port, or if the port does not open", async () => {
    const open = spyOn(SerialConsole, "open").mockRejectedValue(new Error("busy: a different session uses /dev/ttyUSB0"));
    const busy = await circuit(withConsole(), ["access-console", "edge-01"], { environment });
    expect(busy.output).toContain("edge-01: a different program uses /dev/ttyUSB0. Close that program, and then try again.");
    expect(busy.exitCode).toBe(1);

    open.mockRejectedValue(new Error("the console relay stopped: no such device"));
    const missing = await circuit(withConsole(), ["access-console", "edge-01"], { environment });
    expect(missing.output).toContain("edge-01: the console relay stopped: no such device");
    expect(missing.exitCode).toBe(1);

    const none = await circuit(project('host: "192.0.2.1"'), ["access-console", "edge-01"]);
    expect(none.output).toContain("edge-01 has no `connection.console`.");
});

/** Circuit closes the console after a key or a signal, thus the test waits for its exit code. */
async function open(folder: string, ...lines: string[]) {
    const before = process.cwd();
    process.chdir(folder);
    process.env.LAB_PASSWORD = LAB_PASSWORD;
    try {
        const { promise: left, resolve } = Promise.withResolvers<number>();
        let commands: ProjectCommands | undefined;
        await screen(async () => (commands = await ProjectCommands.open()));

        const shown: string[] = [];
        spyOn(process, "exit").mockImplementation(((code: number) => resolve(code)) as typeof process.exit);
        spyOn(process.stdout, "write").mockImplementation((text: string | Uint8Array) => shown.push(String(text)) > 0);
        spyOn(console, "error").mockImplementation((...text: unknown[]) => void shown.push(text.join(" ")));
        await commands!.accessConsole("edge-01", lines, false);
        return { left, shown };
    } finally {
        delete process.env.LAB_PASSWORD;
        process.chdir(before);
    }
}

test("without lines, the keys go to the console until you press Ctrl+]", async () => {
    const { left, shown } = await open(withConsole());
    expect(shown).toContain("You are on the console of edge-01 as netops. To close it, press Ctrl-].");

    device.emit("data", Buffer.from("[netops@edge-01] > "));
    expect(shown.at(-1)).toBe("[netops@edge-01] > ");

    process.stdin.emit("data", Buffer.from("ip"));
    process.stdin.emit("data", Buffer.from(`\r${CTRL_RIGHT_BRACKET}`));
    process.stdin.emit("end");
    expect(await left).toBe(0);
    expect(device.written).toEqual(["ip", "\r", "/quit\n"]);
    expect(device.closed).toBe(true);
});

test("Ctrl+C logs out of the console, and the exit code is 130", async () => {
    const { left } = await open(withConsole());
    process.emit("SIGINT", "SIGINT");
    expect(await left).toBe(130);
    expect(device.written).toEqual(["/quit\n"]);
});

test("if the console closes, Circuit stops with an error", async () => {
    const { left, shown } = await open(withConsole());
    device.emit("close");
    expect(await left).toBe(1);
    expect(shown).toContain("\nThe console closed.");
});

test("a rejected login closes the console, and does not send a line", async () => {
    spyOn(SerialConsole, "login").mockRejectedValue(new Error("the console rejected the password"));
    const { output, exitCode } = await circuit(withConsole(), ["access-console", "edge-01", "/ip address print"], { environment });
    expect(output).toContain("edge-01: the console rejected the password\n");
    expect(device.written).toEqual([]);
    expect(device.closed).toBe(true);
    expect(exitCode).toBe(1);
});
