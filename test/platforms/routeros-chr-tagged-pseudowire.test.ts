import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const pChr = process.env.CIRCUIT_TEST_CHR;
const firstPeChr = process.env.CIRCUIT_TEST_CHR_B;
const secondPeChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-tagged-pseudowire-")));

const TEST_MS = 300_000;

const WAIT_MS = 90_000;

const POLL_MS = 3000;

const VLAN_MTU = 1496;

const INNER_MTU = 1492;

const PW_ID = 210;

const VLANS = { first: 210, second: 211, qinq: 300 };
const CUSTOMER_VLAN = 10;

const TAGGED_FEC = /\bpw-fec=800004/;
const RAW_FEC = /\bpw-fec=800005/;

type Mode = "trunk" | "qinq" | "access";

type Router = {
    name: string;
    chr: string;
    management: string;
    loopback: string;
    links: Record<string, string>;
    first?: string;
    second?: string;
    customer?: string;
};

const P: Router = {
    name: "p-01",
    chr: pChr!,
    management: "10.0.0",
    loopback: "192.0.2.101",
    links: { "virtual-2": "192.0.2.17", "virtual-3": "192.0.2.21" },
};
const FIRST_PE: Router = {
    name: "pe-01",
    chr: firstPeChr!,
    management: "10.0.1",
    loopback: "192.0.2.102",
    links: { "virtual-2": "192.0.2.18" },
    first: "198.51.100.1",
    second: "198.51.100.65",
    customer: "198.51.100.129",
};
const SECOND_PE: Router = {
    name: "pe-02",
    chr: secondPeChr!,
    management: "10.0.2",
    loopback: "192.0.2.103",
    links: { "virtual-2": "192.0.2.22" },
    first: "198.51.100.2",
    second: "198.51.100.66",
    customer: "198.51.100.130",
};
const ROUTERS = [P, FIRST_PE, SECOND_PE];
const PES = [FIRST_PE, SECOND_PE];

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

const MEMBERSHIP: Record<Mode, string> = {
    trunk: `trunk_vlans: ["first", "second", "qinq"]`,
    qinq: `qinq_vlan: "qinq"`,
    access: `access_vlan: "first"`,
};

function writeRouter(router: Router, mode: Mode | undefined): void {
    const [host, port] = router.chr.split(":");
    const ports = Object.entries(router.links)
        .map(([link, address]) => `"${link}": { description: "lab link", addresses: ["${address}/30"] },`)
        .join("\n            ");
    const ospf = Object.keys(router.links)
        .map((link) => `"${link}": { network: "point-to-point" },`)
        .join(" ");

    const far = router === FIRST_PE ? SECOND_PE : FIRST_PE;
    const pe = router !== P;
    const vlans = pe ? `first: { id: ${VLANS.first} }, second: { id: ${VLANS.second} }, qinq: { id: ${VLANS.qinq} }` : "";
    const vlanInterfaces = pe
        ? `"vlan-first": { vlan: "first", mtu: ${VLAN_MTU}, addresses: ["${router.first}/26"] },
            "vlan-second": { vlan: "second", mtu: ${VLAN_MTU}, addresses: ["${router.second}/26"] },
            "vlan-qinq": { vlan: "qinq", mtu: ${VLAN_MTU} },
            "vlan-customer": { vlan: "qinq", inner_vlan_id: ${CUSTOMER_VLAN}, mtu: ${INNER_MTU}, addresses: ["${router.customer}/26"] },`
        : "";
    const pseudowire = pe && mode ? `"pw-tagged": { peer: "${far.loopback}", pw_id: ${PW_ID}, ${MEMBERSHIP[mode]} }` : "";

    write(
        `sites/lab/${router.name}.ts`,
        `import { lab } from "../../circuit";

export default lab.device({
    name: "${router.name}",
    site: "lab",
    platform: "routeros",
    model: "CHR",
    connection: { host: "${host}", port: ${port}, user: "operator" },
    system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    management: { allow: ["${router.management}.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["${router.management}.1/24"] },
            ${ports}
        },
        loopback: { loopback: { addresses: ["${router.loopback}/32"] } },
        vlan_interface: {
            ${vlanInterfaces}
        },
        pseudowire: { ${pseudowire} },
    },
    switching: { vlans: { ${vlans} } },
    routing: {
        router_id: "${router.loopback}",
        ospf: { areas: { "0.0.0.0": { interfaces: { loopback: { passive: true }, ${ospf} } } } },
        mpls: { ldp: { lsr_id: "${router.loopback}", interfaces: ${JSON.stringify(Object.keys(router.links))} } },
    },
});
`
    );
}

