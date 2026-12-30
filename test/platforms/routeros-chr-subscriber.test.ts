import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Address } from "../../src/core/address";

const edgeChr = process.env.CIRCUIT_TEST_CHR;
const cpeChr = process.env.CIRCUIT_TEST_CHR_B;
const cpeRest = process.env.CHR_B_REST;
const hostRest = process.env.CHR_C_REST;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";
const radiusSecret = process.env.CHR_RADIUS_SECRET;
const subscriber = process.env.CHR_SUBSCRIBER;
const subscriberPassword = process.env.CHR_SUBSCRIBER_PASSWORD;
const dhcpv6Subscriber = process.env.CHR_DHCPV6_SUBSCRIBER;

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-subscriber-")));

const TEST_MS = 300_000;
const WAIT_MS = 150_000;
const POLL_MS = 3000;

const RADIUS = "10.0.0.2";
const ACCOUNTING = "/var/log/freeradius/radacct/*/detail-*";
const DELEGATED_CPE = "2001:db8:100:8000::/50";
const DELEGATED_HOST = "2001:db8:100:c000::/50";
const HELD_PREFIX = /status=bound[\s\S]*prefix=(2001:db8:100:[\da-f:]+\/\d+)/;
const EDGE = "100.64.0.1";
const EDGE_IPV6 = "2001:db8:100::1";
const BEYOND = "192.0.2.1";
const SLAAC_POOL = "2001:db8:100:1000::/52";
const FROM_SLAAC = /address=(2001:db8:100:1[\da-f]{3}:[\da-f:]+)\/64/;
const FROM_POOL = /address=(100\.64\.\d+\.\d+)\//;

