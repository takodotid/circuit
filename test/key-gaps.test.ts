import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FILE = "test/key-gaps.json";
const root = join(import.meta.dir, "..");

const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });

function gaps(json: string): { list: string; path: string }[] {
    const walk = (value: unknown, list: string): { list: string; path: string }[] =>
        Array.isArray(value)
            ? value.map((path: string) => ({ list, path }))
            : Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => walk(inner, list ? `${list}.${key}` : key));
    return walk(JSON.parse(json), "");
}

test("test/key-gaps.json gets no new gap", () => {
    const base = git("merge-base", "HEAD", "origin/main").stdout.trim();
    const before = base ? git("show", `${base}:${FILE}`) : undefined;
    if (before?.status !== 0) return;

    const listed = gaps(before.stdout);
    const inside = (list: string, path: string) =>
        listed.some(
            (gap) => gap.list === list && (gap.path === path || path.startsWith(`${gap.path}.`) || path.startsWith(`${gap.path}[`))
        );

    const added = gaps(readFileSync(join(root, FILE), "utf8"))
        .filter(({ list, path }) => !inside(list, path))
        .map(({ list, path }) => `${list}: ${path} is a new gap. Close it: render the key, reject it, or write it in an example.`);

    expect(added).toEqual([]);
});
