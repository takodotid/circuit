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

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-cgnat-")));

const TEST_MS = 300_000;

const WAIT_MS = 60_000;

const POLL_MS = 3000;

const SUBSCRIBERS = "100.64.0.0/26";
const POOL = "198.51.100.0/30";
const PORT_SET_SIZE = 4032;

const CPE = "100.64.0.18";
const CPE_POOL_ADDRESS = "198.51.100.1";
const CPE_PORTS = { min: 9088, max: 13119 };

const EDGE = "100.64.0.1";
const EDGE_UPLINK = "203.0.113.1";
const HOST = "203.0.113.2";

const CONNECTIONS = "/ip firewall connection print terse without-paging";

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

async function onChr(chr: string, command: string): Promise<string> {
    const [host, port] = chr.split(":");
    const client = await Ssh.connect({ host: host!, port: Number(port), user: "operator", password: () => password });
    try {
        return await Ssh.exec(client, command);
    } finally {
        client.end();
    }
}

async function eventually(check: () => Promise<boolean>): Promise<boolean> {
    const deadline = Date.now() + WAIT_MS;
    while (!(await check())) {
        if (Date.now() > deadline) return false;
        await Bun.sleep(POLL_MS);
    }
    return true;
}

async function leavesAs(protocol: string): Promise<{ address: string; port?: number }[]> {
    const tracked = await onChr(edgeChr!, CONNECTIONS);
    console.log(`edge-01 tracks:\n${tracked}`);

    const entries = tracked.split(/\n(?=\s*\d+\s)/).map((entry) => entry.replace(/\s+/g, " "));
    const field = (entry: string, name: string) => new RegExp(`(?:^| )${name}=(\\S+)`).exec(entry)?.[1] ?? "";

    return entries.flatMap((entry) => {
        if (field(entry, "protocol") !== protocol || field(entry, "src-address") !== CPE) return [];

        const port = field(entry, "reply-dst-port");
        return [{ address: field(entry, "reply-dst-address"), ...(port ? { port: Number(port) } : {}) }];
    });
}

function inBlock(found: readonly { address: string; port?: number }[]): boolean {
    return (
        found.length > 0 &&
        found.every(
            ({ address, port }) => address === CPE_POOL_ADDRESS && port !== undefined && port >= CPE_PORTS.min && port <= CPE_PORTS.max
        )
    );
}

function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

function writeDevice(name: string, chr: string, groups: string): void {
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
    ${groups}
});
`
    );
}

describe.skipIf(!edgeChr || !cpeChr || !hostChr)("A CHR shares a pool between subscribers", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);

        writeDevice(
            "edge-01",
            edgeChr!,
            `system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    management: { allow: ["10.0.0.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "cpe-01", addresses: ["${EDGE}/26"] },
            "virtual-3": { description: "host-01", addresses: ["${EDGE_UPLINK}/30"] },
        },
    },
    firewall: {
        interface_sets: { uplinks: ["virtual-3"] },
        nat: {
            source: [
                {
                    description: "CGNAT, 16 subscribers on each address",
                    if: { src: "${SUBSCRIBERS}", out_interface_set: "uplinks" },
                    then: "snat",
                    to_pool: "${POOL}",
                    port_allocation: "deterministic",
                    port_set_size: ${PORT_SET_SIZE},
                },
            ],
        },
    },`
        );
        writeDevice(
            "cpe-01",
            cpeChr!,
            `management: { allow: ["10.0.1.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.1.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ["${CPE}/26"] },
        },
    },
    routing: { static_routes: [{ prefix: "${HOST}/32", next_hop: "${EDGE}" }] },
    system: {
        users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } },
        ntp: { servers: ["${HOST}"] },
    },`
        );
        writeDevice(
            "host-01",
            hostChr!,
            `system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    management: { allow: ["10.0.2.0/24"], ssh: {}, http: { allow: ["${POOL}"] } },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.2.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ["${HOST}/30"] },
        },
    },
    routing: { static_routes: [{ prefix: "${POOL}", next_hop: "${EDGE_UPLINK}" }] },
    services: { ntp_server: true },`
        );
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "After each apply, the diff has no changes",
        () => {
            const planned = circuit("diff", "edge-01");
            expect(planned.output).toContain(
                `add action=src-nat chain=cgnat-${CPE_POOL_ADDRESS} protocol=tcp src-address=${CPE} to-addresses=${CPE_POOL_ADDRESS} to-ports=${CPE_PORTS.min}-${CPE_PORTS.max}`
            );

            for (const device of ["host-01", "edge-01", "cpe-01"]) {
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
        },
        TEST_MS
    );

    test(
        "A TCP connection of cpe-01 goes out with its pool address, from its block of ports",
        async () => {
            const fetched = async () => {
                const answer = await onChr(cpeChr!, `/tool fetch url=http://${HOST}/ output=none`);
                console.log(`cpe-01 fetched http://${HOST}/: ${answer}`);
                return answer.includes("finished") && inBlock(await leavesAs("tcp"));
            };
            expect(await eventually(fetched)).toBe(true);
        },
        TEST_MS
    );

    test(
        "The NTP packets of cpe-01 go out with its pool address, from its block of ports",
        async () => {
            expect(await eventually(async () => inBlock(await leavesAs("udp")))).toBe(true);
        },
        TEST_MS
    );

    test(
        "A ping of cpe-01 goes out with its pool address",
        async () => {
            const answer = await onChr(cpeChr!, `/ping ${HOST} count=3`);
            console.log(`cpe-01 pinged ${HOST}:\n${answer}`);
            const pings = await leavesAs("icmp");

            expect(answer).toMatch(/received=[1-3]/);
            expect(pings.length).toBeGreaterThan(0);
            expect(pings.every(({ address }) => address === CPE_POOL_ADDRESS)).toBe(true);
        },
        TEST_MS
    );
});
