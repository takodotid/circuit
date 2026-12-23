import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHooks } from "../../src/cli/git-hooks";

// Inside a git hook, such as this repository's own, git's variables point every git command at this repository instead of the test's.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

const CLI = join(import.meta.dir, "..", "..", "src", "cli", "index.ts");
const SECRET = 'TOKEN="in plain text"\n';

let top = "";

const git = (folder: string, ...args: string[]) =>
    spawnSync("git", ["-C", folder, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${join(top, "bin")}:${process.env.PATH}`, CIRCUIT_HOME: join(top, "home"), CIRCUIT_LOCAL: "1" },
    });

const hooksPath = () => git(top, "config", "--get", "core.hooksPath").stdout.trim();

/** A project in a folder of the repository. */
const project = (folder: string) => {
    const root = join(top, folder);
    mkdirSync(join(root, ".circuit"), { recursive: true });
    writeFileSync(join(root, "circuit.ts"), "export const lab = circuit({});\n");
    return root;
};

beforeEach(() => {
    top = realpathSync(mkdtempSync(join(tmpdir(), "circuit-subfolder-")));
    mkdirSync(join(top, "bin"));
    writeFileSync(join(top, "bin", "circuit"), `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`);
    chmodSync(join(top, "bin", "circuit"), 0o755);
    writeFileSync(join(top, ".gitignore"), "bin/\nhome/\n");
    git(top, "init", "--initial-branch=main");
});

afterEach(() => rmSync(top, { recursive: true, force: true }));

describe("where git looks for the hook", () => {
    test("in the project's folder, from the top of the repository", () => {
        const root = project("network");
        expect(GitHooks.install(root)).toContain("git now checks");
        expect(hooksPath()).toBe("network/.circuit/hooks");
        expect(GitHooks.install(root)).toBeUndefined();
    });

    test("a path that an older Circuit wrote without the project's folder is put right", () => {
        const root = project("network");
        git(top, "config", "core.hooksPath", GitHooks.FOLDER);
        expect(GitHooks.install(root)).toContain("git now checks");
        expect(hooksPath()).toBe("network/.circuit/hooks");
    });

    test("another project's hook, and another tool's, are left alone", () => {
        GitHooks.install(project("north"));
        GitHooks.install(project("south"));
        expect(hooksPath()).toBe("north/.circuit/hooks");

        git(top, "config", "core.hooksPath", ".husky");
        GitHooks.install(project("north"));
        expect(hooksPath()).toBe(".husky");
    });
});

test("the other projects of the repository are found from any of them", () => {
    const north = project("north");
    const south = project("south");
    expect(GitHooks.otherProjects(north)).toEqual([south]);
    expect(GitHooks.otherProjects(south)).toEqual([north]);

    const outer = project(".");
    expect(GitHooks.otherProjects(north)).toEqual([outer]);
    expect(GitHooks.otherProjects(outer)).toEqual([]);
});

describe.skipIf(process.platform === "win32")("a commit", () => {
    test("is stopped by a secret in plain text in a project in a folder, however it is made", () => {
        const root = project("mon réseau");
        GitHooks.install(root);
        git(top, "add", "-A");
        expect(git(top, "commit", "-m", "one").status).toBe(0);

        writeFileSync(join(root, ".circuit", "secrets"), SECRET);
        git(top, "add", "-A");
        for (const [folder, ...args] of [[top], [root], [top, "-a"], [root, ".circuit/secrets"]] as const) {
            const stopped = git(folder, "commit", "-m", "two", ...args);
            expect(stopped.stderr).toContain("mon réseau/.circuit/secrets holds TOKEN in plain text");
            expect(stopped.status).not.toBe(0);
        }
    }, 30_000);

    test("is stopped in a linked worktree too", () => {
        GitHooks.install(project("network"));
        git(top, "add", "-A");
        expect(git(top, "commit", "-m", "one").status).toBe(0);

        const linked = join(top, "home", "linked");
        git(top, "worktree", "add", linked);
        writeFileSync(join(linked, "network", ".circuit", "secrets"), SECRET);
        git(linked, "add", "-A");

        const stopped = git(linked, "commit", "-m", "two");
        expect(stopped.stderr).toContain("network/.circuit/secrets holds TOKEN in plain text");
        expect(stopped.status).not.toBe(0);
    }, 30_000);

    test("is stopped by a secret in the project beside the one that holds the hook", () => {
        GitHooks.install(project("north"));
        const south = project("south");
        writeFileSync(join(south, ".circuit", "secrets"), SECRET);
        git(top, "add", "-A");

        const stopped = git(top, "commit", "-m", "one");
        expect(stopped.stderr).toContain("south/.circuit/secrets holds TOKEN in plain text");
        expect(stopped.status).not.toBe(0);
    }, 30_000);
});
