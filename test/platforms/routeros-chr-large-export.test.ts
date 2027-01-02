import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ssh } from "../../src/transport/ssh";

const chr = process.env.CIRCUIT_TEST_CHR;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-large-")));
const deviceFile = join(folder, "sites", "pop-1", "edge-01.ts");

const SSH_OUTPUT_BYTES = 2 * 1024 * 1024;

const RULES = 8000;
const DESCRIPTION_CHARS = 200;
const FIRST_PORT = 20_000;

const TEST_MS = 1_200_000;

const OUTPUT_BYTES = 64 * 1024 * 1024;

function circuit(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync("bun", [join(repo, "src", "cli", "index.ts"), ...args], {
        cwd: folder,
        encoding: "utf8",
        maxBuffer: OUTPUT_BYTES,
        env: { ...process.env, EDGE_01_PASSWORD: password },
    });
    const output = `${run.stdout}${run.stderr}`;
    console.log(`$ circuit ${args.join(" ")}\n${output.slice(0, 4000)}`);
    return { status: run.status, output };
}

async function onChr(command: string): Promise<string> {
    const [host, port] = chr!.split(":");
    const client = await Ssh.connect({ host: host!, port: Number(port), user: "operator", password: () => password });
    try {
        return await Ssh.exec(client, command);
    } finally {
        client.end();
    }
}

function replaced(text: string, from: string | RegExp, to: string | ((match: string, ...groups: string[]) => string)): string {
    const found = typeof from === "string" ? text.includes(from) : new RegExp(from).test(text);
    if (!found) throw new Error(`The edge router example no longer holds ${String(from)}. Adapt this test to it.`);
    return typeof to === "string" ? text.replace(from, to) : text.replace(from, to);
}

describe.skipIf(!chr)("A CHR with an export that is larger than the limit of SSH", () => {
    let example = "";

    beforeAll(() => {
        cpSync(join(repo, "examples", "edge-router"), folder, { recursive: true });
        const [host, port] = chr!.split(":");

        let text = readFileSync(deviceFile, "utf8");
        text = replaced(text, 'model: "CCR2216-1G-12XS-2XQ"', 'model: "CHR"');
        text = replaced(text, 'host: "10.0.0.1"', `host: "${host}", port: ${port}`);
        text = replaced(text, /\n\s*\/\/ #region edge-acl[\s\S]*?\/\/ #endregion edge-acl/, "");
        text = replaced(text, /\s*ingress_acl: "edge",/g, "");
        text = replaced(text, /"mgmt-1"/g, '"virtual-1"');
        text = replaced(text, /"sfp-(\d+)"/g, (_, n: string) => `"virtual-${Number(n) + 1}"`);

        example = text;
        writeFileSync(deviceFile, example);
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "After an apply, the plan is empty. If the group of a user cannot write the file, the user gets an error, not a plan",
        async () => {
            const filler = "x".repeat(DESCRIPTION_CHARS);
            const rules = Array.from(
                { length: RULES },
                (_, n) =>
                    `{ description: "Rule ${n} ${filler}", if: { family: "ipv4", protocol: "tcp", dst_port: ${FIRST_PORT + n} }, then: "drop" },`
            );
            let large = replaced(example, "rules: presets.bad_tcp_flags,", `rules: [...presets.bad_tcp_flags,\n${rules.join("\n")}\n],`);
            large = replaced(
                large,
                'users: { operator: { role: "admin", password: secret("EDGE_01_PASSWORD") } },',
                'users: { operator: { role: "admin", password: secret("EDGE_01_PASSWORD") }, reader: { role: "operator", password: secret("EDGE_01_PASSWORD") } },'
            );

            writeFileSync(deviceFile, large);
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            const size = await onChr(
                '/export file=circuit-chr-size; :put [/file get circuit-chr-size.rsc size]; /file remove [find name="circuit-chr-size.rsc"]'
            );
            expect(Number(size)).toBeGreaterThan(SSH_OUTPUT_BYTES);
            const after = circuit("diff", "edge-01");
            expect(after.output).toContain("edge-01 matches its config.");
            expect(after.status).toBe(0);

            writeFileSync(deviceFile, replaced(large, 'user: "operator"', 'user: "reader"'));
            const refused = circuit("diff", "edge-01");
            expect(refused.output).toContain("edge-01: The export through SSH stopped before its end");
            expect(refused.output).toContain('Set system.users.reader.role to "admin"');
            expect(refused.output).not.toContain("command(s) in");
            expect(await onChr(':put [:len [/file find name~"^circuit-read-"]]')).toBe("0");

            writeFileSync(deviceFile, example);
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        TEST_MS
    );
});
