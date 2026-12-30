import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const firstChr = process.env.CIRCUIT_TEST_CHR;
const firstRest = process.env.CHR_REST;
const secondChr = process.env.CIRCUIT_TEST_CHR_B;
const thirdChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";
const withoutChrs = !firstChr || !firstRest || !secondChr || !thirdChr;

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-stp-")));

const TEST_MS = 300_000;

const BPDU_ADDRESS = "01:80:C2:00:00:00";
const BPDU = `${BPDU_ADDRESS}/FF:FF:FF:FF:FF:FF`;

const LISTEN_S = 8;

const PRIORITY = { second: 4096, third: 61440 };

const DOWN_S = 2;
const FIRST_LOOK_MS = 250;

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

function writeNetwork(): void {
    write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);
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

function writeFirst(stp?: string): void {
    writeDevice(
        "r-01",
        firstChr!,
        `management: { allow: ["10.0.0.0/24"], ssh: {}, http: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "r-02", access_vlan: "lan"${stp ? `, stp: ${stp}` : ""} },
            "virtual-3": { description: "r-03", access_vlan: "lan" },
        },
    },
    switching: { stp: {}, vlans: { lan: { id: 10 } } },`
    );
}

function writeNeighbor(
    name: "r-02" | "r-03",
    chr: string,
    network: string,
    { priority, edge, loop }: { priority?: number; edge?: boolean; loop?: boolean }
): void {
    const other = name === "r-02" ? "r-03" : "r-02";
    writeDevice(
        name,
        chr,
        `management: { allow: ["${network}.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["${network}.1/24"] },
            "virtual-2": { description: "r-01", access_vlan: "lan"${edge ? ", stp: { edge: true }" : ""} },${loop ? `\n            "virtual-3": { description: "${other}", access_vlan: "lan" },` : ""}
        },
    },
    switching: { ${priority === undefined ? "" : `stp: { priority: ${priority} }, `}vlans: { lan: { id: 10 } } },`
    );
}

