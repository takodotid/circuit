import { afterAll, afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PortNumbering } from "../../src/cli/port-numbering";
import { SyncCommand } from "../../src/cli/sync";
import type { SyncAnswers } from "../../src/cli/sync";
import type { SyncPlan, SyncTarget } from "../../src/integrations/sync";
import { removeGitVariables } from "./git-variables";
import type { Answer } from "./terminal";
import { circuit as inProcess, newFolder, removeFolders } from "./terminal";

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

const nothing: SyncPlan = { changes: [], summary: [], leftAlone: ["printer: this device is not in the project."] };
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

test("without changes, sync does not show a question and does not send data", async () => {
    const target = fakeTarget([nothing]);
    expect(await SyncCommand.apply(target, answers({}))).toBe("matches");
    expect(target.sent).toEqual([]);
});

test("sync sends no changes if you reject them, or without a terminal and `--confirm`", async () => {
    const asked: string[] = [];
    const declined = fakeTarget([something]);
    expect(await SyncCommand.apply(declined, answers({ ask: async (question) => (asked.push(question), false) }))).toBe("declined");
    expect(asked).toEqual(["Send these changes to Fake?"]);
    expect(declined.sent).toEqual([]);

    const script = fakeTarget([something]);
    expect(await SyncCommand.apply(script, answers({ interactive: false }))).toBe("not-sent");
    expect(script.sent).toEqual([]);
});

test("sync makes a second plan after it sends the changes, and that plan must be empty", async () => {
    const done = fakeTarget([something, nothing]);
    expect(await SyncCommand.apply(done, answers({ confirmed: true, interactive: false }))).toBe("sent");
    expect(done.sent).toEqual([something]);

    const stuck = fakeTarget([something, something]);
    expect(await SyncCommand.apply(stuck, answers({ ask: async () => true }))).toBe("left");
});

test("the plan shows each change with a sign, then the totals, and then the items that do not change", () => {
    const lines = SyncCommand.text("NetBox", {
        changes: [
            { sign: "+", what: "dcim/devices edge-02", details: [] },
            { sign: "~", what: "dcim/interfaces edge-01/sfp28-2", details: ['description: null to "edge-02 sfp-1"'] },
            { sign: "-", what: "dcim/devices edge-old", details: [] },
        ],
        summary: ["dcim/devices: 1 to add, 0 to change, 1 to delete"],
        leftAlone: ["BGP sessions (2): NetBox cannot contain them without a plugin."],
    });

    expect(lines.join("\n")).toBe(
        [
            "NetBox: 3 change(s)",
            "  + dcim/devices edge-02",
            "  ~ dcim/interfaces edge-01/sfp28-2",
            '      description: null to "edge-02 sfp-1"',
            "  - dcim/devices edge-old",
            "",
            "  dcim/devices: 1 to add, 0 to change, 1 to delete",
            "",
            "Circuit does not change these items:",
            "  BGP sessions (2): NetBox cannot contain them without a plugin.",
        ].join("\n")
    );
});

removeGitVariables();

const CLI = join(import.meta.dir, "..", "..", "src", "cli", "index.ts");
const root = realpathSync(mkdtempSync(join(tmpdir(), "circuit-sync-")));
afterEach(() => mock.restore());
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterAll(removeFolders);

const circuit = (...args: string[]) => {
    const env = { ...process.env, CIRCUIT_HOME: join(root, "home"), CIRCUIT_LOCAL: "1" };
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: "utf8", env });
    return { status, output: stdout + stderr };
};

