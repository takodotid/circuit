import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userFrames } from "../../src/config/merge";
import { Project, ProjectError } from "../../src/project";

const stack = (...frames: string[]) => Object.assign(new Error(), { stack: ["Error: x", ...frames].join("\n") });

test("a stack frame out of a function gives only the file, without the word at", () => {
    expect(userFrames(stack("    at /tmp/net/sites/home/cpe-01.ts:3:16"))).toEqual(["/tmp/net/sites/home/cpe-01.ts:3"]);
    expect(userFrames(stack("    at /tmp/my net/sites/cpe-01.ts:3:16"))).toEqual(["/tmp/my net/sites/cpe-01.ts:3"]);
});

test("Circuit reads a stack frame in a function, and a stack frame with a Windows path", () => {
    expect(userFrames(stack("    at part (/tmp/net/lib/tenancy.ts:12:5)"))).toEqual(["/tmp/net/lib/tenancy.ts:12"]);
    expect(userFrames(stack("    at C:\\net\\sites\\home\\cpe-01.ts:3:16"))).toEqual(["C:\\net\\sites\\home\\cpe-01.ts:3"]);
    expect(userFrames(stack("    at part (C:\\net\\lib\\tenancy.ts:12:5)"))).toEqual(["C:\\net\\lib\\tenancy.ts:12"]);
});

test("Circuit ignores the stack frames of Circuit in all formats", () => {
    const own = decodeURIComponent(new URL("../../src/config/merge.ts", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");
    expect(userFrames(stack(`    at ${own}:30:1`, `    at merge (${own}:40:2)`, "    at /tmp/net/circuit.ts:5:1"))).toEqual([
        "/tmp/net/circuit.ts:5",
    ]);
});

test("a file name in the message of the error is not a stack frame", () => {
    const message = `Error: interfaces.ethernet.qsfp-5.description has two values: "ix-sw-01 40GE1/0/5" in /tmp/net/sites/ix-1/ix-sw-02.ts:7, and "Fastly, AS54113" in /tmp/net/members/fastly.ts:5.`;

    expect(userFrames(Object.assign(new Error(), { stack: `${message}\n    at /tmp/net/sites/ix-1/ix-sw-02.ts:7:16` }))).toEqual([
        "/tmp/net/sites/ix-1/ix-sw-02.ts:7",
    ]);
});

test("a member with the port of a switch gives one error, at the file of the switch", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-stack-frames-")));
    cpSync(join(import.meta.dir, "..", "..", "examples", "internet-exchange"), folder, { recursive: true });
    writeFileSync(
        join(folder, "members", "fastly.ts"),
        [
            'import { ix_1 } from "../sites/ix-1/site";',
            "",
            "export const fastly = {",
            "    parts: {",
            '        "ix-sw-02": part("device", {',
            '            interfaces: { ethernet: { "qsfp-5": { ...ix_1.member_port, description: "Fastly, AS54113" } } },',
            "        }),",
            "    },",
            "};",
        ].join("\n")
    );
    writeFileSync(
        join(folder, "members", "index.ts"),
        [
            'import { cloudflare } from "./cloudflare";',
            'import { fastly } from "./fastly";',
            'import { google } from "./google";',
            "",
            "export const members = merge([cloudflare, google, fastly]);",
        ].join("\n")
    );

    try {
        const error = await Project.read(folder).then(
            () => undefined,
            (error_: unknown) => error_
        );

        expect(error).toBeInstanceOf(ProjectError);
        expect((error as ProjectError).lines).toEqual([
            'sites/ix-1/ix-sw-02.ts:5: interfaces.ethernet.qsfp-5.description has two values: "ix-sw-01 40GE1/0/5" in sites/ix-1/ix-sw-02.ts:5, and "Fastly, AS54113" in members/fastly.ts:5. A name can have only one value. Change one of the names, or make the two values the same.',
        ]);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});
