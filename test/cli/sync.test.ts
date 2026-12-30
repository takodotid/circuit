import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyncCommand } from "../../src/cli/sync";
import type { SyncAnswers } from "../../src/cli/sync";
import type { SyncPlan, SyncTarget } from "../../src/integrations/sync";

/** A target whose plans come one after another from `plans`, and which counts what it was sent. */
function fakeTarget(plans: SyncPlan[]): SyncTarget & { sent: SyncPlan[] } {
    const sent: SyncPlan[] = [];
    let next = 0;

    return {
        name: "Fake",
        heading: "Fake",
        where: "Fake at https://fake.example.com",
        sent,
        plan: async () => plans[Math.min(next++, plans.length - 1)]!,
        send: async (plan) => {
            sent.push(plan);
        },
    };
}

const nothing: SyncPlan = { changes: [], summary: [], leftAlone: ["printer: not in the project, left as it is."] };
const something: SyncPlan = {
    changes: [{ sign: "~", what: "edge-01", details: ['description: "old" to "new"'] }],
    summary: [],
    leftAlone: [],
};

const answers = (overrides: Partial<SyncAnswers>): SyncAnswers => ({
    confirmed: false,
    interactive: true,
    ask: async () => {
        throw new Error("asked");
    },
    ...overrides,
});

test("nothing to change: says so, asks nothing, sends nothing", async () => {
    const target = fakeTarget([nothing]);
    expect(await SyncCommand.apply(target, answers({}))).toBe("matches");
    expect(target.sent).toEqual([]);
});

test("the answer No sends nothing; without a person and without --confirm, nothing is sent either", async () => {
    const asked: string[] = [];
    const declined = fakeTarget([something]);
    expect(await SyncCommand.apply(declined, answers({ ask: async (question) => (asked.push(question), false) }))).toBe("declined");
    expect(asked).toEqual(["Send these changes to Fake?"]);
    expect(declined.sent).toEqual([]);

    const script = fakeTarget([something]);
    expect(await SyncCommand.apply(script, answers({ interactive: false }))).toBe("not-sent");
    expect(script.sent).toEqual([]);
});

test("after sending it reads and plans again: nothing left is done, something left fails", async () => {
    const done = fakeTarget([something, nothing]);
    expect(await SyncCommand.apply(done, answers({ confirmed: true, interactive: false }))).toBe("sent");
    expect(done.sent).toEqual([something]);

    const stuck = fakeTarget([something, something]);
    expect(await SyncCommand.apply(stuck, answers({ ask: async () => true }))).toBe("left");
});

test("the plan reads + make, ~ change with each field, - delete, then the counts and what is left alone", () => {
    const lines = SyncCommand.text("NetBox", {
        changes: [
            { sign: "+", what: "dcim/devices edge-02", details: [] },
            { sign: "~", what: "dcim/interfaces edge-01/sfp28-2", details: ['description: null to "edge-02 25g-1"'] },
            { sign: "-", what: "dcim/devices edge-old", details: [] },
        ],
        summary: ["dcim/devices: 1 to create, 0 to change, 1 to delete"],
        leftAlone: ["BGP sessions (2): NetBox has no place for them without a plugin."],
    });

    expect(lines.join("\n")).toBe(
        [
            "NetBox: 3 change(s)",
            "  + dcim/devices edge-02",
            "  ~ dcim/interfaces edge-01/sfp28-2",
            '      description: null to "edge-02 25g-1"',
            "  - dcim/devices edge-old",
            "",
            "  dcim/devices: 1 to create, 0 to change, 1 to delete",
            "",
            "Left alone:",
            "  BGP sessions (2): NetBox has no place for them without a plugin.",
        ].join("\n")
    );
});

// Inside a git hook, such as this repository's own, git's variables point every git command at this repository instead of the test's.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

const CLI = join(import.meta.dir, "..", "..", "src", "cli", "index.ts");
const root = realpathSync(mkdtempSync(join(tmpdir(), "circuit-sync-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const circuit = (...args: string[]) => {
    const env = { ...process.env, CIRCUIT_HOME: join(root, "home"), CIRCUIT_LOCAL: "1" };
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: "utf8", env });
    return { status, output: stdout + stderr };
};

test("a feature not tested yet stops validate, but not a command that sends nothing to a device", () => {
    writeFileSync(
        join(root, "circuit.ts"),
        `export const as64500 = circuit({
    asn: 64500,
    sites: { lab: {} },
    prefixes: { ours: { v4: "198.51.100.0/24" } },
    communities: { blackhole: { code: 666 } },
    integrations: { prometheus: { targets: "targets.json" } },
});
`
    );
    mkdirSync(join(root, "sites"));
    // Only `syn_proxy` is 🧪 here.
    writeFileSync(
        join(root, "sites", "fw-01.ts"),
        `import { as64500 } from "../circuit";

export default as64500.device({
    name: "fw-01",
    site: "lab",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "10.0.0.1", user: "netops" },
    system: { users: { netops: { role: "admin", password: secret("FW_01_NETOPS_PASSWORD") } } },
    interfaces: { ethernet: { "10g-1": { description: "Upstream", addresses: ["203.0.113.2/30"] } } },
    firewall: {
        flood_limits: [
            { if: { in_interface: "10g-1", dst: "198.51.100.0/24" }, limits: { tcp_syn: { pps: 2000, then: "syn_proxy" } } },
        ],
    },
    monitoring: { snmp: { community: secret("FW_01_SNMP_COMMUNITY") } },
});
`
    );
    const untested = "firewall.flood_limits[0].limits.tcp_syn.then syn_proxy is not tested on a real device yet";

    const validate = circuit("validate");
    expect(validate.output).toContain(untested);
    expect(validate.output).toContain("1 error(s).");
    expect(validate.status).toBe(1);

    const sync = circuit("sync", "prometheus", "--confirm");
    expect(sync.output).toContain(untested);
    expect(sync.output).toContain("Prometheus matches the project now.");
    expect(sync.status).toBe(0);
    expect(readFileSync(join(root, "targets.json"), "utf8")).toContain("10.0.0.1");

    expect(circuit("addresses").status).toBe(0);
    expect(circuit("communities").status).toBe(0);
}, 30_000);