test("an experimental feature stops only the commands that prepare a config for a device", () => {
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
    interfaces: { ethernet: { "sfp-5": { description: "Upstream", addresses: ["203.0.113.2/30"] } } },
    firewall: {
        flood_limits: [
            { if: { in_interface: "sfp-5", dst: "198.51.100.0/24" }, limits: { tcp_syn: { pps: 2000, then: "syn_proxy" } } },
        ],
    },
    monitoring: { snmp: { community: secret("FW_01_SNMP_COMMUNITY") } },
});
`
    );
    PortNumbering.record(root);
    const untested = "firewall.flood_limits[0].limits.tcp_syn.then syn_proxy is not tested on a real device.";

    const validate = circuit("validate");
    expect(validate.output).toContain(untested);
    expect(validate.output).toContain("1 error(s).");
    expect(validate.status).toBe(1);

    const sync = circuit("sync", "prometheus", "--confirm");
    expect(sync.output).toContain(untested);
    expect(sync.output).toContain("Circuit sent the changes, and Prometheus matches the project.");
    expect(sync.status).toBe(0);
    expect(readFileSync(join(root, "targets.json"), "utf8")).toContain("10.0.0.1");

    expect(circuit("addresses").status).toBe(0);
    expect(circuit("communities").status).toBe(0);
}, 30_000);

describe("`circuit sync`", () => {
    const PROMETHEUS = 'prometheus: { targets: "targets.json" }';
    const LIBRENMS = 'librenms: { url: "https://librenms.example.com", api_token: secret("LIBRENMS_API_TOKEN") }';
    const PEERINGDB = 'peeringdb: { api_key: secret("PEERINGDB_API_KEY") }';

    const project = (...networks: string[]) =>
        newFolder({ "circuit.ts": networks.map((fields, at) => `export const net${at} = circuit({ sites: {}, ${fields} });\n`).join("") });
    const sync = (folder: string, args: string[], answers?: Answer[]) =>
        inProcess(folder, ["sync", ...args], {
            ...(answers ? { answers } : {}),
            environment: { LIBRENMS_API_TOKEN: "token", PEERINGDB_API_KEY: "key" },
        });
    const answering = (answer: (url: string) => Response) =>
        spyOn(globalThis, "fetch").mockImplementation((async (url: unknown) => answer(String(url))) as unknown as typeof fetch);

    test("shows the systems of the project, and does not let you select the others", async () => {
        const folder = project(`integrations: { ${PROMETHEUS} }`);
        const { output, exitCode } = await sync(folder, [], ["Prometheus", true]);
        expect(output).toContain("? Select a system.\n  NetBox (not in circuit.ts)\n");
        expect(output).toContain("? Send these changes to Prometheus?");
        expect(output).toContain("✔ Circuit sent the changes, and Prometheus matches the project.");
        expect(exitCode).toBe(0);
        expect(readFileSync(join(folder, "targets.json"), "utf8")).toBe("[]\n");
    });

    test("does not write a file if you do not agree, and a script stops with an error", async () => {
        const folder = () => project(`integrations: { ${PROMETHEUS} }`);
        const declined = await sync(folder(), ["prometheus"], [false]);
        expect(declined.output).toContain("Circuit did not send the changes.");
        expect(declined.exitCode).toBe(0);

        const script = folder();
        const { output, exitCode } = await sync(script, ["prometheus"]);
        expect(output).toContain("Circuit did not send the changes. Without a terminal, add `--confirm`.");
        expect(exitCode).toBe(1);
        expect(existsSync(join(script, "targets.json"))).toBe(false);
    });

    test("tells you which targets you can give, and how to add one to the project", async () => {
        const all = "netbox, librenms, peeringdb, or prometheus.";
        const stops: [string, string[], Answer[] | undefined, string][] = [
            [
                `integrations: { ${PROMETHEUS} }`,
                ["zabbix"],
                undefined,
                `zabbix is not a target of \`circuit sync\`. Give one of these: ${all}`,
            ],
            [`integrations: { ${PROMETHEUS} }`, ["netbox"], undefined, "No network in `circuit.ts` has `integrations.netbox`. Add it"],
            [`integrations: { ${PROMETHEUS} }`, [], undefined, `Give one of these targets: ${all}`],
            ["", [], [], "No network in `circuit.ts` has `integrations`. Add one to `integrations` in `circuit()`"],
        ];
        for (const [fields, args, answers, message] of stops) {
            const { output, exitCode } = await sync(project(fields), args, answers);
            expect(output).toContain(message);
            expect(exitCode).toBe(1);
        }
    });

    test("shows the system and its answer if the system rejects a request", async () => {
        answering(() => Response.json({ status: "error", message: "Unauthenticated." }, { status: 401 }));
        const { output, exitCode } = await sync(project(`integrations: { ${LIBRENMS} }`), ["librenms", "--confirm"]);
        expect(output).toContain("LibreNMS at https://librenms.example.com: LibreNMS rejected GET devices?type=all: Unauthenticated.");
        expect(exitCode).toBe(1);
    });

    test("PeeringDB gets the networks with the same AS together, and each network must have `asn`", async () => {
        const asked = answering(() => Response.json({ data: [] }));
        const networks = [`asn: 64500, integrations: { ${PEERINGDB} }`, "asn: 64500", `asn: 64501, integrations: { ${PEERINGDB} }`];
        const { output, exitCode } = await sync(project(...networks), ["peeringdb"]);
        expect(output.match(/PeeringDB matches the project\./g)).toHaveLength(2);
        expect(asked.mock.calls.map(([url]) => String(url).split("?")[1])).toEqual(["asn=64500", "asn=64501"]);
        expect(exitCode).toBe(0);

        const without = await sync(project(`integrations: { ${PEERINGDB} }`), ["peeringdb"]);
        expect(without.output).toContain("`asn` in `circuit.ts` is necessary for `integrations.peeringdb`.");
        expect(without.exitCode).toBe(1);
    });
});
