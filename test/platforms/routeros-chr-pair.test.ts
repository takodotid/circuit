import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BgpWait } from "../../src/platforms/bgp-wait";
import { Ssh } from "../../src/transport/ssh";

const edgeChr = process.env.CIRCUIT_TEST_CHR;
const cpeChr = process.env.CIRCUIT_TEST_CHR_B;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-pair-")));

const TEST_MS = 300_000;

const WAIT_MS = 60_000;

const POLL_MS = 3000;

const SECOND_MS = 1000;

const GTSM_WATCH_MS = 30_000;

const EDGE_PREFIX = "198.51.100.0/24";
const CPE_PREFIX = "203.0.113.0/24";
const DEFAULT_ROUTE = "0.0.0.0/0";

const BLOCK_B = "192.0.2.128/25";
const BLOCK_B_TABLE = "block-b";

const FAILING_APPLY_MS = TEST_MS + BgpWait.AFTER_APPLY.seconds * SECOND_MS;

const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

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

function bgp(device: string): { up: boolean; uptime: string } {
    const { status, output } = circuit("bgp", device);
    expect(status).toBe(0);

    const cells = output
        .split("\n")
        .map((line) => line.split("│").map((cell) => cell.trim()))
        .find((row) => row[1] === (device === "edge-01" ? "cpe-01" : "edge-01"));
    if (!cells) throw new Error(`circuit bgp ${device} shows no session`);

    const [, , state = "", , uptime = ""] = cells;
    return { up: state === "up", uptime };
}

function activeRoutes(device: string, prefix: string): number {
    const { status, output } = circuit("exec", device, `:put [:len [/ip route find where dst-address="${prefix}" and active]]`);
    expect(status).toBe(0);

    const count = output
        .split("\n")
        .map((line) => line.trim())
        .findLast((line) => /^\d+$/.test(line));
    if (count === undefined) throw new Error(`circuit exec ${device} printed no count`);
    return Number(count);
}

function eventually(check: () => boolean): boolean {
    const deadline = Date.now() + WAIT_MS;
    while (!check()) {
        if (Date.now() > deadline) return false;
        Bun.sleepSync(POLL_MS);
    }
    return true;
}

function seconds(uptime: string): number {
    const clock = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(uptime);
    if (!clock) throw new Error(`${uptime} is not an uptime of less than a day`);

    const [, hours, minutes, rest] = clock;
    return (Number(hours) * MINUTES_PER_HOUR + Number(minutes)) * SECONDS_PER_MINUTE + Number(rest);
}

async function onChr(chr: string, command: string): Promise<string> {
    const [host, port] = chr.split(":");
    const client = await Ssh.connect({ host: host!, port: Number(port), user: "operator", password: () => password });
    try {
        return await Ssh.exec(client, command);
    } finally {
        client.end();
    }
}

function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

type Edge = {
    neighbor?: string;
    gtsm?: boolean;
    exportRules: string;
    originated?: readonly string[];
    table?: { name: string; prefixes: readonly string[] };
};

