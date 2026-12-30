import { spawnSync } from "node:child_process";
import { join } from "node:path";

const GIVE_ERRORS_TO_THE_AGENT = 2;

const root = join(import.meta.dir, "..");

const changed = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.trim();
if (!changed) process.exit(0);

const checks: [name: string, command: string[]][] = [
    ["type", ["bun", "run", "typecheck"]],
    ["lint", ["bun", "run", "lint"]],
    ["format", ["bun", "run", "format:check"]],
    ["repo", ["bun", "test", "test/repo.test.ts"]],
];

const failed: string[] = [];
for (const [name, [command, ...args]] of checks) {
    const result = spawnSync(command!, args, { cwd: root, encoding: "utf8" });
    if (result.status !== 0) failed.push(`The ${name} check found errors:\n${result.stdout}${result.stderr}`.trim());
}

if (failed.length) {
    console.error(`${failed.join("\n\n")}\n\nBefore you stop, fix these errors.`);
    process.exit(GIVE_ERRORS_TO_THE_AGENT);
}
