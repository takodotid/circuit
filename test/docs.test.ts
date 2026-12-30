import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EditorTypes } from "../src/cli/editor-types";

const COMPILER_TIMEOUT_MS = 30_000;
const root = join(import.meta.dir, "..");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "circuit-docs-")));
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The first line of a block gives its position, such as `// edge-01.ts, in routing.bgp`. */
const LOCATION = /^(?:\/\/ ([\w./-]+\.ts)?,? ?(?:[Ii]n ([\w-]+(?:\.[\w-]+)*))?)?/;
const WRITE_LOCATION =
    "If the block is not the top level of a device, write its position on the first line: `// edge-01.ts, in routing.bgp`, or `// circuit.ts`.";

const NETWORK = `declare function network<
    const Sites extends Readonly<Record<string, import("circuit").Site>> = {},
    const Own = {},
    const C = undefined,
    const P extends import("circuit").Prefixes = {},
>(settings: Partial<import("circuit").NetworkSettings<Sites, number, Own, C, P>>): void;
`;

const ANY_NETWORK = `export const as64500 = circuit({ asn: 64500, sites: {} as Record<string, import("circuit").Site> });\n`;

type Block = { page: string; line: number; fragment: boolean; located: boolean };

const blocks = new Map<string, Block>();

const pages = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "docs/*.md", "README.md"], {
    cwd: root,
    encoding: "utf8",
})
    .stdout.split("\n")
    .filter(Boolean);

function write(file: string, text: string) {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    writeFileSync(join(scratch, file), text);
}

function writePage(page: string): string[] {
    const text = readFileSync(join(root, page), "utf8");
    const wrong: string[] = [];
    const files = new Set<string>();

    for (const match of text.matchAll(/^```ts\b.*\n([\s\S]*?)^```$/gm)) {
        const line = text.slice(0, match.index).split("\n").length;
        const code = match[1]!;
        const [, file, path] = LOCATION.exec(code)!;
        const body = code.replace(/^(\/\/.*)?\n/gm, "");

        if (/^(import|export) /.test(body)) {
            const name = file ?? `${line}.ts`;
            if (files.has(name)) wrong.push(`${page}:${line + 1}: a different block of this page is ${name}. Show the file one time.`);
            files.add(name);
            write(`${page}/${name}`, code);
            blocks.set(`${page}/${name}`, { page, line, fragment: false, located: true });
            continue;
        }

        const list = body.startsWith("{");
        let start: string;
        if (file === "circuit.ts") {
            if (path || list) {
                wrong.push(`${page}:${line + 1}: a block of circuit.ts has no position in the file. Write only \`// circuit.ts\`.`);
                continue;
            }
            start = "network({";
        } else {
            if (list && !path) {
                wrong.push(
                    `${page}:${line + 1}: write the list that contains these items: \`// edge-01.ts, in routing.policies.transit-import\`.`
                );
                continue;
            }
            const type = (path ?? "")
                .split(".")
                .filter(Boolean)
                .reduce((at, key) => `Extract<${at}, object>[${JSON.stringify(key)}]`, `import("circuit").DevicePart`);
            start = list ? `export const fragment: ${type} = [` : `export const fragment: Partial<${type}> = {`;
        }
        const end = `${list ? "]" : "}"}${file === "circuit.ts" ? ")" : ""};\n`;
        write(`${page}/${line}.ts`, `${start}\n${code}${end}`);
        blocks.set(`${page}/${line}.ts`, { page, line, fragment: true, located: Boolean(file || path) });
    }

    if (!files.has("circuit.ts")) write(`${page}/circuit.ts`, ANY_NETWORK);
    return wrong;
}

test(
    "each TypeScript block in docs/ and README.md agrees with the types of the language",
    () => {
        EditorTypes.write(scratch);
        writeFileSync(join(scratch, "tsconfig.json"), EditorTypes.TSCONFIG);
        writeFileSync(join(scratch, "network.d.ts"), NETWORK);
        const wrong = pages.flatMap(writePage);

        const run = spawnSync("bun", [tsc, "--noEmit", "--pretty", "false", "-p", scratch], { cwd: scratch, encoding: "utf8" });
        const errors = [...(run.stdout + run.stderr).matchAll(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*(?:\n {2}.*)*)/gm)];
        if (run.status !== 0 && errors.length === 0) wrong.push(run.stdout + run.stderr);

        for (const [, file, at, column, code, message] of errors) {
            const block = blocks.get(file!);
            if (!block) {
                wrong.push(`${file}:${at}:${column}: ${code}: ${message}`);
                continue;
            }
            if (block.fragment ? code === "TS2304" : code === "TS2307" && !message!.includes("circuit'")) continue;
            const where =
                block.fragment && at === "1" ? `${block.line + 1}` : `${block.line + Number(at) - (block.fragment ? 1 : 0)}:${column}`;
            wrong.push(`${block.page}:${where}: ${code}: ${message}${block.located ? "" : `\n  ${WRITE_LOCATION}`}`);
        }

        expect(wrong).toEqual([]);
    },
    COMPILER_TIMEOUT_MS
);