function writeEdge({ neighbor = "", gtsm = true, exportRules, originated = [EDGE_PREFIX], table }: Edge): void {
    const [host, port] = edgeChr!.split(":");
    const staticRoutes = [
        ...originated.map((prefix) => `{ prefix: "${prefix}", blackhole: true }`),
        ...(table?.prefixes ?? []).map((prefix) => `{ prefix: "${prefix}", blackhole: true, routing_table: "${table!.name}" }`),
    ];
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
            "virtual-2": { description: "cpe-01", addresses: ["192.0.2.1/30"] },
        },
    },
    routing: {
        router_id: "192.0.2.1",
        ${table ? `tables: { "${table.name}": { description: "Its own way out" } },` : ""}
        static_routes: [${staticRoutes.join(", ")}],
        bgp: {
            asn: 64500,
            ${originated.length ? `originated_prefixes: ${JSON.stringify(originated)},` : ""}
            neighbors: {
                "cpe-01": {
                    address: "192.0.2.2",
                    remote_as: 64501,
                    role: "customer",
                    ${gtsm ? "ttl_security: true," : ""}
                    import_policy: "from-cpe",
                    export_policy: "to-cpe",
                    ${neighbor}
                },
            },
        },
        policies: {
            "from-cpe": [{ if: { prefix: "${CPE_PREFIX}" }, then: "accept" }, { then: "reject" }],
            "to-cpe": [${exportRules}],
        },
    },
});
`
    );
}

const ANNOUNCE_EDGE_PREFIX = `{ if: { prefix: "${EDGE_PREFIX}" }, then: "accept" }, { then: "reject" }`;

const ANNOUNCE_BOTH = `{ if: { prefix: "${EDGE_PREFIX}" }, then: "accept" }, { if: { prefix: "${BLOCK_B}" }, then: "accept" }, { then: "reject" }`;

describe.skipIf(!edgeChr || !cpeChr)("Two CHRs with links from port to port", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Two CHRs, linked port to port." } } });\n`);

        const [host, port] = cpeChr!.split(":");
        write(
            "sites/lab/cpe-01.ts",
            `import { lab } from "../../circuit";

export default lab.device({
    name: "cpe-01",
    site: "lab",
    platform: "routeros",
    model: "CHR",
    connection: { host: "${host}", port: ${port}, user: "operator" },
    system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    management: { allow: ["10.0.1.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.1.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ["192.0.2.2/30"] },
        },
    },
    routing: {
        router_id: "192.0.2.2",
        static_routes: [{ prefix: "${CPE_PREFIX}", blackhole: true }],
        bgp: {
            asn: 64501,
            originated_prefixes: ["${CPE_PREFIX}"],
            neighbors: {
                "edge-01": {
                    address: "192.0.2.1",
                    remote_as: 64500,
                    role: "provider",
                    ttl_security: true,
                    import_policy: "from-edge",
                    export_policy: "to-edge",
                },
            },
        },
        policies: {
            "from-edge": [{ then: "accept" }],
            "to-edge": [{ if: { prefix: "${CPE_PREFIX}" }, then: "accept" }, { then: "reject" }],
        },
    },
});
`
        );
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "After the two applies, with GTSM on the two sides, cpe-01 gets only a default route through an export that rejects all other routes",
        () => {
            writeEdge({ neighbor: "send_default_route: true,", exportRules: `{ then: "reject" }` });

            for (const device of ["edge-01", "cpe-01"]) {
                expect(circuit("diff", device).status).toBe(1);
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }

            expect(eventually(() => bgp("edge-01").up)).toBe(true);
            expect(eventually(() => activeRoutes("cpe-01", DEFAULT_ROUTE) === 1)).toBe(true);
            expect(activeRoutes("cpe-01", EDGE_PREFIX)).toBe(0);
        },
        TEST_MS
    );

    test(
        "The check after an apply finds the default route that the config continues to send",
        () => {
            writeEdge({ neighbor: `send_default_route: true, description: "AS64501",`, exportRules: `{ then: "reject" }` });

            const applied = circuit("apply", "edge-01", "--confirm");
            expect(applied.status).toBe(0);
            expect(applied.output).toContain("BGP: each session makes the announcements of its config again");
        },
        TEST_MS
    );

    test(
        "Each router gets the prefix that the other originates",
        () => {
            writeEdge({ exportRules: ANNOUNCE_EDGE_PREFIX });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            expect(eventually(() => activeRoutes("cpe-01", EDGE_PREFIX) === 1)).toBe(true);
            expect(eventually(() => activeRoutes("cpe-01", DEFAULT_ROUTE) === 0)).toBe(true);
            expect(activeRoutes("edge-01", CPE_PREFIX)).toBe(1);
            expect(bgp("edge-01").up).toBe(true);
        },
        TEST_MS
    );

    test(
        "The connection gets a new description, and its session does not restart",
        () => {
            expect(eventually(() => bgp("edge-01").up)).toBe(true);
            const before = seconds(bgp("edge-01").uptime);

            writeEdge({ exportRules: ANNOUNCE_EDGE_PREFIX, neighbor: `description: "AS64501, a description",` });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            const after = bgp("edge-01");
            expect(after.up).toBe(true);
            expect(seconds(after.uptime)).toBeGreaterThan(before);
        },
        TEST_MS
    );

    test(
        "When cpe-01 sends with TTL 1, edge-01 keeps the session down, and Circuit corrects cpe-01",
        async () => {
            const connection = '[find name="edge-01"]';
            expect(
                await onChr(
                    cpeChr!,
                    `/routing bgp connection disable ${connection}; /routing bgp connection set ${connection} local.ttl=1; /routing bgp connection enable ${connection}`
                )
            ).toBe("");

            expect(eventually(() => !bgp("edge-01").up)).toBe(true);
            const watchEnd = Date.now() + GTSM_WATCH_MS;
            while (Date.now() < watchEnd) {
                expect(bgp("edge-01").up).toBe(false);
                Bun.sleepSync(POLL_MS);
            }
            expect(activeRoutes("edge-01", CPE_PREFIX)).toBe(0);

            const drift = circuit("diff", "cpe-01");
            expect(drift.status).toBe(1);
            expect(drift.output).toContain("local.ttl=255");
            expect(circuit("apply", "cpe-01", "--confirm").status).toBe(0);
            expect(eventually(() => bgp("edge-01").up)).toBe(true);
        },
        TEST_MS
    );

    test(
        "The apply restarts a session, and the check after it finds the session with the same announcements as before",
        () => {
            writeEdge({ neighbor: "hold_time: 90,", exportRules: ANNOUNCE_EDGE_PREFIX });

            const started = Date.now();
            const applied = circuit("apply", "edge-01", "--confirm");
            const took = (Date.now() - started) / SECOND_MS;
            expect(applied.status).toBe(0);
            expect(applied.output).toContain("BGP: 1 session(s) were established before");
            expect(applied.output).toContain("BGP: all 1 established again");
            expect(applied.output).toContain("BGP: each session makes the announcements of its config again");

            expect(seconds(bgp("edge-01").uptime)).toBeLessThan(took);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        TEST_MS
    );

    test(
        "When the config stops an announcement, the check after the apply does not wait for it",
        () => {
            writeEdge({ neighbor: "hold_time: 90,", exportRules: ANNOUNCE_BOTH, originated: [EDGE_PREFIX, BLOCK_B] });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(eventually(() => activeRoutes("cpe-01", BLOCK_B) === 1)).toBe(true);

            writeEdge({ neighbor: "hold_time: 90,", exportRules: ANNOUNCE_EDGE_PREFIX, originated: [EDGE_PREFIX, BLOCK_B] });
            const applied = circuit("apply", "edge-01", "--confirm");
            expect(applied.status).toBe(0);
            expect(applied.output).toContain("BGP: each session makes the announcements of its config again");
            expect(applied.output).not.toContain("did not come back");

            expect(eventually(() => activeRoutes("cpe-01", BLOCK_B) === 0)).toBe(true);
            expect(activeRoutes("cpe-01", EDGE_PREFIX)).toBe(1);
        },
        TEST_MS
    );

    test(
        "If an apply loses an announcement of the config, the apply fails",
        () => {
            writeEdge({
                neighbor: `hold_time: 90, routing_table: "${BLOCK_B_TABLE}",`,
                exportRules: ANNOUNCE_BOTH,
                originated: [EDGE_PREFIX, BLOCK_B],
                table: { name: BLOCK_B_TABLE, prefixes: [BLOCK_B] },
            });

            const started = Date.now();
            const applied = circuit("apply", "edge-01", "--confirm");
            const took = (Date.now() - started) / SECOND_MS;
            expect(applied.status).toBe(1);
            expect(applied.output).toContain(
                `BGP session cpe-01 announced ${EDGE_PREFIX} before the apply, but not ${BgpWait.AFTER_APPLY.seconds} s after it. The config tells the session to announce the prefix`
            );

            expect(seconds(bgp("edge-01").uptime)).toBeLessThan(took);
            expect(eventually(() => activeRoutes("cpe-01", BLOCK_B) === 1)).toBe(true);
            expect(eventually(() => activeRoutes("cpe-01", EDGE_PREFIX) === 0)).toBe(true);
        },
        FAILING_APPLY_MS
    );

    test(
        "A session that moves back to the main routing table restarts, and announces from that table again",
        () => {
            writeEdge({ neighbor: "hold_time: 90,", exportRules: ANNOUNCE_BOTH, originated: [EDGE_PREFIX, BLOCK_B] });

            const started = Date.now();
            const applied = circuit("apply", "edge-01", "--confirm");
            const took = (Date.now() - started) / SECOND_MS;
            expect(applied.status).toBe(0);
            expect(applied.output).toContain("the session restarts");
            expect(applied.output).toContain("BGP: each session makes the announcements of its config again");

            expect(seconds(bgp("edge-01").uptime)).toBeLessThan(took);
            expect(eventually(() => activeRoutes("cpe-01", EDGE_PREFIX) === 1)).toBe(true);
            expect(activeRoutes("cpe-01", BLOCK_B)).toBe(1);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        TEST_MS
    );

    test(
        "The apply unsets the timers and the networks that are not in the config, and the export prints none of them",
        () => {
            writeEdge({ neighbor: "hold_time: 90, keepalive: 30,", exportRules: ANNOUNCE_BOTH, originated: [EDGE_PREFIX, BLOCK_B] });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);

            writeEdge({ exportRules: ANNOUNCE_BOTH, originated: [] });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            const exported = circuit("exec", "edge-01", "/routing bgp connection export");
            expect(exported.status).toBe(0);
            expect(exported.output).not.toMatch(/hold-time|keepalive-time|output\.network/);
            expect(eventually(() => activeRoutes("cpe-01", EDGE_PREFIX) === 0)).toBe(true);
            expect(eventually(() => bgp("edge-01").up)).toBe(true);
        },
        TEST_MS
    );

    test(
        "The apply resets the other connection properties that are not in the config, and the export prints only connect=yes",
        async () => {
            writeEdge({
                neighbor: `passive: true, multihop: true, local_address: "192.0.2.1", max_prefixes: 1000,`,
                gtsm: false,
                exportRules: ANNOUNCE_EDGE_PREFIX,
            });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(eventually(() => bgp("edge-01").up)).toBe(true);

            expect(
                await onChr(edgeChr!, '/routing bgp connection set [find name="cpe-01"] afi=ip input.limit-process-routes-ipv6=1000')
            ).toBe("");

            writeEdge({ exportRules: ANNOUNCE_EDGE_PREFIX });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            const exported = circuit("exec", "edge-01", "/routing bgp connection export");
            expect(exported.status).toBe(0);
            const unwrapped = exported.output.replace(/\\\r?\n\s*/g, "");
            expect(unwrapped).toContain("connect=yes");
            expect(unwrapped).not.toMatch(/listen|multihop|afi|local\.address|limit-process-routes/);
            expect(eventually(() => bgp("edge-01").up)).toBe(true);
            expect(eventually(() => activeRoutes("cpe-01", EDGE_PREFIX) === 1)).toBe(true);
        },
        TEST_MS
    );
});
