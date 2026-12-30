import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "src", "cli", "index.ts");
const SLOW_START_MS = 30_000;

let folder = "";

const circuit = (...args: string[]) => {
    const result = spawnSync(process.execPath, [CLI, ...args], {
        cwd: folder,
        encoding: "utf8",
        env: { ...process.env, CIRCUIT_LOCAL: "1", CIRCUIT_HOME: join(folder, "home") },
    });
    return { output: result.stdout + result.stderr, status: result.status };
};

beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "circuit-arguments-"));
    cpSync(join(import.meta.dir, "..", "..", "examples", "single-site"), folder, { recursive: true });
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

test(
    "Circuit rejects a number that is not in the range of its option",
    () => {
        const rollback = circuit("apply", "router", "--rollback", "0");
        expect(rollback.output).toContain("Give an integer for the minutes, such as 10. The minimum is 1.");
        expect(rollback.status).toBe(1);

        expect(circuit("nat", "lookup", "198.51.100.7", "65536").output).toContain("Give a port from 1 to 65535");
    },
    SLOW_START_MS
);

test(
    "Circuit rejects `--vdom` together with `--global`",
    () => {
        const both = circuit("exec", "router", "/ip address print", "--vdom", "root", "--global");
        expect(both.output).toContain("cannot be used with option");
        expect(both.status).toBe(1);
    },
    SLOW_START_MS
);

test(
    "`--file` selects the secrets file before and after the subcommand",
    () => {
        mkdirSync(join(folder, ".circuit"), { recursive: true });
        writeFileSync(join(folder, ".circuit", "lab-secrets"), 'LAB_TOKEN="op://Network/Lab/token"\n');

        expect(circuit("secrets", "list", "--file", ".circuit/lab-secrets").output).toContain("LAB_TOKEN");
        expect(circuit("secrets", "--file", ".circuit/lab-secrets", "list").output).toContain("LAB_TOKEN");
    },
    SLOW_START_MS
);
