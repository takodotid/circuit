import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const switchChr = process.env.CIRCUIT_TEST_CHR;
const bngChr = process.env.CIRCUIT_TEST_CHR_B;
const cpeChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-qinq-")));

const TEST_MS = 300_000;

const WAIT_MS = 30_000;

const POLL_MS = 2000;

const SERVICE_VLAN = 300;

const BNG = "198.51.100.1";
const CPE = "198.51.100.2";

type Lab = { switchTpid?: "0x88a8"; bngTpid?: "0x88a8"; cpeVlan: number; bngInner?: number; bngPlain?: true };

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

function writeDevice(name: string, chr: string, management: string, vlans: string, ports: string, vlanInterfaces: string[] = []): void {
    const [host, port] = chr.split(":");
    write(
        `sites/lab/${name}.ts`,
        `import { lab } from "../../circuit";

export default lab.device({
    name: "${name}",
    site: "lab",
    platform: "routeros",
    model: "CHR",
    connection: { host: "${host}", port: ${port}, user: "operator" },
    system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    management: { allow: ["${management}.0/24"], ssh: {} },
    switching: { vlans: { ${vlans} } },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["${management}.1/24"] },
            ${ports}
        },
        vlan_interface: { ${vlanInterfaces.join(", ")} },
    },
});
`
    );
}

function writeLab(lab: Lab): void {
    const tpid = (value?: string) => (value ? `, tpid: "${value}"` : "");
    writeDevice(
        "sw-01",
        switchChr!,
        "10.0.0",
        `service: { id: ${SERVICE_VLAN} }`,
        `"virtual-2": { description: "bng-01", trunk_vlans: ["service"]${tpid(lab.switchTpid)} },
            "virtual-3": { description: "cpe-01", qinq_vlan: "service"${tpid(lab.switchTpid)} },`
    );
    writeDevice(
        "bng-01",
        bngChr!,
        "10.0.1",
        `service: { id: ${SERVICE_VLAN} }`,
        `"virtual-2": { description: "sw-01", trunk_vlans: ["service"]${tpid(lab.bngTpid)} },`,
        [
            ...(lab.bngPlain ? [`"service-gw": { vlan: "service" }`] : []),
            ...(lab.bngInner ? [`customer: { vlan: "service", inner_vlan_id: ${lab.bngInner}, addresses: ["${BNG}/30"] }`] : []),
        ]
    );
    writeDevice(
        "cpe-01",
        cpeChr!,
        "10.0.2",
        `customer: { id: ${lab.cpeVlan} }`,
        `"virtual-2": { description: "sw-01", trunk_vlans: ["customer"] },`,
        [`wan: { vlan: "customer", addresses: ["${CPE}/30"] }`]
    );
}

function exec(device: string, ...commands: string[]): string {
    const { status, output } = circuit("exec", device, ...commands);
    expect(status).toBe(0);
    return output;
}

function reaches(): boolean {
    return /received=[1-9]/.test(exec("cpe-01", `/ping ${BNG} count=3`));
}

function eventuallyReaches(): boolean {
    const deadline = Date.now() + WAIT_MS;
    while (!reaches()) {
        if (Date.now() > deadline) return false;
        Bun.sleepSync(POLL_MS);
    }
    return true;
}

function apply(...names: string[]): void {
    for (const name of names) {
        circuit("diff", name);
        expect(circuit("apply", name, "--confirm").status).toBe(0);
        expect(circuit("diff", name).status).toBe(0);
    }
}

function logTags(): void {
    for (const name of ["sw-01", "bng-01", "cpe-01"]) exec(name, "/interface bridge export", "/interface vlan export");
}

describe.skipIf(!switchChr || !bngChr || !cpeChr)("QinQ through three CHRs", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "With the TPID of 802.1ad on sw-01 and bng-01, bng-01 terminates the customer VLAN in the service VLAN, and cpe-01 can ping it",
        () => {
            writeLab({ switchTpid: "0x88a8", bngTpid: "0x88a8", cpeVlan: 100, bngInner: 100 });
            apply("sw-01", "bng-01", "cpe-01");
            const reached = eventuallyReaches();
            logTags();
            expect(reached).toBe(true);
            expect(exec("bng-01", "/interface vlan export")).toContain("add interface=bridge name=service use-service-tag=yes vlan-id=300");
        },
        TEST_MS
    );

    test(
        "With the TPID of 802.1Q only on bng-01, bng-01 accepts no frames of sw-01. With that TPID on the two routers, cpe-01 can ping bng-01 again",
        () => {
            writeLab({ switchTpid: "0x88a8", cpeVlan: 100, bngInner: 100 });
            apply("bng-01");
            expect(reaches()).toBe(false);

            writeLab({ cpeVlan: 100, bngInner: 100 });
            apply("sw-01");
            const reached = eventuallyReaches();
            logTags();
            expect(reached).toBe(true);
        },
        TEST_MS
    );

    test(
        "After each change of the inner VLAN, the customer VLAN gets to bng-01 only when the inner VLAN matches",
        () => {
            writeLab({ switchTpid: "0x88a8", bngTpid: "0x88a8", cpeVlan: 101, bngInner: 100 });
            apply("sw-01", "bng-01", "cpe-01");
            expect(reaches()).toBe(false);

            writeLab({ switchTpid: "0x88a8", bngTpid: "0x88a8", cpeVlan: 101, bngInner: 101 });
            apply("bng-01");
            const reached = eventuallyReaches();
            logTags();
            expect(reached).toBe(true);
        },
        TEST_MS
    );

    test(
        "When the service VLAN has a VLAN interface, bng-01 terminates the inner VLAN on that interface",
        () => {
            writeLab({ switchTpid: "0x88a8", bngTpid: "0x88a8", cpeVlan: 101, bngInner: 101, bngPlain: true });
            apply("bng-01");
            const reached = eventuallyReaches();
            logTags();
            expect(reached).toBe(true);
            expect(exec("bng-01", "/interface vlan export")).toContain("add interface=service-gw name=customer vlan-id=101");
        },
        TEST_MS
    );

    test(
        "Without the VLAN interfaces and the TPID, each apply removes them, and no VLAN interface stays without a parent",
        () => {
            writeLab({ cpeVlan: 101 });
            apply("sw-01", "bng-01");
            logTags();
            const left = exec("bng-01", "/interface vlan print count-only", "/interface bridge export");
            expect(left).not.toContain("ether-type");
            expect(left).toMatch(/^0$/m);
        },
        TEST_MS
    );
});
