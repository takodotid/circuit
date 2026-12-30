import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SecretsFile } from "../core/secrets-file";

export class GitHooks {
    static readonly FOLDER = ".circuit/hooks";

    private static readonly FOLDERS_WITHOUT_PROJECTS = new Set(["node_modules", ".git", ".circuit", "dist"]);

    private static readonly EXECUTABLE_MODE = 0o755;

    static readonly CHECKING = "CIRCUIT_CHECKING";

    static readonly PRE_COMMIT = `#!/bin/sh
# Circuit writes this file. The hook makes sure that each secret is encrypted and that the project has no errors.
GIT_WORK_TREE=$(git rev-parse --show-toplevel) || exit 1
GIT_DIR=$(git rev-parse --absolute-git-dir) || exit 1
export GIT_WORK_TREE GIT_DIR
cd "$(dirname "$0")/../.." || exit 1

if command -v circuit >/dev/null 2>&1; then
    exec circuit hook pre-commit
fi

if grep -qs '"@takodotid/circuit"' package.json; then
    package=node_modules/@takodotid/circuit/src/cli/index.ts
    if ! command -v bun >/dev/null 2>&1; then
        echo "The commit stopped without a check, because this project runs Circuit with Bun, and Bun is not installed. Install Bun from https://bun.sh." >&2
        exit 1
    fi
    if [ ! -f "$package" ]; then
        echo "The commit stopped without a check, because Circuit is not in node_modules. Run bun install." >&2
        exit 1
    fi
    exec bun "$package" hook pre-commit
fi

echo "The commit stopped without a check, because Circuit is not installed. Install Circuit from https://circuit.tako.id." >&2
exit 1
`;

    /** Bun gives the changes in `process.env` to a new process only through `env`. */
    private static git(root: string, args: string[]): { ok: boolean; out: string } {
        const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: process.env });
        return { ok: !result.error && result.status === 0, out: result.stdout ?? "" };
    }

    static gitInstalled(): boolean {
        return !spawnSync("git", ["--version"], { encoding: "utf8" }).error;
    }

    static isRepository(root: string): boolean {
        return GitHooks.git(root, ["rev-parse", "--git-dir"]).ok;
    }

    private static place(root: string): { top: string; prefix: string } {
        const top = GitHooks.git(root, ["rev-parse", "--show-toplevel"]).out.trim();
        return { top: top || root, prefix: GitHooks.git(root, ["rev-parse", "--show-prefix"]).out.trim() };
    }

    static init(root: string): void {
        if (!GitHooks.git(root, ["init", "--initial-branch=main"]).ok) throw new Error("Git cannot start a repository in this folder.");
    }

    static install(root: string): string | undefined {
        if (!GitHooks.isRepository(root)) return undefined;

        const path = join(root, GitHooks.FOLDER, "pre-commit");
        const changes: string[] = [];

        if (!existsSync(path) || readFileSync(path, "utf8") !== GitHooks.PRE_COMMIT) {
            mkdirSync(join(root, GitHooks.FOLDER), { recursive: true });
            writeFileSync(path, GitHooks.PRE_COMMIT);
            changes.push(`Circuit wrote ${GitHooks.FOLDER}/pre-commit.`);
        }

        if (process.platform !== "win32") chmodSync(path, GitHooks.EXECUTABLE_MODE);

        const { top, prefix } = GitHooks.place(root);
        const wanted = `${prefix}${GitHooks.FOLDER}`;
        const current = GitHooks.git(root, ["config", "--get", "core.hooksPath"]).out.trim();

        const pointsToNoHook = current.endsWith(GitHooks.FOLDER) && !existsSync(join(resolve(top, current), "pre-commit"));
        if (!current || pointsToNoHook) {
            GitHooks.git(root, ["config", "core.hooksPath", wanted]);
            changes.push("Git runs the hook of Circuit before each commit.");
        }

        return changes.length ? changes.join(" ") : undefined;
    }

    static innerProjects(root: string, folder = root): string[] {
        return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
            if (!entry.isDirectory() || GitHooks.FOLDERS_WITHOUT_PROJECTS.has(entry.name)) return [];

            const path = join(folder, entry.name);
            return existsSync(join(path, "circuit.ts")) ? [path] : GitHooks.innerProjects(root, path);
        });
    }

    static otherProjects(root: string): string[] {
        const { top, prefix } = GitHooks.place(root);
        if (!prefix) return [];

        const own = resolve(top, prefix);
        const projects = existsSync(join(top, "circuit.ts")) ? [resolve(top)] : GitHooks.innerProjects(top);
        return projects.filter((path) => path !== own);
    }

    static stagedProblems(root: string, files: readonly string[]): string[] {
        const { top, prefix } = GitHooks.place(root);
        const wanted = new Set(files.map((file) => `${prefix}${file.replace(/\\/g, "/")}`));
        const staged = GitHooks.git(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).out.split("\0").filter(Boolean);

        return staged
            .filter((file) => wanted.has(file))
            .flatMap((file) => SecretsFile.problemsIn(GitHooks.git(top, ["show", `:${file}`]).out, file));
    }
}
