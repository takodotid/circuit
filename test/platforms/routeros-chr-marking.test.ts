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
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-marking-")));

const TEST_MS = 300_000;

const FAMILIES = [
    {
        menu: "/ip firewall mangle",
        icmp: "icmp",
        cpe: "192.0.2.2",
        host: "198.51.100.2",
        edgeToCpe: "192.0.2.1",
        edgeToHost: "198.51.100.1",
        length: 30,
    },
    {
        menu: "/ipv6 firewall mangle",
        icmp: "icmpv6",
        cpe: "2001:db8:2::2",
        host: "2001:db8:3::2",
        edgeToCpe: "2001:db8:2::1",
        edgeToHost: "2001:db8:3::1",
        length: 64,
    },
] as const;

const COUNTED = { ef: "dscp=46", cs1: "dscp=8", af11: "dscp=10", cs0: "dscp=0", pcp5: "ingress-priority=5", pcp0: "ingress-priority=0" };

const PINGS = 5;
const ARRIVED = 4;

const MARKING = `qos: {
        marking: [
            { description: "Remark", if: { dscp: "af11" }, then: { dscp: "cs1" } },
            { description: "Voice", if: { in_interface: "virtual-2", protocol: "icmp" }, then: { dscp: "ef", pcp: 5 } },
        ],
    },`;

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
    const client = await Ssh.connect({ host: host!, port: Number(port), user: "operator+ct", password: () => password });
    try {
        const output = await Ssh.exec(client, command);
        console.log(`$ ${chr} ${command}\n${output}`);
        return output;
    } finally {
        client.end();
    }
}

async function ping(): Promise<void> {
    for (const { host } of FAMILIES) await onChr(cpeChr!, `/ping ${host} count=1`);
    for (const { menu } of FAMILIES) await onChr(hostChr!, `${menu} reset-counters-all`);
    for (const { host } of FAMILIES) await onChr(cpeChr!, `/ping ${host} count=${PINGS} interval=200ms`);
}

async function counted(menu: string): Promise<Record<keyof typeof COUNTED, number>> {
    const counts = await Promise.all(
        Object.keys(COUNTED).map(async (name) => Number(await onChr(hostChr!, `:put [${menu} get [find comment=${name}] packets]`)))
    );
    return Object.fromEntries(Object.keys(COUNTED).map((name, index) => [name, counts[index]])) as Record<keyof typeof COUNTED, number>;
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
    system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    ${groups}
});
`
    );
}

const addresses = (end: "cpe" | "host" | "edgeToCpe" | "edgeToHost") =>
    JSON.stringify(FAMILIES.map((family) => `${family[end]}/${family.length}`));

function writeEdge(more: string): void {
    writeDevice(
        "edge-01",
        edgeChr!,
        `management: { allow: ["10.0.0.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "cpe-01", addresses: ${addresses("edgeToCpe")} },
            "virtual-3": { description: "host-01", trunk_vlans: ["hosts"] },
        },
        vlan_interface: { hosts: { vlan: "hosts", addresses: ${addresses("edgeToHost")} } },
    },
    switching: { vlans: { hosts: { id: 10 } } },
    ${more}`
    );
}

describe.skipIf(!edgeChr || !cpeChr || !hostChr)("A CHR marks the packets that it routes", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);

        writeEdge(MARKING);
        writeDevice(
            "cpe-01",
            cpeChr!,
            `management: { allow: ["10.0.1.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.1.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ${addresses("cpe")} },
        },
    },
    routing: {
        static_routes: [
            { prefix: "198.51.100.0/30", next_hop: "192.0.2.1" },
            { prefix: "2001:db8:3::/64", next_hop: "2001:db8:2::1" },
        ],
    },`
        );
        writeDevice(
            "host-01",
            hostChr!,
            `management: { allow: ["10.0.2.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.2.1/24"] },
            "virtual-2": { description: "edge-01", trunk_vlans: ["hosts"] },
        },
        vlan_interface: { hosts: { vlan: "hosts", addresses: ${addresses("host")} } },
    },
    switching: { vlans: { hosts: { id: 10 } } },
    routing: {
        static_routes: [
            { prefix: "192.0.2.0/30", next_hop: "198.51.100.1" },
            { prefix: "2001:db8:2::/64", next_hop: "2001:db8:3::1" },
        ],
    },`
        );
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "The apply sets the marking rules, and then the diff has no changes",
        async () => {
            for (const device of ["cpe-01", "host-01", "edge-01"]) {
                circuit("diff", device);
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            circuit("exec", "edge-01", "/ip firewall mangle print detail");
            circuit("exec", "edge-01", "/ipv6 firewall mangle print detail");

            for (const { menu, icmp, cpe } of FAMILIES)
                for (const [name, match] of Object.entries(COUNTED))
                    await onChr(
                        hostChr!,
                        `${menu} add chain=prerouting protocol=${icmp} src-address=${cpe} ${match} action=passthrough comment=${name}`
                    );
        },
        TEST_MS
    );

    test(
        "A ping goes out of edge-01 with EF, and with PCP 5 in its VLAN tag",
        async () => {
            await ping();
            for (const { menu } of FAMILIES) {
                const seen = await counted(menu);
                expect(seen.ef).toBeGreaterThanOrEqual(ARRIVED);
                expect(seen.cs0).toBe(0);
                expect(seen.pcp5).toBe(seen.ef);
                expect(seen.pcp0).toBe(0);
            }
        },
        TEST_MS
    );

    test(
        "A ping that comes in with AF11 goes out with CS1, and only the first rule that matches has an effect",
        async () => {
            for (const { menu, icmp } of FAMILIES)
                await onChr(cpeChr!, `${menu} add chain=output protocol=${icmp} action=change-dscp new-dscp=10 comment=af11`);
            await ping();
            for (const { menu } of FAMILIES) await onChr(cpeChr!, `${menu} remove [find comment=af11]`);

            for (const { menu } of FAMILIES) {
                const seen = await counted(menu);
                expect(seen.cs1).toBeGreaterThanOrEqual(ARRIVED);
                expect(seen.af11).toBe(0);
                expect(seen.ef).toBe(0);
                expect(seen.pcp0).toBe(seen.cs1);
            }
        },
        TEST_MS
    );

    test(
        "Without marking, the apply removes the rules, and a ping keeps its DSCP",
        async () => {
            writeEdge("");
            const planned = circuit("diff", "edge-01");
            expect(planned.status).toBe(1);
            expect(planned.output).toContain("change-dscp");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
            for (const { menu } of FAMILIES) expect((await onChr(edgeChr!, `:put [:len [${menu} find]]`)).trim()).toBe("0");

            await ping();
            for (const { menu } of FAMILIES) {
                const seen = await counted(menu);
                expect(seen.cs0).toBeGreaterThanOrEqual(ARRIVED);
                expect(seen.ef).toBe(0);
                expect(seen.pcp0).toBe(seen.cs0);
            }
        },
        TEST_MS
    );
});
