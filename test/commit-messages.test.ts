import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const COMMITLINT_MS = 30_000;

const commitlint = join(import.meta.dir, "..", "node_modules", ".bin", "commitlint");
const accepts = (message: string) => spawnSync("bun", [commitlint], { input: message, encoding: "utf8" }).status === 0;

test(
    "the commit check accepts a subject that is a command",
    () => {
        expect(accepts("fix(cli): add the name of the device to the error\n")).toBe(true);
    },
    COMMITLINT_MS
);

test(
    "the commit check rejects a subject that is a description",
    () => {
        expect(accepts("fix(cli): added the name of the device\n")).toBe(false);
        expect(accepts("fix(cli): the error has the name of the device\n")).toBe(false);
    },
    COMMITLINT_MS
);

test(
    "the commit check rejects a message without a scope, or with an unknown scope",
    () => {
        expect(accepts("fix: add the name of the device\n")).toBe(false);
        expect(accepts("fix(network): add the name of the device\n")).toBe(false);
    },
    COMMITLINT_MS
);

test(
    "the commit check rejects a message that names the tool that wrote it",
    () => {
        expect(accepts("fix(cli): add the name of the device\n\nCo-Authored-By: A tool <tool@example.com>\n")).toBe(false);
        expect(accepts("fix(cli): add the name of the device\n\nGenerated with a tool\n")).toBe(false);
    },
    COMMITLINT_MS
);

test(
    "the commit check rejects a message that is not in Simplified Technical English, but not a message of Renovate",
    () => {
        expect(accepts("fix(cli): add the name of the device\n\nThe error did not show the device.\n")).toBe(true);
        expect(accepts("fix(cli): add the name of the device\n\nIt's been broken for ages, so nobody could tell.\n")).toBe(false);
        expect(accepts("chore(deps): update dependency vite to v8.4.7\n")).toBe(true);
    },
    COMMITLINT_MS
);
