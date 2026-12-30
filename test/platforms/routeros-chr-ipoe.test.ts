import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Ssh } from "../../src/transport/ssh";

const edgeChr = process.env.CIRCUIT_TEST_CHR;
const cpeChr = process.env.CIRCUIT_TEST_CHR_B;
const hostChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";
const radiusSecret = process.env.CHR_RADIUS_SECRET;
const cpeMac = process.env.CHR_IPOE_SUBSCRIBER;

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-ipoe-")));

const TEST_MS = 300_000;
const WAIT_MS = 150_000;
const POLL_MS = 3000;

const RADIUS = "10.0.0.2";
const ACCOUNTING = "/var/log/freeradius/radacct/*/detail-*";
const CPE_LEASE = /address=100\.64\.64\.\d+\/24/;
const HOST_LEASE = /address=100\.64\.65\.\d+\/24/;

function circuit(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync("bun", [join(repo, "src", "cli", "index.ts"), ...args], {
        cwd: folder,
        encoding: "utf8",
        env: { ...process.env, OPERATOR_PASSWORD: password, RADIUS_SECRET: radiusSecret },
    });
    const output = `${run.stdout}${run.stderr}`;
    console.log(`$ circuit ${args.join(" ")}\n${output}`);
    return { status: run.status, output };
}

function shell(command: string): string {
    const run = spawnSync("sh", ["-c", command], { encoding: "utf8" });
    const output = `${run.stdout}${run.stderr}`;
    console.log(`$ ${command}\n${output}`);
    return output;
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

function writeDevice(name: string, chr: string, management: string, groups: string): void {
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
    management: { allow: ["${management}"], ssh: {}, http: {} },
    ${groups}
});
`
    );
}

function writeClient(name: string, chr: string, management: string): void {
    writeDevice(
        name,
        chr,
        management,
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["${management.replace(".0/24", ".1/24")}"] },
            "virtual-2": { description: "edge-01", dhcp_client: { default_routes: [] } },
        },
    },`
    );
}

function writeEdge(radius: boolean): void {
    const checked = radius ? `radius: [{ address: "${RADIUS}", secret_key: secret("RADIUS_SECRET") }], acct_interim_interval: 60,` : "";
    writeDevice(
        "edge-01",
        edgeChr!,
        "10.0.0.0/24",
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "cpe-01", addresses: ["100.64.64.1/24"] },
            "virtual-3": { description: "host-01", addresses: ["100.64.65.1/24"] },
        },
    },
    services: {
        dhcp_server: {
            "homes-1": {
                interface: "virtual-2",
                network: "100.64.64.0/24",
                gateway: "100.64.64.1",
                pool: ["100.64.64.10", "100.64.64.20"],
                ${checked}
            },
            "homes-2": {
                interface: "virtual-3",
                network: "100.64.65.0/24",
                gateway: "100.64.65.1",
                pool: ["100.64.65.10", "100.64.65.20"],
                ${checked}
            },
        },
    },`
    );
}

function lease(device: string): string {
    return circuit("exec", device, "/ip dhcp-client print detail").output;
}

function reported(): boolean {
    const records = shell(`sudo sh -c 'cat ${ACCOUNTING}'`).split(/\n\s*\n/);
    return records.some((record) => record.includes(`User-Name = "${cpeMac}"`) && record.includes("Acct-Status-Type = Interim-Update"));
}

const ready = Boolean(edgeChr && cpeChr && hostChr && radiusSecret && cpeMac);

async function onChr(chr: string, command: string): Promise<string> {
    const [host, port] = chr.split(":");
    const client = await Ssh.connect({ host: host!, port: Number(port), user: "operator+ct", password: () => password });
    try {
        const output = await Ssh.exec(client, command);
        console.log(`$ ${chr} ${command}\n${output}`);
        return output;
    } finally {
        client.end();
    }
}

describe.skipIf(!ready)("A CHR gives DHCP leases, and RADIUS checks each lease", () => {
    beforeAll(() => {
        write(
            "circuit.ts",
            `export const lab = circuit({ sites: { lab: { description: "Three CHRs, the first linked to the others." } } });\n`
        );
        writeEdge(true);
        writeClient("cpe-01", cpeChr!, "10.0.1.0/24");
        writeClient("host-01", hostChr!, "10.0.2.0/24");
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "The apply sets a DHCP server that uses RADIUS, and then the diff has no changes",
        () => {
            for (const device of ["edge-01", "cpe-01", "host-01"]) {
                expect(circuit("apply", device, "--confirm", "--secrets").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
        },
        TEST_MS
    );

    test(
        "RADIUS knows the MAC of cpe-01, thus cpe-01 gets a lease, and host-01 gets no lease. The server reports the use of each lease each minute",
        async () => {
            for (const chr of [cpeChr!, hostChr!]) await onChr(chr, "/ip dhcp-client release [find]");

            expect(eventually(() => CPE_LEASE.test(lease("cpe-01")))).toBe(true);
            circuit("exec", "edge-01", "/ip dhcp-server lease print detail");

            const rejected = () => circuit("exec", "edge-01", '/log print where message~"access rejected"').output;
            expect(eventually(() => rejected().includes("radius authentication failed"))).toBe(true);
            expect(lease("host-01")).not.toContain("status=bound");

            expect(eventually(reported)).toBe(true);

            for (const device of ["edge-01", "cpe-01", "host-01"]) expect(circuit("diff", device).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "When the config of edge-01 has no RADIUS, the apply removes RADIUS, and then host-01 gets a lease",
        () => {
            writeEdge(false);
            const planned = circuit("diff", "edge-01").output;
            for (const changed of ["use-radius=no", "interim-update=0s", "service=dhcp"]) expect(planned).toContain(changed);

            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
            expect(eventually(() => HOST_LEASE.test(lease("host-01")))).toBe(true);
        },
        TEST_MS
    );
});
