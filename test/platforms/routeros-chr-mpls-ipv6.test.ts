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
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-mpls-ipv6-")));

const TEST_MS = 300_000;

const WAIT_MS = 90_000;

const POLL_MS = 3000;

const ROUTERS = ["p-01", "pe-01", "pe-02"] as const;
type Router = (typeof ROUTERS)[number];

const LOOPBACK: Record<Router, { v4: string; v6: string }> = {
    "p-01": { v4: "192.0.2.101", v6: "2001:db8:ffff::101" },
    "pe-01": { v4: "192.0.2.102", v6: "2001:db8:ffff::102" },
    "pe-02": { v4: "192.0.2.103", v6: "2001:db8:ffff::103" },
};

const LINKS: Record<Router, Record<string, string[]>> = {
    "p-01": { "virtual-2": ["192.0.2.17/30", "2001:db8:0:12::1/64"], "virtual-3": ["192.0.2.21/30"] },
    "pe-01": { "virtual-2": ["192.0.2.18/30", "2001:db8:0:12::2/64"] },
    "pe-02": { "virtual-2": ["192.0.2.22/30"] },
};

const MANAGEMENT: Record<Router, string> = { "p-01": "10.0.0", "pe-01": "10.0.1", "pe-02": "10.0.2" };

type Pe = "pe-01" | "pe-02";

const BANK: Record<Pe, { v4: string; v6: string }> = {
    "pe-01": { v4: "198.51.100.1", v6: "2001:db8:101::1" },
    "pe-02": { v4: "198.51.100.2", v6: "2001:db8:101::2" },
};

const BANK_TARGET = "64500:101";

const FIRST_HOP = "2001:db8:0:12::1";

const PREFIXES = {
    loopbacks: ["192.0.2.96/27", "2001:db8:ffff::/64"],
    links: ["192.0.2.16/28", "2001:db8:0:12::/64"],
};

const FIRST_LINK_V4 = "192.0.2.16/30";
const FIRST_LINK_V6 = "2001:db8:0:12::/64";

const FIRST_DYNAMIC_LABEL = 16;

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

type Lab = { ipv6: boolean; policies?: boolean; targets?: boolean; l3vpn?: boolean };