function circuit(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync("bun", [join(repo, "src", "cli", "index.ts"), ...args], {
        cwd: folder,
        encoding: "utf8",
        env: { ...process.env, OPERATOR_PASSWORD: password, RADIUS_SECRET: radiusSecret, SUBSCRIBER_PASSWORD: subscriberPassword },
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

async function typed(rest: string, script: string): Promise<string> {
    const response = await fetch(`http://${rest}/rest/execute`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`operator:${password}`)}`, "content-type": "application/json" },
        body: JSON.stringify({ script, "as-string": "" }),
    });
    const answer = await response.text();
    console.log(`${rest} typed ${script}: ${response.status} ${answer}`);
    expect(response.ok).toBe(true);
    return answer;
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

function writeEdgeDhcpv6(radius: boolean): void {
    const checked = radius ? `radius: [{ address: "${RADIUS}", secret_key: secret("RADIUS_SECRET") }], acct_interim_interval: 60,` : "";
    writeDevice(
        "edge-01",
        edgeChr!,
        "10.0.0.0/24",
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "cpe-01" },
            "virtual-3": { description: "host-01" },
        },
    },
    services: {
        dhcpv6_server: {
            "homes-1": { interface: "virtual-2", prefix_delegation: { pool: "${DELEGATED_CPE}", prefix_length: 56 }, ${checked} },
            "homes-2": { interface: "virtual-3", prefix_delegation: { pool: "${DELEGATED_HOST}", prefix_length: 56 }, ${checked} },
        },
    },`
    );
}

type Server = { interfaceSet?: boolean; slaac?: boolean };

function writeEdge(server: Server): void {
    const set = server.interfaceSet ? `interface_set: "subscribers",` : "";
    const slaac = server.slaac ? `slaac: { pool: "${SLAAC_POOL}" },` : "";
    writeDevice(
        "edge-01",
        edgeChr!,
        "10.0.0.0/24",
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "Subscribers" },
            "virtual-3": { description: "host-01", addresses: ["2001:db8:100:a::1/64"], ipv6_ra: true },
        },
        loopback: { loopback: { addresses: ["${EDGE_IPV6}/128", "${BEYOND}/32"] } },
    },
    services: {
        pppoe_server: {
            "olt-1": {
                interfaces: ["virtual-2"],
                service_name: "as64500",
                local_address: "${EDGE}",
                pool: ["100.64.0.2", "100.64.63.254"],
                mtu: 1492,
                radius: [{ address: "${RADIUS}", secret_key: secret("RADIUS_SECRET") }],
                ${set}
                ${slaac}
            },
        },
    },
    firewall: {
        interface_sets: { subscribers: [] },
        filter: {
            input: {
                rules: [
                    { description: "No ping from subscribers", if: { family: "ipv4", in_interface_set: "subscribers", protocol: "icmp" }, then: "drop" },
                ],
            },
        },
    },`
    );
}

type Client = { slaac?: boolean; vrf?: string };

function writeCpe(pppoe: boolean, options: Client = {}): void {
    const client = `
        pppoe_client: {
            internet: {
                interface: "virtual-2",
                description: "edge-01",
                user: "${subscriber}",
                password: secret("SUBSCRIBER_PASSWORD"),
                service_name: "as64500",
                mtu: 1492,
                ${options.slaac ? "slaac: true," : ""}
                ${options.vrf ? `vrf: "${options.vrf}",` : ""}
            },
        },`;
    const vrf = `
    routing: {
        vrfs: { ${options.vrf}: { description: "The provider's internet" } },
        static_routes: [{ prefix: "0.0.0.0/0", interface: "internet", vrf: "${options.vrf}" }],
    },`;
    writeDevice(
        "cpe-01",
        cpeChr!,
        "10.0.1.0/24",
        `interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.1.1/24"] },
            "virtual-2": { description: "edge-01" },
        },${pppoe ? client : ""}
    },${options.vrf ? vrf : ""}`
    );
}

async function heldPrefix(rest: string): Promise<string | undefined> {
    return HELD_PREFIX.exec(await typed(rest, "/ipv6 dhcp-client print detail"))?.[1];
}

async function eventuallyAsync(check: () => Promise<boolean>): Promise<boolean> {
    const deadline = Date.now() + WAIT_MS;
    while (!(await check())) {
        if (Date.now() > deadline) return false;
        Bun.sleepSync(POLL_MS);
    }
    return true;
}

function reported(): boolean {
    const records = shell(`sudo sh -c 'cat ${ACCOUNTING}'`).split(/\n\s*\n/);
    return records.some(
        (record) =>
            record.includes(`User-Name = "${dhcpv6Subscriber}"`) &&
            record.includes("Acct-Status-Type = Interim-Update") &&
            record.includes("Delegated-IPv6-Prefix")
    );
}

function sessionAddress(): string | undefined {
    const printed = circuit("exec", "cpe-01", "/ip address print terse where interface=internet").output;
    return FROM_POOL.exec(printed)?.[1];
}

async function redial(): Promise<void> {
    await typed(cpeRest!, "/interface pppoe-client disable internet; :delay 2s; /interface pppoe-client enable internet");
    expect(eventually(() => sessionAddress() !== undefined)).toBe(true);
}

function slaacAddress(): string | undefined {
    const printed = circuit("exec", "cpe-01", "/ipv6 address print terse where interface=internet").output;
    return FROM_SLAAC.exec(printed)?.[1];
}

function edgeReaches(address: string): boolean {
    return eventually(() => /received=[1-9]/.test(circuit("exec", "edge-01", `/ping ${address} src-address=${EDGE_IPV6} count=3`).output));
}

function pings(): boolean {
    return circuit("exec", "cpe-01", `/ping ${EDGE} count=3`).output.includes("received=3");
}

const ready = Boolean(edgeChr && cpeChr && cpeRest && hostRest && radiusSecret && subscriber && subscriberPassword && dhcpv6Subscriber);

beforeAll(() => {
    write(
        "circuit.ts",
        `export const lab = circuit({ sites: { lab: { description: "Three CHRs, the first linked to the others." } } });\n`
    );
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe.skipIf(!ready)("A CHR delegates prefixes with DHCPv6, and RADIUS checks each prefix", () => {
    beforeAll(() => {
        writeEdgeDhcpv6(true);
        writeCpe(false);
    });

    test(
        "The apply sets a DHCPv6 server that uses RADIUS, and then the diff has no changes",
        () => {
            for (const device of ["edge-01", "cpe-01"]) {
                expect(circuit("apply", device, "--confirm", "--secrets").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
        },
        TEST_MS
    );

    test(
        "RADIUS knows the MAC address in the DUID of cpe-01, thus cpe-01 gets a prefix, and host-01 gets no prefix. The server reports the use of each prefix each minute",
        async () => {
            for (const rest of [cpeRest!, hostRest!])
                await typed(
                    rest,
                    ":if ([:len [/ipv6 dhcp-client find interface=ether2]] = 0) do={ /ipv6 dhcp-client add interface=ether2 request=prefix pool-name=delegated use-peer-dns=no }"
                );

            let prefix: string | undefined;
            expect(await eventuallyAsync(async () => (prefix = await heldPrefix(cpeRest!)) !== undefined)).toBe(true);
            expect(Address.contains(DELEGATED_CPE, prefix!)).toBe(true);
            circuit("exec", "edge-01", "/ipv6 dhcp-server binding print detail");

            const rejected = () => circuit("exec", "edge-01", '/log print where message~"PD: access rejected"').output;
            expect(eventually(() => rejected().includes("radius authentication failed"))).toBe(true);
            expect(await heldPrefix(hostRest!)).toBeUndefined();

            expect(eventually(reported)).toBe(true);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        TEST_MS
    );

    test(
        "When the config of edge-01 has no RADIUS, the apply removes RADIUS, and then host-01 gets a prefix",
        async () => {
            writeEdgeDhcpv6(false);
            const planned = circuit("diff", "edge-01").output;
            for (const changed of ["use-radius=no", "interim-update=0s", "service=dhcp"]) expect(planned).toContain(changed);

            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
            let prefix: string | undefined;
            expect(await eventuallyAsync(async () => (prefix = await heldPrefix(hostRest!)) !== undefined)).toBe(true);
            expect(Address.contains(DELEGATED_HOST, prefix!)).toBe(true);
            await typed(hostRest!, "/ipv6 dhcp-client remove [find interface=ether2]");
        },
        TEST_MS
    );
});

describe.skipIf(!ready)("The subscribers of the PPPoE server of a CHR", () => {
    beforeAll(() => {
        writeEdge({ interfaceSet: true });
        writeCpe(true);
    });

    test(
        "The apply sets a PPPoE server with an interface set for its sessions, and a client on cpe-01. Then the diff has no changes",
        async () => {
            for (const device of ["edge-01", "cpe-01"]) {
                expect(circuit("apply", device, "--confirm", "--secrets").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            await redial();
        },
        TEST_MS
    );

    test(
        "While the session is up, it is in the set, and the firewall discards its pings. The firewall accepts a session that is not in a set",
        async () => {
            const members = circuit("exec", "edge-01", "/interface list member print detail where list=subscribers").output;
            expect(members).toContain("interface=<pppoe-");
            expect(pings()).toBe(false);
            for (const device of ["edge-01", "cpe-01"]) expect(circuit("diff", device).status).toBe(0);

            writeEdge({});
            expect(circuit("diff", "edge-01").output).toContain("interface-list");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
            await redial();
            expect(circuit("exec", "edge-01", "/interface list member print count-only where dynamic").output).toMatch(/^0$/m);
            expect(pings()).toBe(true);

            writeEdge({ interfaceSet: true });
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
            await redial();
            expect(pings()).toBe(false);
        },
        TEST_MS
    );

    test(
        "A session gets a /64 of the pool, and cpe-01 makes its address there with SLAAC. Then edge-01 can ping it, and the plans stay empty",
        async () => {
            writeEdge({ interfaceSet: true, slaac: true });
            writeCpe(true, { slaac: true });
            for (const device of ["edge-01", "cpe-01"]) {
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            expect(circuit("exec", "edge-01", "/ipv6 nd print detail where default").output).not.toMatch(/^\s*\d+\s+X/m);

            await redial();
            let address: string | undefined;
            expect(eventually(() => (address = slaacAddress()) !== undefined)).toBe(true);
            expect(Address.contains(SLAAC_POOL, address!)).toBe(true);
            expect(edgeReaches(address!)).toBe(true);
            circuit("exec", "cpe-01", "/ipv6 route print detail where dst-address=::/0");

            for (const device of ["edge-01", "cpe-01"]) expect(circuit("diff", device).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "When the configs do not have them, the apply stops the router advertisements to cpe-01 and the /64 prefixes of edge-01",
        async () => {
            writeCpe(true);
            expect(circuit("diff", "cpe-01").output).toContain("accept-router-advertisements=yes-if-forwarding-disabled");
            expect(circuit("apply", "cpe-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "cpe-01").status).toBe(0);
            await redial();
            expect(slaacAddress()).toBeUndefined();

            writeEdge({ interfaceSet: true });
            expect(circuit("diff", "edge-01").output).toContain("remote-ipv6-prefix-pool");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        TEST_MS
    );

    test(
        "The session of cpe-01 goes into a VRF. There, a route lets it ping through edge-01, but the main routing table does not. Then the session goes back out",
        async () => {
            writeEdge({});
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            await redial();

            writeCpe(true, { vrf: "wan" });
            expect(circuit("apply", "cpe-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "cpe-01").status).toBe(0);
            const inWan = () => circuit("exec", "cpe-01", `/ping ${BEYOND} vrf=wan count=3`).output.includes("received=3");
            expect(eventually(inWan)).toBe(true);
            expect(circuit("exec", "cpe-01", "/ip address print detail where interface=internet").output).toContain("vrf=wan");
            expect(circuit("exec", "cpe-01", `/ping ${BEYOND} count=1`).output).not.toContain("received=1");

            await redial();
            expect(eventually(inWan)).toBe(true);
            expect(circuit("diff", "cpe-01").status).toBe(0);

            writeCpe(true);
            expect(circuit("apply", "cpe-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "cpe-01").status).toBe(0);
            await redial();
            expect(circuit("exec", "cpe-01", "/ip address print detail where interface=internet").output).toContain("vrf=main");
            expect(pings()).toBe(true);
        },
        TEST_MS
    );
});
