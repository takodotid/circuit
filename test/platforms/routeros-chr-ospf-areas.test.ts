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
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-ospf-areas-")));

const TEST_MS = 600_000;

const WAIT_MS = 300_000;

const POLL_MS = 5000;

const ROUTERS = ["r-01", "r-02", "r-03"] as const;
type Router = (typeof ROUTERS)[number];

const LOOPBACK: Record<Router, string[]> = {
    "r-01": ["192.0.2.101/32", "2001:db8:ffff::1/128"],
    "r-02": [
        "192.0.2.102/32",
        "2001:db8:ffff::2/128",
        "198.51.100.1/32",
        "198.51.100.129/32",
        "2001:db8:100::1/128",
        "2001:db8:100:1::1/128",
    ],
    "r-03": ["192.0.2.103/32", "2001:db8:ffff::3/128"],
};

const RANGES = { v4: "198.51.100.0/24", v6: "2001:db8:100::/48" };
const SPECIFICS = { v4: "198.51.100.1/32", v6: "2001:db8:100::1/128" };

const RANGE_COST = 100;
const LINK_COST = 1;

const LINK = {
    "r-02": { middle: ["192.0.2.17/30", "2001:db8:0:12::1/64"], far: ["192.0.2.18/30", "2001:db8:0:12::2/64"] },
    "r-03": { middle: ["192.0.2.21/30", "2001:db8:0:13::1/64"], far: ["192.0.2.22/30", "2001:db8:0:13::2/64"] },
};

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

