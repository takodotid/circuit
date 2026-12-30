import { spawnSync } from "node:child_process";
import { join } from "node:path";

const modules = join(import.meta.dir, "..", "node_modules");

export const COMPILERS = {
    "TypeScript 7": join(modules, "typescript", "bin", "tsc"),
    "TypeScript 6": join(modules, "typescript-6", "bin", "tsc"),
} as const;

export const COMPILER_TIMEOUT_MS = 180_000;

/** One run checks all the projects, because TypeScript reads all its libraries again in each run. */
export function compilerErrors(compiler: keyof typeof COMPILERS, projects: readonly string[]): string {
    const run = spawnSync("bun", [COMPILERS[compiler], "--build", "--noEmit", "--force", ...projects], { encoding: "utf8" });
    return run.stdout + run.stderr || (run.status === 0 ? "" : `the compiler stopped with the exit code ${run.status}`);
}
