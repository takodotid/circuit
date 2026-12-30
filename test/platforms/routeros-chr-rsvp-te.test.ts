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
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-rsvp-te-")));

const TEST_MS = 300_000;

const WAIT_MS = 90_000;

const POLL_MS = 3000;

const STAYS_DOWN_MS = 30_000;

const PINGS = 100;

const ENOUGH_BACK = 90;

const PING_INTERVAL = 0.02;

const COUNTER_SETTLE_MS = 2000;
const COUNTER_READS = 5;

const VLAN_MTU = 1496;

const LINK_BANDWIDTH = "10M";
const TUNNEL_BANDWIDTH = "1M";
const TOO_MUCH = "20M";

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

const THROUGH_P = [
    { address: P.links["virtual-2"]!, hop_type: "strict" },
    { address: SECOND_PE.links["virtual-3"]!, hop_type: "strict" },
];

type Tunnel = { path: "explicit" | "cspf"; bandwidth: string };

type Mode = "ldp" | "ospf-te" | "te";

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

function writeRouter(router: Router, mode: Mode, tunnel?: Tunnel): void {
    const te = mode === "te";
    const ospfTe = mode !== "ldp";
    const [host, port] = router.chr.split(":");
    const links = Object.keys(router.links);
    const ports = Object.entries(router.links)
        .map(([link, address]) => `"${link}": { description: "lab link", addresses: ["${address}/30"] },`)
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
    const path = tunnel?.path === "cspf" ? "cspf: true" : `explicit_path: ${JSON.stringify(THROUGH_P)}`;
    const tunnels = tunnel
        ? `tunnels: { "pe-02": { destination: "${SECOND_PE.loopback}", bandwidth: "${tunnel.bandwidth}", ${path} } },`
        : "";
    const rsvpTe = te
        ? `rsvp_te: { interfaces: { ${links.map((link) => `"${link}": { bandwidth: "${LINK_BANDWIDTH}" }`).join(", ")} }, ${tunnels} },`
        : "";
    const routing = `routing: {
        router_id: "${router.loopback}",
        ospf: { areas: { "0.0.0.0": { ${ospfTe ? "traffic_engineering: true," : ""} interfaces: { loopback: { passive: true }, ${ospf} } } } },
        mpls: {
            ldp: { lsr_id: "${router.loopback}", interfaces: ${JSON.stringify(links)} },
            ${rsvpTe}
        },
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
    ${routing}
});
`
    );
}

function writeLab(mode: Mode, tunnel?: Tunnel): void {
    for (const router of ROUTERS) writeRouter(router, mode, router === FIRST_PE ? tunnel : undefined);
}

function crashes(device: string): number {
    const output = exec(device, `:put [:len [/log find where message~"supout.rif file generated"]]`);
    return Number(/^(\d+)\s*$/m.exec(output)?.[1] ?? Number.NaN);
}

function applyWithoutCrash(routers: readonly Router[]): void {
    const before = routers.map(({ name }) => crashes(name));
    apply(routers);
    expect(routers.map(({ name }) => crashes(name))).toEqual(before);
}

function exec(device: string, ...commands: string[]): string {
    const { status, output } = circuit("exec", device, ...commands);
    expect(status).toBe(0);
    return output;
}

function tunnelNextHop(): string | undefined {
    const output = exec("pe-01", "/mpls traffic-eng tunnel print detail without-paging");
    if (!/^\s*\d+\s+F\s+name="pe-02"/m.test(output)) return undefined;
    return /forwarding-on="[^"]*Nexthop=(\d+\.\d+\.\d+\.\d+)/.exec(output)?.[1];
}

function pseudowirePath(): { tunnel?: string; nextHop?: string } {
    const output = exec("pe-01", "/interface vpls monitor pw-vpws once");
    return { tunnel: /te-tunnel:\s*(\S+)/.exec(output)?.[1], nextHop: /nh=(\d+\.\d+\.\d+\.\d+)/.exec(output)?.[1] };
}

function sentTowardSecondPe(): number {
    const output = exec("p-01", ":put [/interface get [find default-name=ether3] tx-packet]");
    return Number(/^(\d+)\s*$/m.exec(output)?.[1] ?? Number.NaN);
}

function settledSentTowardSecondPe(): number {
    let last = sentTowardSecondPe();
    for (let read = 0; read < COUNTER_READS; read++) {
        Bun.sleepSync(COUNTER_SETTLE_MS);
        const now = sentTowardSecondPe();
        if (now === last) return now;
        last = now;
    }
    return last;
}

function pingAcross(): { received: number; crossedP: number } {
    const before = settledSentTowardSecondPe();
    const output = exec("pe-01", `:put [/ping ${SECOND_PE.vpws} count=${PINGS} interval=${PING_INTERVAL}]`);
    const received = Number(/^(\d+)\s*$/m.exec(output)?.[1] ?? 0);
    return { received, crossedP: settledSentTowardSecondPe() - before };
}

