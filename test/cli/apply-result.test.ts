import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectCommands } from "../../src/cli/project-commands";
import { Platforms } from "../../src/platforms";
import { PathCheck } from "../../src/transport/path-check";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-apply-result-")));
const before = process.cwd();
const printed: string[] = [];
let commands: ProjectCommands;

beforeAll(async () => {
    cpSync(join(import.meta.dir, "..", "..", "examples", "single-site"), folder, { recursive: true });
    process.chdir(folder);
    commands = await ProjectCommands.open();

    spyOn(PathCheck, "measure").mockResolvedValue(undefined);
    spyOn(console, "log").mockImplementation((...line: unknown[]) => void printed.push(line.join(" ")));

    for (const name of ["routeros", "vrp"] as const) {
        const platform = Platforms.get(name);
        spyOn(platform, "read").mockResolvedValue("");
        spyOn(platform, "apply").mockResolvedValue(undefined);
        if (platform.neighbors) spyOn(platform, "neighbors").mockResolvedValue([]);
        if (platform.health) spyOn(platform, "health").mockResolvedValue({ run: async () => [] });
    }
});

afterAll(() => {
    mock.restore();
    process.chdir(before);
    rmSync(folder, { recursive: true, force: true });
});

test("the last line of apply shows that the device has the changes", async () => {
    printed.length = 0;
    await commands.apply("switch", true, false);
    expect(printed.at(-1)).toBe("✔ Circuit applied the changes to switch.");

    printed.length = 0;
    await commands.apply("router", true, false);
    expect(printed.at(-1)).toBe("✔ Circuit applied the changes to router, and found no problems.");
});

test("a path with packet loss stops apply before Circuit reads the device, but not with `--force`", async () => {
    const read = spyOn(Platforms.get("routeros"), "read");
    const path = spyOn(PathCheck, "measure").mockResolvedValue({ sent: 10, times: [1, 1, 1, 1, 1] });
    spyOn(console, "error").mockImplementation(() => {});
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });

    read.mockClear();
    await expect(commands.apply("router", true, false)).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(read).not.toHaveBeenCalled();

    await commands.apply("router", true, true);
    expect(read).toHaveBeenCalled();
    path.mockResolvedValue(undefined);
});
