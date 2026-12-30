import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectCommands } from "../../src/cli/project-commands";
import { Platforms } from "../../src/platforms";
import { PathCheck } from "../../src/transport/path-check";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-untested-tools-")));
const before = process.cwd();
const printed: string[] = [];
const junos = Platforms.get("junos");

async function openCopy(name: string, experimental: boolean): Promise<ProjectCommands> {
    const copy = join(folder, name);
    cpSync(join(import.meta.dir, "..", "..", "examples", "backbone"), copy, { recursive: true });
    process.chdir(copy);
    return ProjectCommands.open({ experimental });
}

beforeAll(() => {
    spyOn(PathCheck, "measure").mockResolvedValue(undefined);
    spyOn(console, "log").mockImplementation((...line: unknown[]) => void printed.push(line.join(" ")));
    spyOn(console, "error").mockImplementation((...line: unknown[]) => void printed.push(line.join(" ")));
    spyOn(junos, "read").mockResolvedValue("");
    spyOn(junos, "apply").mockResolvedValue(undefined);
    spyOn(junos, "neighbors").mockResolvedValue([]);
    spyOn(junos, "session").mockResolvedValue({ run: async () => "", close: () => {} });
});

afterAll(() => {
    mock.restore();
    process.chdir(before);
    rmSync(folder, { recursive: true, force: true });
});

test("on Junos, `circuit apply` checks the BGP sessions only with `--experimental`", async () => {
    const health = spyOn(junos, "health").mockResolvedValue({ run: async () => [] });

    printed.length = 0;
    await (await openCopy("plain", false)).apply("core-01", true, false);
    expect(health).not.toHaveBeenCalled();
    expect(printed).toContain(
        "\nCircuit does not check the BGP sessions after the change. On junos, this check comes from the documentation of the vendor, and is not tested on a real device. To check the sessions, add `--experimental`."
    );
    expect(printed.at(-1)).toBe("✔ Circuit applied the changes to core-01.");

    printed.length = 0;
    await (await openCopy("experimental", true)).apply("core-01", true, false);
    expect(health).toHaveBeenCalledTimes(1);
    expect(printed.at(-1)).toBe("✔ Circuit applied the changes to core-01, and found no problems.");
});

test("on Junos, `circuit bgp` stops without `--experimental` and tells you how to run it", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
    });
    const session = spyOn(junos, "session");
    session.mockClear();

    printed.length = 0;
    await expect((await openCopy("bgp", false)).bgp("core-01", { max: 600 })).rejects.toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(session).not.toHaveBeenCalled();
    expect(printed.join("\n")).toContain(
        "On junos, `circuit bgp` comes from the documentation of the vendor, and is not tested on a device with BGP sessions. To run it, add `--experimental`."
    );
});
