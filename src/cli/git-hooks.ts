// The pre-commit hook is a file in `.circuit/hooks`, committed with the project, so it runs whatever makes the commit: a terminal, VS Code, or GitHub Desktop. Git finds it through `core.hooksPath`, which a clone does not carry, so Circuit sets it each time it runs in a project. Git reads that path from the top of the repository, and the project may be in a folder below it.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SecretsFile } from "../core/secrets-file";

export class GitHooks {
    static readonly FOLDER = ".circuit/hooks";

    /** Folders that hold no project of their own. */
    private static readonly SKIPPED = new Set(["node_modules", ".git", ".circuit", "dist"]);

    private static readonly EXECUTABLE_MODE = 0o755;

    /** Set in the environment of a check this one started, so it doesn't check the repository's other projects again. */
    static readonly CHECKING = "CIRCUIT_CHECKING";

    /**
     * A full install puts nothing on PATH, so without the app the hook runs the project's own Circuit with Bun.
     *
     * Git starts the hook at the top of the repository, and in a linked worktree with GIT_DIR alone, which makes any folder look like the top. So the hook names both before it enters the project.
     */
    static readonly PRE_COMMIT = `#!/bin/sh
# Written by Circuit. Before each commit: every secret encrypted, and a project that validates.
GIT_WORK_TREE=$(git rev-parse --show-toplevel) || exit 1
GIT_DIR=$(git rev-parse --absolute-git-dir) || exit 1
export GIT_WORK_TREE GIT_DIR
cd "$(dirname "$0")/../.." || exit 1

if command -v circuit >/dev/null 2>&1; then
    exec circuit hook pre-commit
fi

# A full install: Circuit is a package in the project, run with Bun.
if grep -qs '"@takodotid/circuit"' package.json; then
    package=node_modules/@takodotid/circuit/src/cli/index.ts
    if ! command -v bun >/dev/null 2>&1; then
        echo "This project runs Circuit with Bun, and Bun was not found, so this commit was not checked and was stopped. Install Bun: https://bun.sh" >&2
        exit 1
    fi
    if [ ! -f "$package" ]; then
        echo "Circuit is not in node_modules yet, so this commit was not checked and was stopped. Run: bun install" >&2
        exit 1
    fi
    exec bun "$package" hook pre-commit
fi

echo "Circuit is not installed here, so this commit was not checked and was stopped. Install Circuit: https://circuit.tako.id" >&2
exit 1
`;

    private static git(root: string, args: string[]): { ok: boolean; out: string } {
        // `env` given, so a change to process.env reaches git: Bun passes its starting environment otherwise.
        const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: process.env });
        return { ok: !result.error && result.status === 0, out: result.stdout ?? "" };
    }

    static gitInstalled(): boolean {
        return !spawnSync("git", ["--version"], { encoding: "utf8" }).error;
    }

    static isRepository(root: string): boolean {
        return GitHooks.git(root, ["rev-parse", "--git-dir"]).ok;
    }

    /** The top folder of the repository, and the project's path below it: empty at the top, or ending in a slash. */
    private static place(root: string): { top: string; prefix: string } {
        const top = GitHooks.git(root, ["rev-parse", "--show-toplevel"]).out.trim();
        return { top: top || root, prefix: GitHooks.git(root, ["rev-parse", "--show-prefix"]).out.trim() };
    }

    static init(root: string): void {
        if (!GitHooks.git(root, ["init", "--initial-branch=main"]).ok) throw new Error("git could not start a repository here");
    }

    /**
     * Write the hook and point git at it, in a git repository. Gives back what changed, to tell the person, or undefined when nothing did. A repository that sends its hooks elsewhere, such as to husky, is left alone.
     */
    static install(root: string): string | undefined {
        if (!GitHooks.isRepository(root)) return undefined;

        const path = join(root, GitHooks.FOLDER, "pre-commit");
        const changes: string[] = [];

        if (!existsSync(path) || readFileSync(path, "utf8") !== GitHooks.PRE_COMMIT) {
            mkdirSync(join(root, GitHooks.FOLDER), { recursive: true });
            writeFileSync(path, GitHooks.PRE_COMMIT);
            changes.push(`wrote ${GitHooks.FOLDER}/pre-commit`);
        }

        // A clone on Linux or macOS takes the file without its execute bit when it was committed from Windows.
        if (process.platform !== "win32") chmodSync(path, GitHooks.EXECUTABLE_MODE);

        const { top, prefix } = GitHooks.place(root);
        const wanted = `${prefix}${GitHooks.FOLDER}`;
        const current = GitHooks.git(root, ["config", "--get", "core.hooksPath"]).out.trim();

        // A path to Circuit's hooks with no hook there checks nothing: the project moved, or an older Circuit left out the project's folder.
        const broken = current.endsWith(GitHooks.FOLDER) && !existsSync(join(resolve(top, current), "pre-commit"));
        if (!current || broken) {
            GitHooks.git(root, ["config", "core.hooksPath", wanted]);
            changes.push("git now checks each commit for secrets in plain text");
        }

        return changes.length ? changes.join(", ") : undefined;
    }

    /**
     * The projects inside `root`'s folder, each a folder below it with its own `circuit.ts`, such as a customer's in `customers/<name>/`. A project inside one of those is that project's to check, so it isn't listed.
     */
    static innerProjects(root: string, folder = root): string[] {
        return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
            if (!entry.isDirectory() || GitHooks.SKIPPED.has(entry.name)) return [];

            const path = join(folder, entry.name);
            return existsSync(join(path, "circuit.ts")) ? [path] : GitHooks.innerProjects(root, path);
        });
    }

    /** The other projects in `root`'s repository, outside `root`. Git runs one hook for a repository, so the hook of one project checks them all. */
    static otherProjects(root: string): string[] {
        const { top, prefix } = GitHooks.place(root);
        if (!prefix) return [];

        const own = resolve(top, prefix);
        const projects = existsSync(join(top, "circuit.ts")) ? [resolve(top)] : GitHooks.innerProjects(top);
        return projects.filter((path) => path !== own);
    }

    /** Problems with the secrets files staged, `files` relative to the project: a value in plain text, or a password written as itself. Empty when the commit may go on. */
    static stagedProblems(root: string, files: readonly string[]): string[] {
        const { top, prefix } = GitHooks.place(root);
        const wanted = new Set(files.map((file) => `${prefix}${file.replace(/\\/g, "/")}`));
        // `-z`: git writes a name such as `réseau` in quotes and escapes without it, and the file would go unchecked.
        const staged = GitHooks.git(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).out.split("\0").filter(Boolean);

        return staged
            .filter((file) => wanted.has(file))
            .flatMap((file) => SecretsFile.problemsIn(GitHooks.git(top, ["show", `:${file}`]).out, file));
    }
}
