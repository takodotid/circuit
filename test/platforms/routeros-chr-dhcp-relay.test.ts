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
const circuitId = process.env.CHR_RELAY_CIRCUIT_ID;

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-dhcp-relay-")));

const TEST_MS = 300_000;
const WAIT_MS = 150_000;
const POLL_MS = 3000;

const RADIUS = "10.0.1.2";
const REQUESTS = "/var/log/freeradius/radacct/*/*detail-*";
const RELAY = "100.64.65.1";
const SERVER = "100.64.64.2";
const SERVER_IPV6 = "2001:db8:100:64::2";
const HOST_MAC = "52:54:00:00:0C:02";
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

function writeEdge(option82: boolean): void {
    writeDevice(
        "edge-01",
        edgeChr!,
        "10.0.0.0/24",
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "cpe-01", addresses: ["100.64.64.1/24", "2001:db8:100:64::1/64"] },
            "virtual-3": { description: "host-01", addresses: ["${RELAY}/24"] },
        },
    },
    services: {
        dhcp_relay: {
            "homes-2": { interface: "virtual-3", servers: ["${SERVER}", "${SERVER_IPV6}"], ${option82 ? "relay_agent_information: true" : ""} },
        },
    },`
    );
}

function writeCpe(relayed: boolean): void {
    writeDevice(
        "cpe-01",
        cpeChr!,
        "10.0.1.0/24",
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.1.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ["${SERVER}/24"] },
        },
    },
    routing: { static_routes: [{ prefix: "100.64.65.0/24", next_hop: "100.64.64.1", description: "edge-01" }] },
    services: {
        dhcp_server: {
            "homes-2": {
                interface: "virtual-2",
                ${relayed ? `relay: "${RELAY}",` : ""}
                network: "100.64.65.0/24",
                gateway: "${RELAY}",
                pool: ["100.64.65.10", "100.64.65.20"],
                radius: [{ address: "${RADIUS}", secret_key: secret("RADIUS_SECRET") }],
            },
        },
    },`
    );
}

function writeHost(): void {
    writeDevice(
        "host-01",
        hostChr!,
        "10.0.2.0/24",
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.2.1/24"] },
            "virtual-2": { description: "edge-01", dhcp_client: { default_routes: [] } },
        },
    },`
    );
}

function lease(): string {
    return circuit("exec", "host-01", "/ip dhcp-client print detail").output;
}

function requests(): string[] {
    return shell(`sudo sh -c 'cat ${REQUESTS}'`).split(/\n\s*\n/);
}

const ready = Boolean(edgeChr && cpeChr && hostChr && radiusSecret && circuitId);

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

describe.skipIf(!ready)("A CHR relays DHCP with Option 82 to a server that uses RADIUS", () => {
    beforeAll(() => {
        write(
            "circuit.ts",
            `export const lab = circuit({ sites: { lab: { description: "Three CHRs, the first linked to the others." } } });\n`
        );
        writeEdge(false);
        writeCpe(true);
        writeHost();
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "The apply sets a relay and a server for the clients of the relay, and then the diff has no changes",
        () => {
            for (const device of ["edge-01", "cpe-01", "host-01"]) {
                expect(circuit("apply", device, "--confirm", "--secrets").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            circuit("exec", "edge-01", "/ip dhcp-relay export verbose");
            circuit("exec", "edge-01", "/ipv6 dhcp-relay export verbose");
            circuit("exec", "cpe-01", "/ip dhcp-server export verbose");
        },
        TEST_MS
    );

    test(
        "Without Option 82, the server queries RADIUS about host-01, and RADIUS rejects the request",
        async () => {
            await onChr(hostChr!, "/ip dhcp-client release [find]");

            const refused = () => circuit("exec", "cpe-01", '/log print where topics~"dhcp"').output;
            expect(eventually(() => refused().includes("radius authentication failed"))).toBe(true);
            expect(lease()).not.toContain("status=bound");
            const asked = requests().filter((record) => record.includes(`User-Name = "${HOST_MAC}"`));
            expect(asked.length).toBeGreaterThan(0);
            expect(asked.some((record) => record.includes("Agent-Circuit-Id"))).toBe(false);
        },
        TEST_MS
    );

    test(
        "With Option 82, RADIUS accepts host-01 by the circuit ID of the port of edge-01, and host-01 gets a lease",
        () => {
            writeEdge(true);
            expect(circuit("diff", "edge-01").output).toContain("add-relay-info=yes");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            const leased = eventually(() => HOST_LEASE.test(lease()));
            circuit("exec", "cpe-01", '/log print where topics~"dhcp"');
            circuit("exec", "edge-01", '/log print where topics~"dhcp"');
            circuit("exec", "cpe-01", "/ip dhcp-server lease print detail");
            const accepted = requests();
            expect(leased).toBe(true);
            expect(accepted.some((record) => record.includes(`ADSL-Agent-Circuit-Id = ${circuitId}`))).toBe(true);

            for (const device of ["edge-01", "cpe-01", "host-01"]) expect(circuit("diff", device).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "The apply removes Option 82 from the relay, and removes the address of the relay from the server",
        () => {
            writeEdge(false);
            writeCpe(false);
            expect(circuit("diff", "edge-01").output).toContain("add-relay-info=no");
            expect(circuit("diff", "cpe-01").output).toContain("relay=0.0.0.0");

            for (const device of ["edge-01", "cpe-01"]) {
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
        },
        TEST_MS
    );
});
