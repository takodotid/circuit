// A RouterOS CHR, which the devices workflow boots. Its forward chain drops what goes to an address set whose entries are written outside Circuit, as a DDoS detector would write them. Diff and apply leave them alone, until the config writes the set's addresses itself. Skipped without the CHR.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Ssh } from "../../src/transport/ssh";

/** The CHR's SSH, as `host:port`, with the user `operator` and the password in CIRCUIT_TEST_CHR_PASSWORD. */
const chr = process.env.CIRCUIT_TEST_CHR;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-external-sets-")));

const TEST_MS = 300_000;

/** What the detector puts in the set, in each family. */
const TARGETS = { ipv4: "192.0.2.7", ipv6: "2001:db8::7" };

/** Runs Circuit from the sources in the lab project, and prints what it printed, so the job's log shows each plan. */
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

/** Runs a command on the CHR over SSH, for what `circuit exec` refuses: adding an entry, as the detector does. */
async function onChr(command: string): Promise<string> {
    const [host, port] = chr!.split(":");
    const client = await Ssh.connect({ host: host!, port: Number(port), user: "operator+ct", password: () => password });
    try {
        const output = await Ssh.exec(client, command);
        console.log(`$ ${chr} ${command}\n${output}`);
        return output;
    } finally {
        client.end();
    }
}

/** A file of the lab project. */
function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

/** r-01, whose forward chain drops what goes to `ddos-targets`, written as `targets`. */
function writeRouter(targets: string): void {
    const [host, port] = chr!.split(":");
    write(
        "sites/lab/r-01.ts",
        `import { lab } from "../../circuit";

export default lab.device({
    name: "r-01",
    site: "lab",
    platform: "routeros",
    model: "CHR",
    connection: { host: "${host}", port: ${port}, user: "operator" },
    system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    management: { allow: ["10.0.0.0/24"], ssh: {} },
    interfaces: { ethernet: { "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] } } },
    firewall: {
        address_sets: { "ddos-targets": ${targets} },
        filter: { forward: { rules: [{ description: "Under attack", if: { dst_address_set: "ddos-targets" }, then: "drop" }] } },
    },
});
`
    );
}

/** The addresses the list holds in a family, as the CHR prints them. */
async function entries(family: "ipv4" | "ipv6"): Promise<string> {
    const menu = family === "ipv4" ? "/ip" : "/ipv6";
    return onChr(
        `:foreach e in=[${menu} firewall address-list find list=ddos-targets] do={ :put [${menu} firewall address-list get $e address] }`
    );
}

describe.skipIf(!chr)("a CHR's address list written outside Circuit", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "A CHR." } } });\n`);
        writeRouter(`"external"`);
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "apply writes the rule, says the set's entries are left alone, and adds none",
        async () => {
            const applied = circuit("apply", "r-01", "--confirm");
            expect(applied.status).toBe(0);
            expect(applied.output).toContain(
                "firewall.address_sets.ddos-targets: its members are written outside Circuit, so diff and apply leave them alone"
            );
            expect(circuit("diff", "r-01").status).toBe(0);
            expect((await entries("ipv4")).trim()).toBe("");
        },
        TEST_MS
    );

    test(
        "entries added by hand, in both families, leave diff with nothing to change",
        async () => {
            await onChr(`/ip firewall address-list add list=ddos-targets address=${TARGETS.ipv4}`);
            await onChr(`/ipv6 firewall address-list add list=ddos-targets address=${TARGETS.ipv6}`);

            expect(circuit("diff", "r-01").status).toBe(0);
            expect(await entries("ipv4")).toContain(TARGETS.ipv4);
            expect(await entries("ipv6")).toContain(TARGETS.ipv6);
        },
        TEST_MS
    );

    test(
        "once the config writes the set's addresses, apply replaces what was added by hand",
        async () => {
            writeRouter(`["192.0.2.9"]`);
            expect(circuit("apply", "r-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "r-01").status).toBe(0);

            const left = await entries("ipv4");
            expect(left).toContain("192.0.2.9");
            expect(left).not.toContain(TARGETS.ipv4);
            expect((await entries("ipv6")).trim()).toBe("");
        },
        TEST_MS
    );
});
