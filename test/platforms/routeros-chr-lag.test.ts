import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const edgeChr = process.env.CIRCUIT_TEST_CHR;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-lag-")));

const TEST_MS = 300_000;

const IN_BRIDGE = {
    "virtual-3": `{ description: "host-01", trunk_vlans: ["lab"] }`,
    "virtual-4": `{ description: "Lab hosts", access_vlan: "lab" }`,
};
const IN_LAG = {
    "virtual-3": `{ description: "host-01", in_lag: "lag-1" }`,
    "virtual-4": `{ description: "Lab hosts", in_lag: "lag-1" }`,
};

function circuit(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync("bun", [join(repo, "src", "cli", "index.ts"), ...args], {
        cwd: folder,
        encoding: "utf8",
        env: { ...process.env, OPERATOR_PASSWORD: password },
    });
    const output = `${run.stdout}${run.stderr}`;
    console.log(`$ circuit ${args.join(" ")}\n${output}`);
    return { status: run.status, output };
}

function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

function writeEdge(ports: { "virtual-3": string; "virtual-4": string }): void {
    const [host, port] = edgeChr!.split(":");
    const lag = Object.values(ports).some((settings) => settings.includes("in_lag"))
        ? `lag: { "lag-1": { description: "host-01", trunk_vlans: ["lab"] } },`
        : "";
    write(
        "sites/lab/edge-01.ts",
        `import { lab } from "../../circuit";

export default lab.device({
    name: "edge-01",
    site: "lab",
    platform: "routeros",
    model: "CHR",
    connection: { host: "${host}", port: ${port}, user: "operator" },
    system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    management: { allow: ["10.0.0.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-3": ${ports["virtual-3"]},
            "virtual-4": ${ports["virtual-4"]},
        },
        ${lag}
    },
    switching: { vlans: { lab: { id: 10 } } },
});
`
    );
}

function converges(): void {
    expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
    expect(circuit("diff", "edge-01").status).toBe(0);
    circuit("exec", "edge-01", "/interface bridge port print terse", "/interface bonding print terse");
}

describe.skipIf(!edgeChr)("The ports of a CHR move between the bridge and a LAG", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "A CHR." } } });\n`);
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "Each move is one apply, and then the diff has no changes",
        () => {
            writeEdge(IN_BRIDGE);
            converges();

            writeEdge(IN_LAG);
            converges();

            writeEdge({ ...IN_LAG, "virtual-4": IN_BRIDGE["virtual-4"] });
            converges();
            writeEdge(IN_LAG);
            converges();

            writeEdge(IN_BRIDGE);
            converges();
        },
        TEST_MS
    );
});
