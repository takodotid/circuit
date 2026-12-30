#!/usr/bin/env bun
// Checks that the tests run the code of each file in src: `bun run test`.

import { readFileSync } from "node:fs";
import { join } from "node:path";

type Coverage = { file: string; lines: number; run: number; functions: number; called: number; missed: number[] };

const MIN_PERCENT = { lines: 95, functions: 90 };
const RUNS_WITHOUT_TESTS = new Set(["src/studio/app/src/main.ts", "src/studio/app/vite.config.ts"]);
const PERCENT = 100;
const root = join(import.meta.dir, "..");

const read = (text: string): Coverage[] =>
    text
        .split("end_of_record")
        .filter((record) => record.includes("SF:"))
        .map((record) => {
            const count = (key: string) => Number(new RegExp(`^${key}:(\\d+)`, "m").exec(record)?.[1] ?? 0);
            return {
                file: /^SF:(.*)$/m.exec(record)![1]!,
                lines: count("LF"),
                run: count("LH"),
                functions: count("FNF"),
                called: count("FNH"),
                missed: [...record.matchAll(/^DA:(\d+),0$/gm)].map((match) => Number(match[1])),
            };
        });

const ranges = (lines: readonly number[]): string => {
    const found: [number, number][] = [];
    for (const line of lines) {
        const last = found.at(-1);
        if (last?.[1] === line - 1) last[1] = line;
        else found.push([line, line]);
    }
    return found.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(", ");
};

const hasCode = (file: string): boolean =>
    new Bun.Transpiler({ loader: "ts" })
        .transformSync(readFileSync(join(root, file), "utf8"))
        .replace(/^(?:import|export) .*$|^export \{[^}]*\};?$/gm, "")
        .trim() !== "";

const problemsOf = (covered: ReadonlyMap<string, Coverage>, file: string): string[] => {
    const found = covered.get(file);
    if (!found) return hasCode(file) ? [`${file}: no test runs this file.`] : [];

    const problems: string[] = [];
    if (PERCENT * found.run < MIN_PERCENT.lines * found.lines)
        problems.push(`${file}: the tests run ${found.run} of ${found.lines} lines. No test runs these lines: ${ranges(found.missed)}.`);
    if (PERCENT * found.called < MIN_PERCENT.functions * found.functions)
        problems.push(`${file}: the tests call ${found.called} of ${found.functions} functions.`);
    return problems;
};

const report = readFileSync(join(root, "node_modules/.cache/coverage/lcov.info"), "utf8");
const covered = new Map(read(report).map((entry) => [entry.file, entry]));

const files = [...new Bun.Glob("src/**/*.ts").scanSync(root)].filter(
    (file) => !/\.(?:generated|d)\.ts$/.test(file) && !RUNS_WITHOUT_TESTS.has(file)
);
const problems = files.toSorted().flatMap((file) => problemsOf(covered, file));
if (problems.length) {
    console.log(
        `Tests must run a minimum of ${MIN_PERCENT.lines}% of the lines and ${MIN_PERCENT.functions}% of the functions of each file in src. Write the tests for these files:\n${problems.join("\n")}`
    );
    process.exit(1);
}
