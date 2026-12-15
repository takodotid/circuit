// `circuit exec --vdom` and `--global` are FortiOS's. On another platform Circuit refuses them before it connects. A command of several lines is refused before it connects too, as a shell would run its second line unchecked.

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
    // A project is read once in a process, as the CLI reads it.
    commands = await ProjectCommands.open({});
});

afterAll(() => {
    mock.restore();
    process.chdir(before);
    rmSync(folder, { recursive: true, force: true });
});

test("exec refuses a VDOM on a platform without VDOMs, before it connects", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });
    const session = spyOn(Platforms.get("junos"), "session");

    await expect(commands.exec("core-01", ["show version"], undefined, 10, { vdom: "root" })).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(session).not.toHaveBeenCalled();
    expect(printed.join("\n")).toContain("--vdom and --global are for a FortiGate with VDOMs; core-01 runs junos. Leave them out.");
});

test("exec refuses a command of several lines before it connects, even if each line only reads", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });
    const session = spyOn(Platforms.get("junos"), "session");
    printed.length = 0;

    await expect(commands.exec("core-01", ["show version\nshow route"], undefined, 10)).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(session).not.toHaveBeenCalled();
    expect(printed.join("\n")).toContain("Nothing sent: a command is one line.");
});