function writeLab(mode: Mode | undefined): void {
    for (const router of ROUTERS) writeRouter(router, mode);
}

function exec(device: string, ...commands: string[]): string {
    const { status, output } = circuit("exec", device, ...commands);
    expect(status).toBe(0);
    return output;
}

function running(device: string): boolean {
    return /^\s*\d+\s+[A-Z]*R[A-Z]*\s+name="pw-tagged"/m.test(exec(device, "/interface vpls print detail without-paging"));
}

function sentFec(device: string): string {
    return exec(device, "/mpls ldp local-mapping print detail without-paging");
}

function pings(device: string, address: string): boolean {
    return /received=[1-9]/.test(exec(device, `/ping ${address} count=3`));
}

function logPseudowire(): void {
    for (const { name } of PES)
        exec(
            name,
            "/interface vpls print detail without-paging",
            "/interface bridge port print detail without-paging",
            "/interface bridge vlan print detail without-paging"
        );
}

function applyPes(): void {
    for (const { name } of PES) {
        expect(circuit("apply", name, "--confirm").status).toBe(0);
        expect(circuit("diff", name).status).toBe(0);
    }
}

describe.skipIf(!pChr || !firstPeChr || !secondPeChr)("A pseudowire that transmits tagged VLANs, and then a QinQ VLAN", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);
        writeLab("trunk");
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "A trunk pseudowire is in tagged mode, PW type 4. The frames of each VLAN go with their tag into the same VLAN at the far PE",
        () => {
            for (const { name } of ROUTERS) {
                circuit("diff", name);
                expect(circuit("apply", name, "--confirm").status).toBe(0);
                expect(circuit("diff", name).status).toBe(0);
            }
            const up = eventually(() => running(FIRST_PE.name) && running(SECOND_PE.name));
            logPseudowire();
            expect(up).toBe(true);
            expect(sentFec(FIRST_PE.name)).toMatch(TAGGED_FEC);

            expect(eventually(() => pings(FIRST_PE.name, SECOND_PE.first!))).toBe(true);
            expect(eventually(() => pings(FIRST_PE.name, SECOND_PE.second!))).toBe(true);
            expect(eventually(() => pings(FIRST_PE.name, SECOND_PE.customer!))).toBe(true);
            for (const { name } of ROUTERS) expect(circuit("diff", name).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "A QinQ pseudowire is in raw mode, PW type 5, and the tagged frames of the customer go through it in the QinQ VLAN",
        () => {
            writeLab("qinq");
            applyPes();
            const up = eventually(() => running(FIRST_PE.name) && running(SECOND_PE.name));
            logPseudowire();
            expect(up).toBe(true);
            expect(eventually(() => RAW_FEC.test(sentFec(FIRST_PE.name)))).toBe(true);
            expect(eventually(() => pings(FIRST_PE.name, SECOND_PE.customer!))).toBe(true);
            for (const { name } of PES) expect(circuit("diff", name).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "On an access port again, the pseudowire is in raw mode and transmits its VLAN untagged",
        () => {
            writeLab("access");
            applyPes();
            const up = eventually(() => running(FIRST_PE.name) && running(SECOND_PE.name));
            logPseudowire();
            expect(up).toBe(true);
            expect(eventually(() => pings(FIRST_PE.name, SECOND_PE.first!))).toBe(true);
            for (const { name } of PES) expect(circuit("diff", name).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "Without the pseudowire, each apply removes it and its bridge port, and then the diff has no changes",
        () => {
            writeLab(undefined);
            for (const { name } of PES) {
                expect(circuit("apply", name, "--confirm").status).toBe(0);
                expect(circuit("diff", name).status).toBe(0);
                expect(exec(name, "/interface vpls export")).not.toMatch(/^add /m);
            }
        },
        TEST_MS
    );
});
