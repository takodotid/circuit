import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const firstPeChr = process.env.CIRCUIT_TEST_CHR;
const pChr = process.env.CIRCUIT_TEST_CHR_B;
const secondPeChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-rsvp-te-options-")));

const TEST_MS = 420_000;

const WAIT_MS = 180_000;

const POLL_MS = 3000;

const STAYS_DOWN_MS = 30_000;

const PINGS = 100;
const ENOUGH_BACK = 90;
const PING_INTERVAL = 0.02;

const VLAN_MTU = 1496;

const LINK_BANDWIDTH = "10M";
const TUNNEL_BANDWIDTH = "1M";
const HALF_AND_MORE = "6M";

const VPWS = { id: 201, pw: 201 };

type Router = {
    name: string;
    chr: string;
    management: string;
    loopback: string;
    links: Record<string, string>;
    vpws?: string;
};

const FIRST_PE: Router = {
    name: "pe-01",
    chr: firstPeChr!,
    management: "10.0.0",
    loopback: "192.0.2.101",
    links: { "virtual-2": "192.0.2.17", "virtual-3": "192.0.2.21" },
    vpws: "203.0.113.1",
};
const P: Router = {
    name: "p-01",
    chr: pChr!,
    management: "10.0.1",
    loopback: "192.0.2.102",
    links: { "virtual-2": "192.0.2.18", "virtual-3": "192.0.2.25" },
};
const SECOND_PE: Router = {
    name: "pe-02",
    chr: secondPeChr!,
    management: "10.0.2",
    loopback: "192.0.2.103",
    links: { "virtual-2": "192.0.2.22", "virtual-3": "192.0.2.26" },
    vpws: "203.0.113.2",
};
const ROUTERS = [P, SECOND_PE, FIRST_PE];

const VIA_P = P.links["virtual-2"]!;
const DIRECT = SECOND_PE.links["virtual-2"]!;

const THROUGH_P = [
    { address: VIA_P, hop_type: "strict" },
    { address: SECOND_PE.links["virtual-3"]!, hop_type: "strict" },
];
const STRAIGHT = [{ address: DIRECT, hop_type: "strict" }];

const ADMIN_GROUPS = { leased: 0, fiber: 1 };
const GROUPS: Record<string, Record<string, string[]>> = {
    "pe-01": { "virtual-2": ["fiber"], "virtual-3": ["leased"] },
    "p-01": { "virtual-3": ["fiber"] },
};

type Lab = { tunnels?: string; groups?: boolean; cut?: boolean };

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

