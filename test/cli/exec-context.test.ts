import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectCommands } from "../../src/cli/project-commands";
import { Platforms } from "../../src/platforms";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-exec-context-")));
const before = process.cwd();
const printed: string[] = [];
let commands: ProjectCommands;

beforeAll(async () => {
    cpSync(join(import.meta.dir, "..", "..", "examples", "backbone"), folder, { recursive: true });
    process.chdir(folder);
    spyOn(console, "error").mockImplementation((...line: unknown[]) => void printed.push(line.join(" ")));
    commands = await ProjectCommands.open({});
});

afterAll(() => {
    mock.restore();
    process.chdir(before);
    rmSync(folder, { recursive: true, force: true });
});

test("exec rejects a VDOM on a platform without VDOMs, before it connects", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });
    const session = spyOn(Platforms.get("junos"), "session");

    await expect(commands.exec("core-01", ["show version"], undefined, 10, { vdom: "root" })).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(session).not.toHaveBeenCalled();
    expect(printed.join("\n")).toContain("Use `--vdom` and `--global` only for a FortiGate with VDOMs. core-01 runs junos.");
});

test("exec rejects a command of two lines before it connects, although each line only reads", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });
    const session = spyOn(Platforms.get("junos"), "session");
    printed.length = 0;

    await expect(commands.exec("core-01", ["show version\nshow route"], undefined, 10)).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(session).not.toHaveBeenCalled();
    expect(printed.join("\n")).toContain("Circuit did not send the commands. A command must be one line");
});

test("exec rejects a control character, because it can change the line in the shell of the device", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });
    const session = spyOn(Platforms.get("junos"), "session");
    printed.length = 0;

    await expect(commands.exec("core-01", ["show version\u0015request system reboot"], undefined, 10)).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(session).not.toHaveBeenCalled();
    expect(printed.join("\n")).toContain("Circuit did not send the commands. A command must be one line");
});

test("exec rejects a PFE command that does not start with show, although a different command does", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });
    const session = spyOn(Platforms.get("junos"), "session");
    const pfe = (inner: string) => `request pfe execute target fpc0 command "${inner}"`;
    printed.length = 0;

    await expect(commands.exec("core-01", [pfe("show sfp list"), pfe("set sfp list")], undefined, 10)).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(session).not.toHaveBeenCalled();
    expect(printed.join("\n")).toEndWith(`To make a change, use \`circuit apply\`.\n  ${pfe("set sfp list")}`);
});

test("after a command that did not complete, exec sends no more commands and the exit code is 1", async () => {
    const sent: string[] = [];
    const run = async (command: string) => {
        sent.push(command);
        throw new Error("no answer");
    };
    spyOn(Platforms.get("junos"), "session").mockResolvedValue({ run, close: () => {} });
    spyOn(process.stdout, "write").mockImplementation(() => true);

    await commands.exec("core-01", ["show version", "show route"], undefined, 10);
    expect(sent).toEqual(["show version"]);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
});
