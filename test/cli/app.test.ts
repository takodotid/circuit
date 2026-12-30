import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { App } from "../../src/cli/app";
import { Installation } from "../../src/core/installation";
import type { Answer } from "./terminal";
import { newFolder, programs, removeFolders, screen } from "./terminal";

afterEach(() => mock.restore());
afterAll(removeFolders);

test("uninstall removes only the line with the mark of the installer", () => {
    const profile = ['export PATH="$HOME/bin:$PATH"', `export PATH="$HOME/.local/bin:$PATH" ${App.MARKER}`, "alias ll='ls -la'", ""].join(
        "\n"
    );

    expect(App.withoutMarked(profile)).toBe(['export PATH="$HOME/bin:$PATH"', "alias ll='ls -la'", ""].join("\n"));
});

const PROFILE = `alias ll='ls -la'\nexport PATH="$HOME/.local/bin:$PATH" ${App.MARKER}\n`;

function installed() {
    const home = newFolder({ ".zshrc": PROFILE, ".circuit/latest.json": "{}", "bin/circuit": "", "network/circuit.ts": "" });
    const binary = join(home, "bin", "circuit");
    spyOn(Installation, "binary").mockReturnValue(binary);
    spyOn(os, "homedir").mockReturnValue(home);

    const uninstall = (confirmed: boolean, answers?: Answer[], path = "") =>
        screen(() => App.uninstall(confirmed), answers, { CIRCUIT_HOME: join(home, ".circuit"), ...(path ? { PATH: path } : {}) });
    return { home, binary, uninstall };
}

test("uninstall removes the app, its folder, and its line in the shell profile, but not a project", async () => {
    const { home, binary, uninstall } = installed();
    const { output, exitCode } = await uninstall(false, [true]);
    expect(output).toContain(`Circuit will remove\n${binary}\n${join(home, ".circuit")}\nCircuit does not change your projects.\n`);
    expect(output).toEndWith("✔ Circuit is uninstalled. To complete the task, open a new terminal.\n");
    expect(exitCode).toBe(0);

    expect([binary, join(home, ".circuit")].map((path) => existsSync(path))).toEqual([false, false]);
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toBe("alias ll='ls -la'\n");
    expect(existsSync(join(home, "network", "circuit.ts"))).toBe(true);
});

test("uninstall does not remove a file if you do not agree, or in a script without `--confirm`", async () => {
    const { binary, uninstall } = installed();
    expect((await uninstall(false, [false])).output).toEndWith("? Uninstall Circuit?\n");

    const script = await uninstall(false);
    expect(script.output).toContain("Circuit is not removed. Without a terminal, add `--confirm`.");
    expect(script.exitCode).toBe(1);
    expect(existsSync(binary)).toBe(true);
});

test("uninstall gives the command of the package manager that installed Circuit", async () => {
    const { binary, uninstall } = installed();
    spyOn(Installation, "packaged").mockReturnValue({ update: "", uninstall: "brew uninstall circuit" });
    const { output, exitCode } = await uninstall(true);
    expect(output).toContain("A package manager installed this Circuit. To remove it, run: brew uninstall circuit");
    expect(exitCode).toBe(1);
    expect(existsSync(binary)).toBe(true);
});

test.skipIf(process.platform === "win32")("on Windows, uninstall also removes the folder of the app from the registry", async () => {
    const { home, binary, uninstall } = installed();
    const calls = join(home, "calls.txt");
    const write = (name: string) => `echo "${name} $*" >> "${calls}"`;
    const path = programs({ reg: write("reg"), powershell: write("powershell"), cmd: write("cmd") });
    writeFileSync(calls, "");

    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
        expect((await uninstall(true, undefined, path)).exitCode).toBe(0);
    } finally {
        Object.defineProperty(process, "platform", platform);
    }

    const read = () => readFileSync(calls, "utf8");
    while (!read().includes("cmd ")) await Bun.sleep(1);
    expect(read()).toContain(`$_.TrimEnd('\\') -ne '${join(home, "bin")}'.TrimEnd('\\')`);
    expect(read()).toContain(`reg delete ${App.UNINSTALL_KEY} /f\n`);
    expect(read()).toContain(`del /f /q "${binary}" "${binary}.old"`);
});
