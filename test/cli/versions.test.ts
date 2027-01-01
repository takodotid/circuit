import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Releases } from "../../src/cli/releases";
import { Versions } from "../../src/cli/versions";
import { Installation } from "../../src/core/installation";

let root = "";
afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
});

test("Circuit reads the version that it wrote in the project", () => {
    root = mkdtempSync(join(tmpdir(), "circuit-versions-"));

    expect(Versions.pinned(root)).toBeUndefined();
    Versions.pin(root, "1.0.0-rc.1");
    expect(Versions.pinned(root)).toBe("1.0.0-rc.1");
});

test("each version has a different folder", () => {
    expect(Versions.path("1.0.0").replaceAll("\\", "/")).toMatch(/\.circuit\/versions\/1\.0\.0\/circuit(\.exe)?$/);
});

test("Circuit does not start a different version when it runs from its source code", async () => {
    root = mkdtempSync(join(tmpdir(), "circuit-versions-"));
    Versions.pin(root, "0.0.1");

    await Versions.run(root, ["validate"]);
});

test("Circuit removes a version that no project uses, and the version of the app", () => {
    root = mkdtempSync(join(tmpdir(), "circuit-versions-"));
    process.env.CIRCUIT_HOME = join(root, "home");
    try {
        const project = (name: string, version: string) => {
            const folder = join(root, name);
            mkdirSync(folder, { recursive: true });
            writeFileSync(join(folder, "circuit.ts"), "");
            Versions.pin(folder, version);
            Versions.remember(folder);
            return folder;
        };
        const keep = (version: string) => {
            mkdirSync(join(Versions.path(version), ".."), { recursive: true });
            writeFileSync(Versions.path(version), "");
        };

        const a = project("a", "1.1.0");
        project("b", "1.2.0");
        const gone = project("c", "1.0.0");
        for (const version of ["1.0.0", "1.1.0", "1.2.0", "1.3.0"]) keep(version);
        rmSync(gone, { recursive: true });
        Versions.remember(a);

        expect(Versions.prune("1.2.0").sort()).toEqual(["1.0.0", "1.2.0", "1.3.0"]);
        expect(existsSync(Versions.path("1.1.0"))).toBe(true);
        expect(Versions.known()).toEqual([a, join(root, "b")]);

        Versions.pin(a, "1.2.0");
        expect(Versions.prune("1.2.0")).toEqual(["1.1.0"]);
    } finally {
        delete process.env.CIRCUIT_HOME;
    }
});

test("without a terminal, Circuit does not run a version with a security problem", async () => {
    root = mkdtempSync(join(tmpdir(), "circuit-versions-"));
    Versions.pin(root, "1.0.0");
    const advisory = {
        id: "GHSA-xxxx-xxxx-xxxx",
        summary: "An example",
        severity: "high",
        url: "https://example.com",
        affected: ["< 1.2.0"],
        patched: ["1.2.0"],
    };
    const printed: string[] = [];
    const spies = [
        spyOn(Installation, "binary").mockReturnValue(join(root, "circuit")),
        spyOn(Releases, "registry").mockResolvedValue({ offline: true }),
        spyOn(Releases, "advisories").mockResolvedValue({ advisories: [advisory], offline: false }),
        spyOn(console, "error").mockImplementation((...line: unknown[]) => void printed.push(line.join(" "))),
        spyOn(process, "exit").mockImplementation(() => {
            throw new Error("exit");
        }),
    ];

    await expect(Versions.run(root, ["validate"])).rejects.toThrow("exit");
    expect(printed.join("\n")).toContain("The problem is not in 1.2.0. Run `circuit update` in a terminal.");
    for (const spy of spies) spy.mockRestore();
});