async function typed(script: string): Promise<string> {
    const response = await fetch(`http://${firstRest}/rest/execute`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`operator:${password}`)}`, "content-type": "application/json" },
        body: JSON.stringify({ script, "as-string": "" }),
    });
    const text = await response.text();
    console.log(`r-01 typed ${script}: ${response.status} ${text}`);
    expect(response.ok).toBe(true);
    return (JSON.parse(text) as { ret?: string }).ret ?? "";
}

function exec(device: string, command: string): string {
    const { status, output } = circuit("exec", device, command);
    expect(status).toBe(0);
    return output;
}

function apply(...devices: string[]): void {
    for (const device of devices) {
        circuit("diff", device);
        expect(circuit("apply", device, "--confirm").status).toBe(0);
        expect(circuit("diff", device).status).toBe(0);
    }
}

function bpdusFromFirst(device: string): number {
    const output = exec(device, `/tool sniffer quick interface=ether2 mac-address=${BPDU_ADDRESS} duration=${LISTEN_S}s`);
    const received = new RegExp(`^ether2\\s+\\S+\\s+(\\d+)\\s+<-\\s+\\S+\\s+${BPDU_ADDRESS}\\s`, "gm");
    return new Set([...output.matchAll(received)].map(([, number]) => number)).size;
}

function firstIsRoot(): boolean {
    return /root-bridge: yes/.test(exec("r-01", "/interface bridge monitor bridge once"));
}

function bridgePort(device: string): Record<string, string> {
    const output = exec(device, "/interface bridge port monitor [find interface=ether2] once");
    return Object.fromEntries([...output.matchAll(/^\s*([a-z-]+): (\S*)/gm)].map(([, name, value]) => [name, value]));
}

async function firstLookAfterUp(): Promise<Record<string, string>> {
    const printed = await typed(
        `/interface ethernet disable ether2; :delay ${DOWN_S}s; /interface ethernet enable ether2; :delay ${FIRST_LOOK_MS}ms; :put [/interface bridge port monitor [find interface=ether2] once as-value]`
    );
    return Object.fromEntries(
        printed
            .trim()
            .split(";")
            .map((pair) => pair.split("=", 2))
    );
}

function settle(): void {
    Bun.sleepSync(LISTEN_S * 1000);
}

afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe.skipIf(withoutChrs)("A port of a CHR with stp: false sends no BPDUs, and ignores the BPDUs that it gets", () => {
    beforeAll(() => {
        writeNetwork();
        writeFirst("false");
        writeNeighbor("r-02", secondChr!, "10.0.1", { priority: PRIORITY.second });
        writeNeighbor("r-03", thirdChr!, "10.0.2", { priority: PRIORITY.third });
    });

    test(
        "From the port of r-01 with stp: false, r-02 gets no BPDUs. From the other port, r-03 gets BPDUs, and r-01 continues to be the root",
        () => {
            apply("r-02", "r-03", "r-01");
            settle();
            exec("r-01", "/interface bridge port monitor [find] once");

            expect(firstIsRoot()).toBe(true);
            expect(bpdusFromFirst("r-02")).toBe(0);
            expect(bpdusFromFirst("r-03")).toBeGreaterThan(0);
        },
        TEST_MS
    );

    test(
        "The apply removes the bridge filter rules that Circuit wrote for stp: false before, and then the diff has no changes",
        async () => {
            await typed(
                `/interface bridge filter add action=drop chain=input comment="ether2 out of spanning tree" dst-mac-address=${BPDU} in-interface=ether2; /interface bridge filter add action=drop chain=output comment="ether2 out of spanning tree" dst-mac-address=${BPDU} out-interface=ether2`
            );
            expect(circuit("diff", "r-01").status).not.toBe(0);
            expect(circuit("apply", "r-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "r-01").status).toBe(0);
            expect(exec("r-01", ":put [:len [/interface bridge filter find]]")).toMatch(/^0$/m);
        },
        TEST_MS
    );

    test(
        "Without stp: false, the apply puts the port in the spanning tree again, and r-01 uses r-02 as its root. Then the diff has no changes",
        () => {
            writeFirst();
            apply("r-01");
            settle();
            exec("r-01", "/interface bridge port monitor [find] once");

            expect(firstIsRoot()).toBe(false);
            expect(bpdusFromFirst("r-03")).toBeGreaterThan(0);
        },
        TEST_MS
    );
});

describe.skipIf(withoutChrs)(
    "An edge port of a CHR forwards immediately and sends BPDUs, and the first BPDU that it gets puts it in the spanning tree",
    () => {
        beforeAll(() => {
            writeNetwork();
            writeNeighbor("r-03", thirdChr!, "10.0.2", { priority: PRIORITY.third });
        });

        test(
            "To a host, the edge port of r-01 forwards when it goes up and sends BPDUs, but a port without edge waits",
            async () => {
                writeNeighbor("r-02", secondChr!, "10.0.1", {});
                writeFirst();
                apply("r-02", "r-01");
                expect(await firstLookAfterUp()).toMatchObject({ role: "designated-port", "edge-port": "false", forwarding: "false" });

                writeFirst("{ edge: true }");
                apply("r-01");
                expect(await firstLookAfterUp()).toMatchObject({ role: "designated-port", "edge-port": "true", forwarding: "true" });
                expect(exec("r-01", "/interface bridge port export")).toContain("edge=yes-discover");

                expect(bpdusFromFirst("r-02")).toBeGreaterThan(0);
            },
            TEST_MS
        );

        test(
            "When r-02 sends BPDUs with a better priority, the edge port of r-01 becomes its root port",
            () => {
                writeNeighbor("r-02", secondChr!, "10.0.1", { priority: PRIORITY.second });
                apply("r-02");
                settle();

                expect(bridgePort("r-01")).toMatchObject({ role: "root-port", "edge-port": "no", forwarding: "yes" });
                expect(firstIsRoot()).toBe(false);
                expect(circuit("diff", "r-01").status).toBe(0);
            },
            TEST_MS
        );

        test(
            "In a loop, the edge port of r-03 to r-01 gets the BPDUs of r-01 and blocks",
            () => {
                writeNeighbor("r-02", secondChr!, "10.0.1", { priority: PRIORITY.second, loop: true });
                writeNeighbor("r-03", thirdChr!, "10.0.2", { priority: PRIORITY.third, loop: true, edge: true });
                apply("r-02", "r-03");
                settle();

                expect(bridgePort("r-03")).toMatchObject({ role: "alternate-port", "edge-port": "no", forwarding: "no" });
            },
            TEST_MS
        );

        test(
            "With BPDU guard, the first BPDU shuts down the edge port, and then the diff has no changes",
            () => {
                writeFirst("{ edge: true, bpdu_guard: true }");
                apply("r-01");
                settle();

                expect(exec("r-01", '/log print where message~"bpdu-guard"')).toContain("bpdu-guard disabling ether2 due to received bpdu");
                expect(bridgePort("r-01")).toMatchObject({ status: "inactive" });
                expect(circuit("diff", "r-01").status).toBe(0);
            },
            TEST_MS
        );

        test(
            "The apply adds discovery to an edge port that Circuit wrote before without discovery, and the port is in the spanning tree again",
            async () => {
                writeFirst("{ edge: true }");
                apply("r-01");
                await typed("/interface bridge port set [find interface=ether2] edge=yes");

                const diff = circuit("diff", "r-01");
                expect(diff.status).not.toBe(0);
                expect(diff.output).toContain("edge=yes-discover");
                apply("r-01");
                settle();

                expect(bridgePort("r-01")).toMatchObject({ role: "root-port", "edge-port": "no", forwarding: "yes" });
            },
            TEST_MS
        );
    }
);
