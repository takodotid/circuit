import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const edgeChr = process.env.CIRCUIT_TEST_CHR;
const cpeChr = process.env.CIRCUIT_TEST_CHR_B;
const hostChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-vrf-removal-")));

const TEST_MS = 500_000;

const WAIT_MS = 30_000;

const POLL_MS = 3000;

const EDGE = { cpe: "192.0.2.1/30", host: "192.0.2.5/30" };
const CPE = "192.0.2.2";
const HOST = "192.0.2.6";

const CUSTOMERS = "customers";
const SERVICES = "services";

type Links = { ports: string; interfaces: string; vrfs: string };

const SPARE_LAG = `lag: { "lag-1": { description: "host-01", mode: "static" } },`;
const MONITORING = `loopback: { monitoring: { addresses: ["10.0.5.1/24"], vrf: "${SERVICES}" } },`;

const IN_VRFS: Links = {
    ports: `"virtual-2": { description: "cpe-01", addresses: ["${EDGE.cpe}"], vrf: "${CUSTOMERS}" },
            "virtual-3": { description: "host-01", addresses: ["${EDGE.host}"], vrf: "${SERVICES}" },
            "virtual-4": { description: "Spare", in_lag: "lag-1" },`,
    interfaces: `${SPARE_LAG} ${MONITORING}`,
    vrfs: `vrfs: { "${CUSTOMERS}": { description: "cpe-01's link" }, "${SERVICES}": { description: "Our services" } },`,
};

const JOINED: Links = {
    ports: `"virtual-2": { description: "cpe-01", access_vlan: "transit" },
            "virtual-3": { description: "host-01", in_lag: "lag-1" },`,
    interfaces: `lag: { "lag-1": { description: "host-01", mode: "static", addresses: ["${EDGE.host}"] } },
        vlan_interface: { transit: { vlan: "transit", addresses: ["${EDGE.cpe}"] } },
        ${MONITORING}`,
    vrfs: `vrfs: { "${SERVICES}": { description: "Our services" } },`,
};

const IN_MAIN: Links = {
    ports: `"virtual-2": { description: "cpe-01", addresses: ["${EDGE.cpe}"] },
            "virtual-3": { description: "host-01", addresses: ["${EDGE.host}"] },
            "virtual-4": { description: "Spare", in_lag: "lag-1" },`,
    interfaces: SPARE_LAG,
    vrfs: "",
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

function eventually(check: () => boolean): boolean {
    const deadline = Date.now() + WAIT_MS;
    while (!check()) {
        if (Date.now() > deadline) return false;
        Bun.sleepSync(POLL_MS);
    }
    return true;
}

function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

function writeFar(name: string, chr: string, management: string, address: string): void {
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
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["${management}.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ["${address}/30"] },
        },
    },
});
`
    );
}

function writeEdge(links: Links): void {
    const [host, port] = edgeChr!.split(":");
    const switching = links === JOINED ? `switching: { vlans: { transit: { id: 300 } } },` : "";
    const routing = links.vrfs ? `routing: { ${links.vrfs} },` : "";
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
            ${links.ports}
        },
        ${links.interfaces}
    },
    ${switching}
    ${routing}
});
`
    );
}

function reaches(address: string, vrf?: string): boolean {
    const { status, output } = circuit("exec", "edge-01", `/ping ${address} count=3${vrf ? ` vrf=${vrf}` : ""}`);
    expect(status).toBe(0);
    return /received=[1-9]/.test(output);
}

function converges(vrfs: { cpe?: string; host?: string } = {}): void {
    expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
    expect(circuit("diff", "edge-01").status).toBe(0);
    circuit(
        "exec",
        "edge-01",
        "/ip vrf print detail without-paging",
        "/ip address print detail without-paging",
        '/interface print detail without-paging where name="ether2" or name="ether3"'
    );
    expect({ cpe: eventually(() => reaches(CPE, vrfs.cpe)), host: eventually(() => reaches(HOST, vrfs.host)) }).toEqual({
        cpe: true,
        host: true,
    });
}

describe.skipIf(!edgeChr || !cpeChr || !hostChr)("The ports of a CHR move from VRFs to a bridge and a LAG", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);
        writeFar("cpe-01", cpeChr!, "10.0.1", CPE);
        writeFar("host-01", hostChr!, "10.0.2", HOST);
        writeEdge(IN_VRFS);
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "When its VRF releases it, each port goes into the bridge or the LAG, or routes in the main routing table. Then it goes back with the same steps",
        () => {
            for (const device of ["cpe-01", "host-01"]) {
                circuit("diff", device);
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            circuit("diff", "edge-01");
            converges({ cpe: CUSTOMERS, host: SERVICES });

            writeEdge(JOINED);
            converges();

            writeEdge(IN_MAIN);
            converges();

            writeEdge(JOINED);
            converges();
            writeEdge(IN_VRFS);
            converges({ cpe: CUSTOMERS, host: SERVICES });

            writeEdge(IN_MAIN);
            converges();
        },
        TEST_MS
    );
});
