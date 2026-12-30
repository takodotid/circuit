import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Commit } from "./types";

export class Git {
    private static readonly FORMAT = "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s";

    private static readonly NO_REPOSITORY = "The project is not in git. Run git init in its folder.";
    /** Without this setting, git on Windows cannot write a path of more than 260 characters. */
    private static readonly LONG_PATHS = ["-c", "core.longpaths=true"];
    private static readonly MAX_OUTPUT_BYTES = 67_108_864;
    private static readonly CHECKOUT_NAME_LENGTH = 12;

    private static cleanEnvironment(): Record<string, string | undefined> {
        return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    }

    private static run(cwd: string, args: string[]): Promise<string> {
        return new Promise((done, fail) => {
            execFile("git", args, { cwd, env: Git.cleanEnvironment(), maxBuffer: Git.MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
                const said = (stderr || error?.message || "").trim();
                if (!error) done(stdout);
                else if (said.includes("not a git repository")) fail(new Error(Git.NO_REPOSITORY));
                else fail(new Error(said));
            });
        });
    }

    private static commitsOf(text: string): Commit[] {
        return text
            .split("\n")
            .filter(Boolean)
            .map((line) => {
                const [commit = "", short = "", author = "", date = "", subject = ""] = line.split("\x1f");
                return { commit, short, author, date, subject };
            });
    }

    static async top(folder: string): Promise<string | undefined> {
        try {
            return (await Git.run(folder, ["rev-parse", "--show-toplevel"])).trim();
        } catch {
            return undefined;
        }
    }

    static async history(folder: string, files: string[], limit = 50): Promise<Commit[]> {
        if (!files.length) return [];
        return Git.commitsOf(await Git.run(folder, ["log", `-n${limit}`, Git.FORMAT, "--", ...files]));
    }

    static async references(folder: string): Promise<{ names: string[]; commits: Commit[] }> {
        const names = (
            await Git.run(folder, [
                "for-each-ref",
                "--count=100",
                "--sort=-committerdate",
                "--format=%(refname:short)",
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ])
        )
            .split("\n")
            .filter((name) => name && !name.endsWith("/HEAD"));

        return { names, commits: Git.commitsOf(await Git.run(folder, ["log", "-n30", Git.FORMAT])) };
    }

    static async commitOf(folder: string, name: string): Promise<Commit | undefined> {
        if (!/^[A-Za-z0-9][\w./@^~-]*$/.test(name)) return undefined;

        try {
            const [commit] = Git.commitsOf(await Git.run(folder, ["log", "-n1", Git.FORMAT, `${name}^{commit}`, "--"]));
            return commit;
        } catch {
            return undefined;
        }
    }

    /** Reads the project of a commit from a temporary copy in `.circuit/cache/`. */
    static async projectAt(root: string, commit: string, gather: (folder: string) => Promise<string>): Promise<string> {
        const top = await Git.top(root);
        if (!top) throw new Error(Git.NO_REPOSITORY);

        const cache = join(root, ".circuit", "cache");
        mkdirSync(cache, { recursive: true });
        writeFileSync(join(cache, ".gitignore"), "# Circuit Studio wrote this file. This folder has temporary copies of commits.\n*\n");

        await Git.run(top, ["worktree", "prune"]);

        const checkout = join(cache, commit.slice(0, Git.CHECKOUT_NAME_LENGTH));
        await Git.run(top, [...Git.LONG_PATHS, "worktree", "add", "--detach", "--force", checkout, commit]);

        try {
            const projectFolder = (await Git.run(root, ["rev-parse", "--show-prefix"])).trim();
            return await gather(join(checkout, projectFolder));
        } finally {
            await Git.run(top, [...Git.LONG_PATHS, "worktree", "remove", "--force", checkout]).catch(() => {});
        }
    }
}
