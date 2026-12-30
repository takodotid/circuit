import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const middleChr = process.env.CIRCUIT_TEST_CHR;
const secondChr = process.env.CIRCUIT_TEST_CHR_B;
const thirdChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-isis-")));

const TEST_MS = 300_000;

const WAIT_MS = 90_000;

const POLL_MS = 3000;

const LOOPBACK = {
    "r-01": { v4: "192.0.2.101", v6: "2001:db8:ffff::1" },
    "r-02": { v4: "192.0.2.102", v6: "2001:db8:ffff::2" },
    "r-03": { v4: "192.0.2.103", v6: "2001:db8:ffff::3" },
};

const LINK = {
    "r-02": { middle: ["192.0.2.17/30", "2001:db8:0:12::1/64"], far: ["192.0.2.18/30", "2001:db8:0:12::2/64"] },
    "r-03": { middle: ["192.0.2.21/30", "2001:db8:0:13::1/64"], far: ["192.0.2.22/30", "2001:db8:0:13::2/64"] },
};

const ROUTERS = ["r-01", "r-02", "r-03"] as const;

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

function writeRouter(
    name: (typeof ROUTERS)[number],
    chr: string,
    management: string,
    links: Record<string, readonly string[]>,
    isis: boolean
): void {
    const [host, port] = chr.split(":");
    const ports = Object.entries(links)
        .map(([link, addresses]) => `"${link}": { description: "lab link", addresses: ${JSON.stringify(addresses)} },`)
        .join("\n            ");
    const isisLinks = Object.keys(links)
        .map((link) => `"${link}": { network: "point-to-point" },`)
        .join(" ");
    const routing = isis
        ? `isis: {
            net: "49.0001.1920.0000.21${name.slice(-2)}.00",
            level_capability: "level-2",
            address_families: ["ipv4", "ipv6"],
            interfaces: { loopback: { passive: true }, ${isisLinks} },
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
    management: { allow: ["${management}.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["${management}.1/24"] },
            ${ports}
        },
        loopback: { loopback: { addresses: ["${LOOPBACK[name].v4}/32", "${LOOPBACK[name].v6}/128"] } },
    },
    routing: {
        router_id: "${LOOPBACK[name].v4}",
        ${routing}
    },
});
`
    );
}

function writeLab(isis: boolean): void {
    writeRouter("r-01", middleChr!, "10.0.0", { "virtual-2": LINK["r-02"].middle, "virtual-3": LINK["r-03"].middle }, isis);
    writeRouter("r-02", secondChr!, "10.0.1", { "virtual-2": LINK["r-02"].far }, isis);
    writeRouter("r-03", thirdChr!, "10.0.2", { "virtual-2": LINK["r-03"].far }, isis);
}

function exec(device: string, ...commands: string[]): string {
    const { status, output } = circuit("exec", device, ...commands);
    expect(status).toBe(0);
    return output;
}

function adjacenciesUp(device: string): number {
    return (exec(device, "/routing isis neighbor print detail without-paging").match(/\bstate=up\b/g) ?? []).length;
}

function activeRoutes(device: string, menu: "/ip route" | "/ipv6 route", prefix: string): number {
    const count = exec(device, `:put [:len [${menu} find where dst-address="${prefix}" and active]]`)
        .split("\n")
        .map((line) => line.trim())
        .findLast((line) => /^\d+$/.test(line));
    if (count === undefined) throw new Error(`circuit exec ${device} printed no count`);
    return Number(count);
}

function logIsis(): void {
    for (const device of ROUTERS)
        exec(
            device,
            "/routing isis export verbose",
            "/routing isis neighbor print detail without-paging",
            "/routing route print detail without-paging where is-is"
        );
}

describe.skipIf(!middleChr || !secondChr || !thirdChr)("IS-IS for IPv4 and IPv6 between three CHRs", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);
        writeLab(true);
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "Each apply converges, and r-01 has an adjacency with each of the other routers. Through r-01, r-02 pings the IPv4 and IPv6 loopbacks of r-03",
        () => {
            for (const device of ROUTERS) {
                circuit("diff", device);
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }

            const up = eventually(() => adjacenciesUp("r-01") === 2);
            const routed = eventually(
                () =>
                    activeRoutes("r-02", "/ipv6 route", `${LOOPBACK["r-03"].v6}/128`) === 1 &&
                    activeRoutes("r-02", "/ip route", `${LOOPBACK["r-03"].v4}/32`) === 1 &&
                    activeRoutes("r-03", "/ipv6 route", `${LOOPBACK["r-02"].v6}/128`) === 1
            );
            logIsis();
            expect(up).toBe(true);
            expect(routed).toBe(true);

            const ping = exec("r-02", `/ping ${LOOPBACK["r-03"].v6} src-address=${LOOPBACK["r-02"].v6} count=3`);
            expect(ping).toMatch(/received=[1-9]/);

            for (const device of ROUTERS) expect(circuit("diff", device).status).toBe(0);
        },
        TEST_MS
    );

    test(
        "Without IS-IS in the config, each apply removes it and its routes, and then the diff has no changes",
        () => {
            writeLab(false);
            for (const device of ROUTERS) {
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            expect(exec("r-01", "/routing isis export")).not.toMatch(/^add /m);
            expect(eventually(() => activeRoutes("r-02", "/ipv6 route", `${LOOPBACK["r-03"].v6}/128`) === 0)).toBe(true);
        },
        TEST_MS
    );
});