function logTe(): void {
    for (const { name } of ROUTERS)
        exec(
            name,
            "/mpls traffic-eng export",
            "/mpls traffic-eng tunnel print detail without-paging",
            "/mpls traffic-eng flow print detail without-paging",
            "/mpls traffic-eng interface print detail without-paging",
            "/interface vpls monitor [find] once"
        );
}

function apply(routers: readonly Router[] = ROUTERS): void {
    for (const { name } of routers) {
        circuit("diff", name);
        expect(circuit("apply", name, "--confirm").status).toBe(0);
        expect(circuit("diff", name).status).toBe(0);
    }
}

describe.skipIf(!pChr || !firstPeChr || !secondPeChr)("RSVP-TE between three CHRs", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked in a triangle." } } });\n`);
        writeLab("te", { path: "explicit", bandwidth: TUNNEL_BANDWIDTH });
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "The tunnel of pe-01 to pe-02 uses the path in its config through p-01. The frames of the pseudowire go through it with a label",
        () => {
            apply();
            const up = eventually(() => tunnelNextHop() === P.links["virtual-2"]);
            logTe();
            expect(up).toBe(true);

            let path = pseudowirePath();
            expect(
                eventually(() => {
                    path = pseudowirePath();
                    return path.tunnel === "pe-02" && path.nextHop === P.links["virtual-2"];
                })
            ).toBe(true);
            expect(exec("p-01", "/mpls forwarding-table print detail without-paging")).toContain("type=traffic-eng");

            let crossing = { received: 0, crossedP: 0 };
            expect(
                eventually(() => {
                    crossing = pingAcross();
                    return crossing.received >= ENOUGH_BACK;
                })
            ).toBe(true);
            expect(crossing.crossedP).toBeGreaterThanOrEqual(crossing.received);

            for (const { name } of ROUTERS) expect(circuit("diff", name).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "With cspf, the tunnel uses the link between the PEs, and the frames of the pseudowire do not go through p-01",
        () => {
            writeLab("te", { path: "cspf", bandwidth: TUNNEL_BANDWIDTH });
            apply([FIRST_PE]);
            const direct = eventually(() => tunnelNextHop() === SECOND_PE.links["virtual-2"]);
            logTe();
            expect(direct).toBe(true);
            expect(eventually(() => pseudowirePath().nextHop === SECOND_PE.links["virtual-2"])).toBe(true);

            let crossing = { received: 0, crossedP: 0 };
            expect(
                eventually(() => {
                    crossing = pingAcross();
                    return crossing.received >= ENOUGH_BACK;
                })
            ).toBe(true);
            expect(crossing.crossedP).toBeLessThan(crossing.received / 2);
        },
        TEST_MS
    );

    test(
        "If a tunnel reserves more bandwidth than each link has, it stays down with a path from CSPF and with a path in the config. When a link has enough bandwidth, the tunnel goes up",
        () => {
            for (const path of ["cspf", "explicit"] as const) {
                writeLab("te", { path, bandwidth: TOO_MUCH });
                apply([FIRST_PE]);
                expect(eventually(() => tunnelNextHop() === undefined)).toBe(true);
                Bun.sleepSync(STAYS_DOWN_MS);
                logTe();
                expect(tunnelNextHop()).toBeUndefined();
            }

            writeLab("te", { path: "explicit", bandwidth: TUNNEL_BANDWIDTH });
            apply([FIRST_PE]);
            expect(eventually(() => tunnelNextHop() === P.links["virtual-2"])).toBe(true);
        },
        TEST_MS
    );

    test(
        "Without RSVP-TE in the config, each apply removes its tunnel and interfaces without a crash, and OSPF keeps its traffic engineering",
        () => {
            writeLab("ospf-te");
            applyWithoutCrash([FIRST_PE, P, SECOND_PE]);
            for (const { name } of ROUTERS) {
                expect(exec(name, "/mpls traffic-eng export")).not.toMatch(/^add /m);
                expect(exec(name, "/routing ospf instance export")).toContain("mpls-te-area=0.0.0.0");
            }
        },
        TEST_MS
    );

    test(
        "Without the traffic engineering of OSPF in the config, the plan stops with the cause, and sends no commands",
        () => {
            writeLab("ldp");
            for (const { name } of ROUTERS) {
                const planned = circuit("diff", name);
                expect(planned.status).not.toBe(0);
                expect(planned.output).toContain("Circuit does not disable the traffic engineering of OSPF");
                expect(circuit("apply", name, "--confirm").status).not.toBe(0);
                expect(exec(name, "/routing ospf instance export")).toContain("mpls-te-area=0.0.0.0");
            }
        },
        TEST_MS
    );
});
