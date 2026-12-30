#!/usr/bin/env bun
// Checks the comments of each file: `bun scripts/text/comments-of.ts [path...]`.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkComments } from "./comments";
import { filesIn, root } from "./files";

const wrong = filesIn(process.argv.slice(2)).flatMap((file) => checkComments(file, readFileSync(join(root, file), "utf8")));
for (const message of wrong) console.log(message);
if (wrong.length) process.exit(1);
