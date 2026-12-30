#!/usr/bin/env bun
// Checks that text is in Simplified Technical English: `bun run lint:text [path...]`.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { filesIn, isAcademy, root } from "./files";
import type { Passage } from "./passages";
import { passagesOf } from "./passages";
import { check, unusedWords } from "./rules";

const PASS_PERCENT = 90;
const PERCENT = 100;

const RULES_WITHOUT_EXCEPTIONS = new Set(["7.3"]);

const paths = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
const showAll = process.argv.includes("--all");
const files = filesIn(paths);

const commentsOfCode = (file: string, passages: Passage[]) =>
    file.endsWith(".md") ? [] : passages.filter(({ kind }) => kind === "comment");

const total = { sentences: 0, wrong: 0, failed: 0 };
for (const file of files) {
    const passages = passagesOf(file, readFileSync(join(root, file), "utf8"));
    const { sentences, wrong, findings } = check(isAcademy(file) ? commentsOfCode(file, passages) : passages);
    if (!sentences) continue;

    const score = PERCENT * (1 - wrong / sentences);
    total.sentences += sentences;
    total.wrong += wrong;
    const strict = findings.filter(({ rule }) => RULES_WITHOUT_EXCEPTIONS.has(rule));
    for (const { line, rule, message } of strict) console.log(`${file}:${line} rule ${rule}: ${message}`);
    if (score < PASS_PERCENT || strict.length) total.failed++;
    if (score >= PASS_PERCENT && !showAll) continue;

    console.log(`${file}: ${score.toFixed(1)}% of ${sentences} sentences`);
    if (paths.length) for (const { line, rule, message } of findings) console.log(`  ${file}:${line} rule ${rule}: ${message}`);
}

const score = PERCENT * (1 - total.wrong / Math.max(total.sentences, 1));
console.log(
    `${score.toFixed(1)}% of ${total.sentences} sentences obey the rules. ${total.failed} of ${files.length} files are below ${PASS_PERCENT}% or have an incorrect caution.`
);

const unused = paths.length ? [] : unusedWords();
if (unused.length) console.log(`No text has these words. Remove them from scripts/text/words/: ${unused.join(", ")}`);

if (total.failed || unused.length) process.exit(1);