function writeRouter(name: Router, chr: string, management: string, links: Record<string, readonly string[]>, ospf?: string): void {
    const [host, port] = chr.split(":");
    const ports = Object.entries(links)
        .map(([link, addresses]) => `"${link}": { description: "lab link", addresses: ${JSON.stringify(addresses)} },`)
        .join("\n            ");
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
        loopback: { loopback: { addresses: ${JSON.stringify(LOOPBACK[name])} } },
    },
    routing: {
        router_id: "${LOOPBACK[name][0]!.split("/")[0]}",
        ${ospf ? `ospf: ${ospf},` : ""}
    },
});
`
    );
}

function writeLab(ospf: Partial<Record<Router, string>>): void {
    writeRouter("r-01", middleChr!, "10.0.0", { "virtual-2": LINK["r-02"].middle, "virtual-3": LINK["r-03"].middle }, ospf["r-01"]);
    writeRouter("r-02", secondChr!, "10.0.1", { "virtual-2": LINK["r-02"].far }, ospf["r-02"]);
    writeRouter("r-03", thirdChr!, "10.0.2", { "virtual-2": LINK["r-03"].far }, ospf["r-03"]);
}

function rangesLab(advertise: boolean, middlePriority: number, farPriority: number, cost?: number): Partial<Record<Router, string>> {
    const families = `address_families: ["ipv4", "ipv6"]`;
    const settings = `advertise: ${advertise}${cost === undefined ? "" : `, cost: ${cost}`}`;
    return {
        "r-01": `{
            ${families},
            areas: {
                "0.0.0.0": { interfaces: { "virtual-3": { network: "point-to-point" }, loopback: { passive: true } } },
                "0.0.0.1": {
                    ranges: [{ prefix: "${RANGES.v4}", ${settings} }, { prefix: "${RANGES.v6}", ${settings} }],
                    interfaces: { "virtual-2": { priority: ${middlePriority} } },
                },
            },
        }`,
        "r-02": `{ ${families}, areas: { "0.0.0.1": { interfaces: { "virtual-2": { priority: ${farPriority} }, loopback: { passive: true } } } } }`,
        "r-03": `{ ${families}, areas: { "0.0.0.0": { interfaces: { "virtual-2": { network: "point-to-point" }, loopback: { passive: true } } } } }`,
    };
}

const UNICAST_LAB: Partial<Record<Router, string>> = {
    "r-01": `{
        areas: {
            "0.0.0.0": {
                interfaces: {
                    "virtual-2": { network: "non-broadcast", priority: 0, neighbors: ["192.0.2.18"] },
                    "virtual-3": { network: "point-to-multipoint", neighbors: ["192.0.2.22"] },
                    loopback: { passive: true },
                },
            },
        },
    }`,
    "r-02": `{ areas: { "0.0.0.0": { interfaces: { "virtual-2": { network: "non-broadcast", priority: 1, neighbors: ["192.0.2.17"] }, loopback: { passive: true } } } } }`,
    "r-03": `{ areas: { "0.0.0.0": { interfaces: { "virtual-2": { network: "point-to-multipoint", neighbors: ["192.0.2.21"] }, loopback: { passive: true } } } } }`,
};

function exec(device: string, ...commands: string[]): string {
    const { status, output } = circuit("exec", device, ...commands);
    expect(status).toBe(0);
    return output;
}

function count(device: string, menu: string, where: string): number {
    const found = exec(device, `:put [:len [${menu} find where ${where}]]`)
        .split("\n")
        .map((line) => line.trim())
        .findLast((line) => /^\d+$/.test(line));
    if (found === undefined) throw new Error(`circuit exec ${device} printed no count`);
    return Number(found);
}

function routes(device: string, prefix: string): number {
    return count(device, prefix.includes(":") ? "/ipv6 route" : "/ip route", `dst-address="${prefix}" and active`);
}

function metric(device: string, prefix: string): number | undefined {
    const printed = exec(device, `/routing route print detail without-paging where dst-address="${prefix}" and active`);
    const found = /ospf\.metric=(\d+)/.exec(printed);
    return found ? Number(found[1]) : undefined;
}

function onEther2(device: string, state: string): number {
    return count(device, "/routing ospf interface", `interface="ether2" and state="${state}"`);
}

function applyAll(): void {
    for (const device of ROUTERS) {
        circuit("diff", device);
        expect(circuit("apply", device, "--confirm").status).toBe(0);
        expect(circuit("diff", device).status).toBe(0);
    }
}

function logOspf(): void {
    for (const device of ROUTERS)
        exec(
            device,
            "/routing ospf export verbose",
            "/routing ospf interface print detail without-paging",
            "/routing ospf neighbor print detail without-paging",
            "/routing route print detail without-paging where ospf"
        );
}

describe.skipIf(!middleChr || !secondChr || !thirdChr)(
    "OSPF ranges, priority, and NBMA and point-to-multipoint links between three CHRs",
    () => {
        beforeAll(() => {
            write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);
        });

        afterAll(() => rmSync(folder, { recursive: true, force: true }));

        test(
            "The router r-03 gets each range as an alternative to the loopbacks of r-02, with the cost of the range. The router r-02 is the DR, because the priority of r-01 is 0",
            () => {
                writeLab(rangesLab(true, 0, 1, RANGE_COST));
                applyAll();

                const summed = eventually(
                    () =>
                        routes("r-03", RANGES.v4) === 1 &&
                        routes("r-03", RANGES.v6) === 1 &&
                        routes("r-03", SPECIFICS.v4) === 0 &&
                        routes("r-03", SPECIFICS.v6) === 0
                );
                const elected = eventually(() => onEther2("r-02", "dr") === 2 && onEther2("r-01", "dr-other") === 2);
                logOspf();
                expect(summed).toBe(true);
                expect(elected).toBe(true);
                expect(metric("r-03", RANGES.v4)).toBe(LINK_COST + RANGE_COST);
                expect(metric("r-03", RANGES.v6)).toBe(LINK_COST + RANGE_COST);

                for (const device of ROUTERS) expect(circuit("diff", device).status).toBe(0);
            },
            TEST_MS
        );

        test(
            "With advertise false, r-03 does not get the ranges or their prefixes. After a swap of the priorities, r-01 is the DR",
            () => {
                writeLab(rangesLab(false, 1, 0));
                applyAll();

                const hidden = eventually(
                    () =>
                        routes("r-03", RANGES.v4) === 0 &&
                        routes("r-03", RANGES.v6) === 0 &&
                        routes("r-03", SPECIFICS.v4) === 0 &&
                        routes("r-03", SPECIFICS.v6) === 0
                );
                const elected = eventually(() => onEther2("r-01", "dr") === 2 && onEther2("r-02", "dr-other") === 2);
                logOspf();
                expect(hidden).toBe(true);
                expect(elected).toBe(true);
                expect(routes("r-03", "192.0.2.102/32")).toBe(1);
            },
            TEST_MS
        );

        test(
            "On NBMA and point-to-multipoint links with neighbors in the config, r-01 has the two adjacencies, and r-02 can ping r-03 through r-01",
            () => {
                writeLab(UNICAST_LAB);
                applyAll();

                const full = eventually(() => count("r-01", "/routing ospf neighbor", `state="Full"`) === 2);
                const routed = eventually(
                    () =>
                        routes("r-02", "192.0.2.103/32") === 1 &&
                        routes("r-02", "192.0.2.21/32") === 1 &&
                        routes("r-02", "192.0.2.22/32") === 1
                );
                logOspf();
                expect(full).toBe(true);
                expect(routed).toBe(true);
                expect(onEther2("r-02", "dr")).toBe(1);
                expect(onEther2("r-01", "dr-other")).toBe(1);

                const ping = exec("r-02", "/ping 192.0.2.103 src-address=192.0.2.102 count=3");
                expect(ping).toMatch(/received=[1-9]/);

                for (const device of ROUTERS) expect(circuit("diff", device).status).toBe(0);
            },
            TEST_MS
        );

        test(
            "Without OSPF in the config, each apply removes it, and then the diff has no changes",
            () => {
                writeLab({});
                applyAll();
                for (const device of ROUTERS) expect(exec(device, "/routing ospf export")).not.toMatch(/^add /m);
            },
            TEST_MS
        );
    }
);
