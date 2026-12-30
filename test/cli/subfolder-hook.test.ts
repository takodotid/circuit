import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHooks } from "../../src/cli/git-hooks";
import { removeGitVariables } from "./git-variables";
import { addFiles, circuit } from "./terminal";

removeGitVariables();

const CLI = join(import.meta.dir, "..", "..", "src", "cli", "index.ts");
const SECRET = 'TOKEN="in plain text"\n';

let top = "";

const git = (folder: string, ...args: string[]) =>
    spawnSync("git", ["-C", folder, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${join(top, "bin")}:${process.env.PATH}`, CIRCUIT_HOME: join(top, "home"), CIRCUIT_LOCAL: "1" },
    });

const hooksPath = () => git(top, "config", "--get", "core.hooksPath").stdout.trim();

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

describe("the path of the hook", () => {
    test("starts at the top of the repository and includes the folder of the project", () => {
        const root = project("network");
        expect(GitHooks.install(root)).toContain("Git runs the hook of Circuit");
        expect(hooksPath()).toBe("network/.circuit/hooks");
        expect(GitHooks.install(root)).toBeUndefined();
    });

    test("is corrected if it does not include the folder of the project", () => {
        const root = project("network");
        git(top, "config", "core.hooksPath", GitHooks.FOLDER);
        expect(GitHooks.install(root)).toContain("Git runs the hook of Circuit");
        expect(hooksPath()).toBe("network/.circuit/hooks");
    });

    test("does not change if it is for a different project or a different tool", () => {
        GitHooks.install(project("north"));
        GitHooks.install(project("south"));
        expect(hooksPath()).toBe("north/.circuit/hooks");

        git(top, "config", "core.hooksPath", ".husky");
        GitHooks.install(project("north"));
        expect(hooksPath()).toBe(".husky");
    });
});

test("Circuit finds the other projects of the repository from each project", () => {
    const north = project("north");
    const south = project("south");
    expect(GitHooks.otherProjects(north)).toEqual([south]);
    expect(GitHooks.otherProjects(south)).toEqual([north]);

    const outer = project(".");
    expect(GitHooks.otherProjects(north)).toEqual([outer]);
    expect(GitHooks.otherProjects(outer)).toEqual([]);
});

describe.skipIf(process.platform === "win32")("a commit", () => {
    test("stops from each folder if a secret is not encrypted", () => {
        const root = project("mon réseau");
        GitHooks.install(root);
        git(top, "add", "-A");
        expect(git(top, "commit", "-m", "one").status).toBe(0);

        writeFileSync(join(root, ".circuit", "secrets"), SECRET);
        git(top, "add", "-A");
        for (const [folder, ...args] of [[top], [root], [top, "-a"], [root, ".circuit/secrets"]] as const) {
            const stopped = git(folder, "commit", "-m", "two", ...args);
            expect(stopped.stderr).toContain("mon réseau/.circuit/secrets contains TOKEN, which is not encrypted");
            expect(stopped.status).not.toBe(0);
        }
    }, 30_000);

    test("also stops in a linked `git worktree`", () => {
        GitHooks.install(project("network"));
        git(top, "add", "-A");
        expect(git(top, "commit", "-m", "one").status).toBe(0);

        const linked = join(top, "home", "linked");
        git(top, "worktree", "add", linked);
        writeFileSync(join(linked, "network", ".circuit", "secrets"), SECRET);
        git(linked, "add", "-A");

        const stopped = git(linked, "commit", "-m", "two");
        expect(stopped.stderr).toContain("network/.circuit/secrets contains TOKEN, which is not encrypted");
        expect(stopped.status).not.toBe(0);
    }, 30_000);

    test("stops if a different project in the repository has a secret that is not encrypted", () => {
        GitHooks.install(project("north"));
        const south = project("south");
        writeFileSync(join(south, ".circuit", "secrets"), SECRET);
        git(top, "add", "-A");

        const stopped = git(top, "commit", "-m", "one");
        expect(stopped.stderr).toContain("south/.circuit/secrets contains TOKEN, which is not encrypted");
        expect(stopped.status).not.toBe(0);
    }, 30_000);
});

describe("`circuit hook pre-commit`", () => {
    const hook = (folder: string) => circuit(folder, ["hook", "pre-commit"]);
    const staged = (files: Record<string, string>) => {
        const root = project("network");
        addFiles(root, files);
        git(top, "add", "-A");
        return root;
    };

    test("finds a secret that is not encrypted, also if the project has errors", async () => {
        const root = staged({ "circuit.ts": "this is not TypeScript", ".circuit/secrets": SECRET });
        const { output, exitCode } = await hook(root);
        expect(output).toContain("network/.circuit/secrets contains TOKEN, which is not encrypted");
        expect(output).toContain("Circuit stopped the commit, to keep the secrets out of git.");
        expect(exitCode).toBe(1);
    });

    test("finds a secret that is not encrypted in the file of `secrets.file`", async () => {
        const settings = 'export const lab = circuit({ secrets: { file: ".circuit/lab-secrets" } });\n';
        const root = staged({ "circuit.ts": settings, ".circuit/lab-secrets": SECRET });
        const { output, exitCode } = await hook(root);
        expect(output).toContain("network/.circuit/lab-secrets contains TOKEN, which is not encrypted");
        expect(exitCode).toBe(1);
    });

    test("stops a commit if the project has errors", async () => {
        const { output, exitCode } = await hook(staged({ "circuit.ts": "export const lab = circuit({ asnn: 1 });\n" }));
        expect(output).toContain("asnn");
        expect(exitCode).toBe(1);
    });

    test("does nothing in a repository without a project", async () => {
        expect(await hook(top)).toEqual({ output: "", exitCode: 0 });
    });
});

test("Circuit tells you if git cannot start a repository", () => {
    expect(() => GitHooks.init(join(top, ".gitignore"))).toThrow("Git cannot start a repository in this folder.");
});
