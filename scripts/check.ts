#!/usr/bin/env bun
// Runs the checks of the repo at the same time: `bun run check [--again] [name...]`.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { repoFiles, root } from "./text/files";

type Result = { name: string; passed: boolean; seconds: number; output: string };

const CHECKS = [
    "typecheck:docs",
    "typecheck:studio",
    "lint:code",
    "lint:unused",
    "lint:prose",
    "format:check",
    "lint:text",
    "typecheck:repo",
    "lint:comments",
    "build:binary",
    "test",
];
const NEED_STUDIO = new Set(["test", "build:binary"]);

const GIGABYTE = 1_073_741_824;
const GIGABYTES_FOR_EACH_CHECK = 2.5;
const SECOND_MS = 1000;
const JSON_INDENT = 4;
const STUDIO = join(root, "src", "studio", "assets.generated.ts");
const PASSED = join(root, "node_modules", ".cache", "circuit", "checks.json");

const inCi = Boolean(process.env.CI);

const again = process.argv.includes("--again");
const names = process.argv.slice(2).filter((argument) => argument !== "--again");
const unknown = names.filter((name) => !CHECKS.some((check) => check === name || check.startsWith(`${name}:`)));
if (unknown.length) {
    console.error(`There is no check with the name ${unknown.join(", ")}. The checks are: ${CHECKS.join(", ")}.`);
    process.exit(1);
}
const selected = CHECKS.filter((check) => !names.length || names.some((name) => check === name || check.startsWith(`${name}:`)));

/** If the files, the packages, and Bun are the same, a check gives the same result again. */
const stateOfRepo = (): string => {
    const hash = createHash("sha256").update(Bun.version);
    for (const folder of ["node_modules", "docs/node_modules", ".vale/styles"]) {
        const path = join(root, folder);
        hash.update(`${folder} ${existsSync(path) ? statSync(path).mtimeMs : 0}\n`);
    }
    for (const file of repoFiles()) hash.update(`${file}\n`).update(readFileSync(join(root, file)));
    return hash.digest("hex");
};

const readPassed = (): Record<string, string> => {
    try {
        return JSON.parse(readFileSync(PASSED, "utf8")) as Record<string, string>;
    } catch {
        return {};
    }
};

const run = (name: string): Promise<Result> =>
    new Promise((done) => {
        const started = Date.now();
        const child = spawn("bun", ["run", name], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
        const output: Buffer[] = [];
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => output.push(chunk));
        child.on("close", (code) =>
            done({ name, passed: code === 0, seconds: (Date.now() - started) / SECOND_MS, output: Buffer.concat(output).toString("utf8") })
        );
    });

const show = ({ name, passed, seconds, output }: Result) => {
    console.log(`${passed ? "✔" : "✘"} ${name} (${seconds.toFixed(1)} s)`);
    if (!passed) console.log(output.trimEnd());
};

const stop = (failed: readonly Result[]) => {
    if (!failed.length) return;
    console.log(`\nThese checks found errors: ${failed.map(({ name }) => name).join(", ")}.`);
    process.exit(1);
};

const state = stateOfRepo();
const passed = again || inCi ? {} : readPassed();
const left = selected.filter((name) => passed[name] !== state);
if (left.length < selected.length)
    console.log(
        `These checks passed before, and no file is different: ${selected.filter((name) => !left.includes(name)).join(", ")}. To run them again, add \`--again\`.`
    );

if (left.length) {
    const studio = left.some((name) => NEED_STUDIO.has(name)) || !existsSync(STUDIO);
    const prepared = await Promise.all(["editor-types", ...(studio ? ["studio"] : [])].map(run));
    const failed = prepared.filter((result) => !result.passed);
    failed.forEach(show);
    stop(failed);
}

const results: Result[] = [];
const queue = left.filter((name) => name !== "test");
const workers = Math.max(1, Math.min(availableParallelism(), Math.floor(totalmem() / GIGABYTE / GIGABYTES_FOR_EACH_CHECK)));
const worker = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
        const result = await run(name);
        show(result);
        results.push(result);
    }
};
await Promise.all(Array.from({ length: workers }, worker));
if (left.includes("test")) {
    queue.push("test");
    await worker();
}

const sameState = stateOfRepo() === state;
if (!inCi && sameState) {
    const now = Object.fromEntries(results.filter((result) => result.passed).map(({ name }) => [name, state]));
    const kept = Object.fromEntries(Object.entries(readPassed()).filter(([name]) => !results.some((result) => result.name === name)));
    mkdirSync(dirname(PASSED), { recursive: true });
    writeFileSync(PASSED, `${JSON.stringify({ ...kept, ...now }, null, JSON_INDENT)}\n`);
}

stop(results.filter((result) => !result.passed));
