import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Git } from "../../src/studio/git";

const repository = mkdtempSync(join(tmpdir(), "circuit-studio-git-"));
const outside = mkdtempSync(join(tmpdir(), "circuit-studio-no-git-"));
const project = join(repository, "network");
const withoutGit = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
        cwd: repository,
        env: withoutGit,
        encoding: "utf8",
    }).trim();
const commit = (text: string) => {
    writeFileSync(join(project, "edge-01.ts"), text);
    git("add", ".");
    git("commit", "--no-verify", "-m", `Set ${text}`);
};

beforeAll(() => {
    git("init", "-b", "main");
    mkdirSync(project);
    commit("first");
    git("tag", "v1");
    commit("second");
});
afterAll(() => {
    for (const folder of [repository, outside]) rmSync(folder, { recursive: true, force: true });
});

describe("the commits of a project", () => {
    test("the history of a file starts with the newest commit", async () => {
        expect((await Git.history(project, ["edge-01.ts"])).map(({ subject }) => subject)).toEqual(["Set second", "Set first"]);
        expect(await Git.history(project, [])).toEqual([]);
    });

    test("the list to compare with has the branches, the tags, and the last commits", async () => {
        const { names, commits } = await Git.references(project);
        expect(names.toSorted()).toEqual(["main", "v1"]);
        expect(commits).toHaveLength(2);
    });

    test("a name gives its commit, and an incorrect name gives none", async () => {
        expect((await Git.commitOf(project, "v1"))!.subject).toBe("Set first");
        expect((await Git.commitOf(project, "HEAD~1"))!.subject).toBe("Set first");
        for (const name of ["", "--output=x", "a b", "$(id)", "unknown"]) expect(await Git.commitOf(project, name), name).toBeUndefined();
    });
});

describe("the project at a commit", () => {
    const read = (folder: string) => Promise.resolve(readFileSync(join(folder, "edge-01.ts"), "utf8"));
    const at = async (name: string) => (await Git.commitOf(project, name))!.commit;

    test("Studio reads the folder of the project in a temporary copy, and then removes the copy", async () => {
        let copy = "";
        const text = await Git.projectAt(project, await at("v1"), (folder) => {
            copy = folder;
            return read(folder);
        });
        expect(text).toBe("first");
        expect(existsSync(copy)).toBe(false);
        expect(readFileSync(join(project, "edge-01.ts"), "utf8")).toBe("second");
        expect(git("status", "--porcelain")).toBe("");
    });

    test("Studio removes the copy after an error, and it can read the commit again", async () => {
        const failed = Git.projectAt(project, await at("v1"), () => Promise.reject(new Error("no read")));
        await expect(failed).rejects.toThrow("no read");
        expect(await Git.projectAt(project, await at("v1"), read)).toBe("first");
    });

    test("Studio gives the project also if a different program removes the copy", async () => {
        const text = await Git.projectAt(project, await at("v1"), async (folder) => {
            const found = await read(folder);
            rmSync(join(project, ".circuit", "cache", (await at("v1")).slice(0, 12)), { recursive: true });
            return found;
        });
        expect(text).toBe("first");
    });

    test("Studio can read a commit after a copy that a stopped process did not remove", async () => {
        const stopped = join(project, ".circuit", "cache", (await at("v1")).slice(0, 12));
        git("worktree", "add", "--detach", stopped, "v1");
        rmSync(stopped, { recursive: true });
        expect(await Git.projectAt(project, await at("v1"), read)).toBe("first");
    });
});

describe("a folder that is not in git", () => {
    const message = "The project is not in git. Run git init in its folder.";

    test("the error gives the correction", async () => {
        expect(await Git.top(outside)).toBeUndefined();
        await expect(Git.references(outside)).rejects.toThrow(message);
        await expect(Git.projectAt(outside, "0", () => Promise.resolve(""))).rejects.toThrow(message);
    });

    test("the GIT_DIR of a hook does not change the repository", async () => {
        const before = process.env.GIT_DIR;
        process.env.GIT_DIR = join(repository, ".git");
        try {
            expect(await Git.top(outside)).toBeUndefined();
        } finally {
            if (before === undefined) delete process.env.GIT_DIR;
            else process.env.GIT_DIR = before;
        }
    });
});