function writeRouter(name: Router, chr: string, { ipv6, policies = false, targets = false, l3vpn = false }: Lab): void {
    const [host, port] = chr.split(":");
    const ports = Object.entries(LINKS[name])
        .map(([link, addresses]) => `"${link}": { description: "lab link", addresses: ${JSON.stringify(addresses)} },`)
        .join("\n            ");
    const ospf = Object.keys(LINKS[name])
        .map((link) => `"${link}": { network: "point-to-point" },`)
        .join(" ");
    const families = ipv6 ? `address_families: ["ipv4", "ipv6"], ipv6_transport_address: "${LOOPBACK[name].v6}", ` : "";
    const target = { "pe-01": LOOPBACK["pe-02"].v4, "pe-02": LOOPBACK["pe-01"].v4 }[name as "pe-01" | "pe-02"];
    const targeted = targets ? `prefer_ipv4_transport: true, ${target ? `targets: ["${target}"], ` : ""}` : "";
    const policy = {
        "p-01": { way: "import_policy", set: "links", then: "reject" },
        "pe-01": { way: "export_policy", set: "loopbacks", then: "accept" },
    }[name as "p-01" | "pe-01"] as { way: string; set: keyof typeof PREFIXES; then: "accept" | "reject" } | undefined;
    const labels = policies && policy ? `${policy.way}: "labels", ` : "";
    const other = policy?.then === "accept" ? "reject" : "accept";
    const policyBlocks =
        policies && policy
            ? `prefix_sets: { ${policy.set}: { prefixes: ${JSON.stringify(PREFIXES[policy.set])} } },
        policies: { labels: [{ if: { prefix_set: "${policy.set}" }, then: "${policy.then}" }, { then: "${other}" }] },`
            : "";
    const peer = { "pe-01": "pe-02", "pe-02": "pe-01" }[name as Pe] as Pe | undefined;
    const bank = l3vpn && peer ? BANK[name as Pe] : undefined;
    const bankLoopback = bank ? `"bank-lo": { addresses: ["${bank.v4}/32", "${bank.v6}/128"], vrf: "bank" },` : "";
    const vpn =
        bank && peer
            ? `vrfs: { bank: { route_distinguisher: "${BANK_TARGET}", route_targets: { import: ["${BANK_TARGET}"], export: ["${BANK_TARGET}"] } } },
        bgp: {
            neighbors: {
                "${peer}": { address: "${LOOPBACK[peer].v4}", remote_as: 64500, local_address: "${LOOPBACK[name].v4}", address_families: ["vpnv4"] },
                "${peer}-v6": { address: "${LOOPBACK[peer].v6}", remote_as: 64500, local_address: "${LOOPBACK[name].v6}", address_families: ["vpnv6"] },
            },
        },`
            : "";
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
    management: { allow: ["${MANAGEMENT[name]}.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["${MANAGEMENT[name]}.1/24"] },
            ${ports}
        },
        loopback: { loopback: { addresses: ["${LOOPBACK[name].v4}/32", "${LOOPBACK[name].v6}/128"] }, ${bankLoopback} },
    },
    routing: {
        router_id: "${LOOPBACK[name].v4}",
        ospf: { address_families: ["ipv4", "ipv6"], areas: { "0.0.0.0": { interfaces: { loopback: { passive: true }, ${ospf} } } } },
        mpls: { ldp: { lsr_id: "${LOOPBACK[name].v4}", ${families}${targeted}${labels}interfaces: ${JSON.stringify(Object.keys(LINKS[name]))} } },
        ${policyBlocks}
        ${vpn}
    },
});
`
    );
}

function writeLab(lab: Lab): void {
    writeRouter("p-01", pChr!, lab);
    writeRouter("pe-01", firstPeChr!, lab);
    writeRouter("pe-02", secondPeChr!, lab);
}

function exec(device: string, ...commands: string[]): string {
    const { status, output } = circuit("exec", device, ...commands);
    expect(status).toBe(0);
    return output;
}

function applyAll(routers: readonly Router[] = ROUTERS): void {
    for (const device of routers) {
        expect(circuit("apply", device, "--confirm").status).toBe(0);
        expect(circuit("diff", device).status).toBe(0);
    }
}

function sessions(router: Router): Record<string, { flags: string; transport: string }> {
    return Object.fromEntries(
        exec(router, "/mpls ldp neighbor print detail without-paging")
            .split("\n")
            .flatMap((line) => {
                const row = /^\s*\d+\s+([A-Za-z ]*?)\s*transport=(\S+).*?\bpeer=(\d+\.\d+\.\d+\.\d+):0/.exec(line);
                return row?.[1]!.includes("O") ? [[row[3]!, { flags: row[1]!, transport: row[2]! }]] : [];
            })
    );
}

function labelsFrom(lsrId: string): string[] {
    return exec("p-01", "/mpls ldp remote-mapping print without-paging")
        .split("\n")
        .flatMap((line) => {
            const row = /\bmain\s+(\S+)\s.*\s(\d+\.\d+\.\d+\.\d+):0\s*$/.exec(line);
            return row?.[2] === lsrId ? [row[1]!] : [];
        });
}

function tracedLabel(): number | undefined {
    const output = exec("pe-01", `/tool traceroute ${LOOPBACK["pe-02"].v6} src-address=${LOOPBACK["pe-01"].v6} count=3`);
    const hop = output.split("\n").find((line) => line.includes(FIRST_HOP) && line.includes("MPLS:L="));
    const label = hop && /MPLS:L=(\d+)/.exec(hop);
    return label ? Number(label[1]) : undefined;
}

function bankLabel(pe: Pe, family: "v4" | "v6"): number | undefined {
    const other: Pe = pe === "pe-01" ? "pe-02" : "pe-01";
    const length = family === "v4" ? 32 : 128;
    const output = exec(pe, `/routing route print detail where routing-table=bank and dst-address=${BANK[other][family]}/${length}`);
    const label = /\blabel=(\d+)/.exec(output);
    return label ? Number(label[1]) : undefined;
}

function bankPings(pe: Pe, family: "v4" | "v6"): boolean {
    const other: Pe = pe === "pe-01" ? "pe-02" : "pe-01";
    const output = exec(pe, `/ping ${BANK[other][family]} src-address=${BANK[pe][family]} vrf=bank count=3`);
    return /received=[1-9]/.test(output);
}

function logL3vpn(): void {
    for (const device of ["pe-01", "pe-02"])
        exec(
            device,
            "/routing bgp export",
            "/routing bgp session print detail",
            "/routing route print detail where routing-table=bank",
            "/mpls forwarding-table print detail"
        );
}

function logLdp(): void {
    for (const device of ROUTERS)
        exec(
            device,
            "/mpls ldp export verbose",
            "/mpls ldp neighbor print detail without-paging",
            "/mpls ldp remote-mapping print without-paging",
            "/mpls forwarding-table print without-paging"
        );
}

describe.skipIf(!pChr || !firstPeChr || !secondPeChr)("LDP for IPv6 between three CHRs", () => {
    beforeAll(() => {
        write(
            "circuit.ts",
            `export const lab = circuit({ asn: 64500, sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`
        );
        writeLab({ ipv6: false });
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "With LDP only for IPv4, each apply converges, and p-01 holds only IPv4 labels",
        () => {
            for (const device of ROUTERS) {
                circuit("diff", device);
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            const up = eventually(() => labelsFrom(LOOPBACK["pe-01"].v4).includes(LOOPBACK["pe-01"].v4));
            logLdp();
            expect(up).toBe(true);
            expect(labelsFrom(LOOPBACK["pe-01"].v4)).not.toContain(LOOPBACK["pe-01"].v6);
        },
        TEST_MS
    );

    test(
        "With LDP for IPv4 and IPv6, each apply converges, and IPv6 routes get labels. The traffic between the IPv6 loopbacks of the PEs goes through p-01 with a label",
        () => {
            writeLab({ ipv6: true });
            applyAll();

            const labeled = eventually(
                () =>
                    labelsFrom(LOOPBACK["pe-01"].v4).includes(LOOPBACK["pe-01"].v6) &&
                    labelsFrom(LOOPBACK["pe-02"].v4).includes(LOOPBACK["pe-02"].v6)
            );
            logLdp();
            expect(labeled).toBe(true);
            expect(labelsFrom(LOOPBACK["pe-01"].v4)).toContain(LOOPBACK["pe-01"].v4);
            expect(sessions("p-01")[LOOPBACK["pe-01"].v4]?.transport).toBe(LOOPBACK["pe-01"].v6);

            let label: number | undefined;
            expect(
                eventually(() => {
                    label = tracedLabel();
                    return label !== undefined;
                })
            ).toBe(true);
            expect(label).toBeGreaterThanOrEqual(FIRST_DYNAMIC_LABEL);

            for (const device of ROUTERS) expect(circuit("diff", device).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "The policies of LDP control IPv4 and IPv6. The router p-01 accepts no label for a link, and pe-01 gives labels only for its loopbacks",
        () => {
            writeLab({ ipv6: true, policies: true });
            applyAll(["p-01", "pe-01"]);
            const filtered = eventually(() => {
                const first = labelsFrom(LOOPBACK["pe-01"].v4);
                const second = labelsFrom(LOOPBACK["pe-02"].v4);
                return (
                    first.includes(LOOPBACK["pe-01"].v6) &&
                    first.includes(LOOPBACK["pe-01"].v4) &&
                    !first.includes(FIRST_LINK_V6) &&
                    !first.includes(`${MANAGEMENT["pe-01"]}.0/24`) &&
                    second.includes(LOOPBACK["pe-02"].v6) &&
                    !second.includes(FIRST_LINK_V4) &&
                    !second.includes(FIRST_LINK_V6)
                );
            });
            logLdp();
            expect(filtered).toBe(true);
            expect(eventually(() => tracedLabel() !== undefined)).toBe(true);

            writeLab({ ipv6: true });
            applyAll(["p-01", "pe-01"]);
            expect(eventually(() => labelsFrom(LOOPBACK["pe-02"].v4).includes(FIRST_LINK_V6))).toBe(true);
        },
        TEST_MS
    );

    test(
        "With sessions through IPv4, each apply converges, and the PEs hold a targeted session between their LSR IDs. The IPv6 routes keep their labels until the sessions use IPv6 again",
        () => {
            writeLab({ ipv6: true, targets: true });
            applyAll();
            const up = eventually(() => {
                const targeted = sessions("pe-01")[LOOPBACK["pe-02"].v4];
                return (
                    targeted?.transport === LOOPBACK["pe-02"].v4 &&
                    targeted.flags.includes("t") &&
                    sessions("p-01")[LOOPBACK["pe-01"].v4]?.transport === LOOPBACK["pe-01"].v4 &&
                    labelsFrom(LOOPBACK["pe-01"].v4).includes(LOOPBACK["pe-01"].v6)
                );
            });
            logLdp();
            expect(up).toBe(true);
            expect(eventually(() => tracedLabel() !== undefined)).toBe(true);
            for (const device of ROUTERS) expect(circuit("diff", device).status).toBe(0);

            writeLab({ ipv6: true });
            applyAll();
            const back = eventually(
                () =>
                    sessions("p-01")[LOOPBACK["pe-01"].v4]?.transport === LOOPBACK["pe-01"].v6 &&
                    sessions("pe-01")[LOOPBACK["pe-02"].v4] === undefined
            );
            logLdp();
            expect(back).toBe(true);
        },
        TEST_MS
    );

    test(
        "With vpnv6, each apply converges, and each VRF gets the IPv4 and IPv6 routes of the other with a label. The two VRFs can ping each other with IPv4 and IPv6",
        () => {
            writeLab({ ipv6: true, l3vpn: true });
            applyAll(["pe-01", "pe-02"]);

            const arrived = eventually(() =>
                (["pe-01", "pe-02"] as const).every((pe) => bankLabel(pe, "v4") !== undefined && bankLabel(pe, "v6") !== undefined)
            );
            logL3vpn();
            expect(arrived).toBe(true);
            expect(bankLabel("pe-02", "v6")).toBeGreaterThanOrEqual(FIRST_DYNAMIC_LABEL);
            for (const pe of ["pe-01", "pe-02"] as const)
                for (const family of ["v6", "v4"] as const) expect(eventually(() => bankPings(pe, family))).toBe(true);

            for (const device of ROUTERS) expect(circuit("diff", device).status).toBe(0);

            writeLab({ ipv6: true });
            applyAll(["pe-01", "pe-02"]);
            for (const device of ["pe-01", "pe-02"]) expect(exec(device, "/routing bgp export", "/ip vrf export")).not.toMatch(/^add /m);
        },
        TEST_MS
    );

    test(
        "When LDP is only for IPv4 again, each apply converges and removes the IPv6 labels",
        () => {
            writeLab({ ipv6: false });
            applyAll();
            const gone = eventually(
                () =>
                    !labelsFrom(LOOPBACK["pe-01"].v4).includes(LOOPBACK["pe-01"].v6) &&
                    labelsFrom(LOOPBACK["pe-01"].v4).includes(LOOPBACK["pe-01"].v4)
            );
            logLdp();
            expect(gone).toBe(true);
        },
        TEST_MS
    );
});