function eventually(check: () => boolean, within = WAIT_MS): boolean {
    const deadline = Date.now() + within;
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

function writeRouter(router: Router, { tunnels, groups, cut }: Lab): void {
    const [host, port] = router.chr.split(":");
    const links = Object.keys(router.links).filter((link) => !(cut && router === P && link === "virtual-3"));
    const ports = links
        .map((link) => `"${link}": { description: "lab link", addresses: ["${router.links[link]}/30"] },`)
        .join("\n            ");
    const ospf = links.map((link) => `"${link}": { network: "point-to-point" },`).join(" ");
    const far = router === FIRST_PE ? SECOND_PE : FIRST_PE;
    const vpws = router.vpws
        ? {
              vlan: `switching: { vlans: { vpws: { id: ${VPWS.id} } } },`,
              interfaces: `vlan_interface: { "vlan-vpws": { vlan: "vpws", mtu: ${VLAN_MTU}, addresses: ["${router.vpws}/26"] } },
        pseudowire: { "pw-vpws": { peer: "${far.loopback}", pw_id: ${VPWS.pw}, access_vlan: "vpws" } },`,
          }
        : { vlan: "", interfaces: "" };
    const linkGroups = (link: string) => {
        const names = groups ? GROUPS[router.name]?.[link] : undefined;
        return names ? `, admin_groups: ${JSON.stringify(names)}` : "";
    };
    const rsvpTe = `rsvp_te: {
                ${groups ? `admin_groups: ${JSON.stringify(ADMIN_GROUPS)},` : ""}
                interfaces: { ${links.map((link) => `"${link}": { bandwidth: "${LINK_BANDWIDTH}"${linkGroups(link)} }`).join(", ")} },
                ${router === FIRST_PE && tunnels ? `tunnels: ${tunnels},` : ""}
            },`;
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
        ${vpws.interfaces}
    },
    ${vpws.vlan}
    routing: {
        router_id: "${router.loopback}",
        ospf: { areas: { "0.0.0.0": { traffic_engineering: true, interfaces: { loopback: { passive: true }, ${ospf} } } } },
        mpls: {
            ldp: { lsr_id: "${router.loopback}", interfaces: ${JSON.stringify(links)} },
            ${rsvpTe}
        },
    },
});
`
    );
}

function writeLab(lab: Lab): void {
    for (const router of ROUTERS) writeRouter(router, lab);
}

function exec(device: string, ...commands: string[]): string {
    const { status, output } = circuit("exec", device, ...commands);
    expect(status).toBe(0);
    return output;
}

function tunnel(name: string): { forwarding: boolean; path?: string; nextHop?: string; detail: string } {
    const output = exec("pe-01", "/mpls traffic-eng tunnel print detail without-paging");
    const detail = output.split(/\n(?=\s*\d+\s)/).find((entry) => entry.includes(`name="${name}"`)) ?? "";
    const forwarding = /^\s*\d+\s+[A-Z ]*F[A-Z ]*name=/.test(detail);
    const on = /forwarding-on="(\w+), [^"]*Nexthop=(\d+\.\d+\.\d+\.\d+)/.exec(detail);
    return { forwarding, path: forwarding ? on?.[1] : undefined, nextHop: forwarding ? on?.[2] : undefined, detail };
}

function pingAcross(): number {
    const output = exec("pe-01", `:put [/ping ${SECOND_PE.vpws} count=${PINGS} interval=${PING_INTERVAL}]`);
    return Number(/^(\d+)\s*$/m.exec(output)?.[1] ?? 0);
}

function logTe(): void {
    for (const { name } of ROUTERS)
        exec(
            name,
            "/mpls traffic-eng export",
            "/mpls traffic-eng tunnel print detail without-paging",
            "/mpls traffic-eng flow print detail without-paging",
            "/mpls traffic-eng interface print detail without-paging"
        );
}

function apply(routers: readonly Router[] = ROUTERS): void {
    for (const { name } of routers) {
        circuit("diff", name);
        expect(circuit("apply", name, "--confirm").status).toBe(0);
        expect(circuit("diff", name).status).toBe(0);
    }
}

const PROTECTED = `{ "pe-02": {
    destination: "${SECOND_PE.loopback}",
    bandwidth: "${TUNNEL_BANDWIDTH}",
    explicit_path: ${JSON.stringify(THROUGH_P)},
    secondary_paths: { "pe-02-direct": { explicit_path: ${JSON.stringify(STRAIGHT)}, standby: true } },
    record_route: true,
} }`;

const contending = (low: number, high: number) => `{
    "pe-02": { destination: "${SECOND_PE.loopback}", bandwidth: "${HALF_AND_MORE}", explicit_path: ${JSON.stringify(STRAIGHT)}, setup_priority: ${low}, hold_priority: ${low} },
    "pe-02-video": { destination: "${SECOND_PE.loopback}", bandwidth: "${HALF_AND_MORE}", explicit_path: ${JSON.stringify(STRAIGHT)}, setup_priority: ${high}, hold_priority: ${high} },
}`;

const computed = (constraints: string) =>
    `{ "pe-02": { destination: "${SECOND_PE.loopback}", bandwidth: "${TUNNEL_BANDWIDTH}", cspf: true, ${constraints} } }`;

describe.skipIf(!pChr || !firstPeChr || !secondPeChr)("RSVP-TE tunnel options between three CHRs", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked in a triangle." } } });\n`);
        writeLab({ tunnels: PROTECTED });
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "The tunnel of pe-01 goes through p-01 and records its route, and its secondary path is on standby on the link between the PEs",
        () => {
            apply();
            const up = eventually(() => tunnel("pe-02").nextHop === VIA_P);
            logTe();
            expect(up).toBe(true);

            const { detail } = tunnel("pe-02");
            expect(detail).toContain('secondary="Path=pe-02-direct');
            expect(detail.replace(/\s+/g, "")).toMatch(/RecRoute=\{192\.0\.2\.25,\*\d+\*,192\.0\.2\.26,\*0\*\}/);
            expect(eventually(() => pingAcross() >= ENOUGH_BACK)).toBe(true);
        },
        TEST_MS
    );

    test(
        "While the link of p-01 to pe-02 is down, the tunnel and its pseudowire use the secondary path. When the link is up, they move back",
        () => {
            writeLab({ tunnels: PROTECTED, cut: true });
            apply([P]);
            const moved = eventually(() => {
                const now = tunnel("pe-02");
                return now.path === "secondary" && now.nextHop === DIRECT;
            });
            logTe();
            expect(moved).toBe(true);
            expect(eventually(() => pingAcross() >= ENOUGH_BACK)).toBe(true);
            for (const { name } of ROUTERS) expect(circuit("diff", name).status).toBe(0);

            writeLab({ tunnels: PROTECTED });
            apply([P]);
            const back = eventually(() => {
                const now = tunnel("pe-02");
                return now.path === "primary" && now.nextHop === VIA_P;
            });
            logTe();
            expect(back).toBe(true);
        },
        TEST_MS
    );

    test(
        "A tunnel with a higher priority gets the bandwidth of a tunnel with a lower priority, which goes down. When their priorities change, the first tunnel releases the bandwidth",
        () => {
            writeLab({ tunnels: contending(7, 0) });
            apply([FIRST_PE]);
            expect(eventually(() => tunnel("pe-02-video").forwarding && !tunnel("pe-02").forwarding)).toBe(true);
            Bun.sleepSync(STAYS_DOWN_MS);
            logTe();
            expect(tunnel("pe-02").forwarding).toBe(false);

            writeLab({ tunnels: contending(0, 7) });
            apply([FIRST_PE]);
            const swapped = eventually(() => tunnel("pe-02").forwarding && !tunnel("pe-02-video").forwarding);
            logTe();
            expect(swapped).toBe(true);
        },
        TEST_MS
    );

    test(
        "With CSPF, a tunnel does not use the link of one admin group, or uses only the link of a different group. OSPF sends the admin groups to each router",
        () => {
            writeLab({ tunnels: computed(`admin_groups: { exclude_group: ["leased"] }`), groups: true });
            apply();
            const around = eventually(() => tunnel("pe-02").nextHop === VIA_P);
            logTe();
            expect(around).toBe(true);

            writeLab({ tunnels: computed(`admin_groups: { include_any_group: ["leased"] }`), groups: true });
            apply([FIRST_PE]);
            const direct = eventually(() => tunnel("pe-02").nextHop === DIRECT);
            logTe();
            expect(direct).toBe(true);

            writeLab({ tunnels: computed(`admin_groups: { include_all_group: ["fiber"] }`), groups: true });
            apply([FIRST_PE]);
            const fiber = eventually(() => tunnel("pe-02").nextHop === VIA_P);
            logTe();
            expect(fiber).toBe(true);
        },
        TEST_MS
    );

    test(
        "Without the options, each apply removes their paths and settings, and then the diff has no changes",
        () => {
            writeLab({ tunnels: `{ "pe-02": { destination: "${SECOND_PE.loopback}", explicit_path: ${JSON.stringify(THROUGH_P)} } }` });
            apply();
            expect(eventually(() => tunnel("pe-02").nextHop === VIA_P)).toBe(true);
            const exported = exec("pe-01", "/mpls traffic-eng export");
            logTe();
            expect(exported).not.toMatch(/pe-02-direct|pe-02-video|secondary-paths|affinity|priority|record-route|resource-class/);
        },
        TEST_MS
    );
});
