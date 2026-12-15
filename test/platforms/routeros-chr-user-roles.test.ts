// A RouterOS CHR, which the devices workflow boots, with a user of each role (#467). Its users first stand in RouterOS's own groups, as Circuit 1.4 wrote them, and a plan moves them to Circuit's. Each user then logs in and tries what its role allows and what it doesn't. Skipped without a CHR.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Ssh } from "../../src/transport/ssh";

/** The CHR's SSH, as `host:port`. Its user `operator` has the password in CIRCUIT_TEST_CHR_PASSWORD. */
const chr = process.env.CIRCUIT_TEST_CHR;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-user-roles-")));

/** A test applies, and waits for the router to boot again. */
const TEST_MS = 600_000;

/** How long the router has to boot again. */
const BOOT_MS = 300_000;

const POLL_MS = 5000;

/** A global variable set before the reboot. */
const MARK = "circuitUserRoles";

/** The lab's passwords and RADIUS key, only ever in this lab. */
const LOOKING_GLASS_PASSWORD = "lab-looking-glass";
const NOC_PASSWORD = "lab-noc";
const RADIUS_KEY = "circuit-lab-radius-key";

/** RouterOS's answer to a command the user's group doesn't allow. */
const REFUSED = "not enough permissions";

/** The router's management address, which it pings and traces to itself. */
const OWN = "10.0.0.1";

/** Runs Circuit from the sources in the lab project, and prints what it printed, so the job's log shows each plan. */
function circuit(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync("bun", [join(repo, "src", "cli", "index.ts"), ...args], {
        cwd: folder,
        encoding: "utf8",
        env: { ...process.env, OPERATOR_PASSWORD: password, LOOKING_GLASS_PASSWORD, NOC_PASSWORD, RADIUS_KEY },
    });
    const output = `${run.stdout}${run.stderr}`;
    console.log(`$ circuit ${args.join(" ")}\n${output}`);
    return { status: run.status, output };
}

/** Runs one command on the CHR over SSH as `user`, and prints what it answered. */
async function as(user: string, userPassword: string, command: string): Promise<string> {
    const [host, port] = chr!.split(":");
    const client = await Ssh.connect({ host: host!, port: Number(port), user, password: () => userPassword });
    try {
        const answer = await Ssh.exec(client, command);
        console.log(`${user}> ${command}\n${answer}`);
        return answer;
    } finally {
        client.end();
    }
}

/** Whether the router answers and has booted since `MARK` was set: a global variable lasts until the router reboots. */
async function rebooted(): Promise<boolean> {
    try {
        return (await as("operator", password, `:put [:len [/system script environment find name=${MARK}]]`)) === "0";
    } catch (error) {
        console.log(`no answer yet: ${(error as Error).message}`);
        return false;
    }
}

/** A file of the lab project. */
function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

describe.skipIf(!chr)("a CHR's users, by role", () => {
    beforeAll(() => {
        const [host, port] = chr!.split(":");
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "One CHR." } } });\n`);
        write(
            "sites/lab/edge-01.ts",
            `import { lab } from "../../circuit";

export default lab.device({
    name: "edge-01",
    site: "lab",
    platform: "routeros",
    model: "CHR",
    connection: { host: "${host}", port: ${port}, user: "operator" },
    system: {
        users: {
            operator: { role: "admin", password: secret("OPERATOR_PASSWORD") },
            "looking-glass": { role: "read-only", password: secret("LOOKING_GLASS_PASSWORD") },
            noc: { role: "operator", password: secret("NOC_PASSWORD") },
        },
        aaa: { radius: [{ address: "192.0.2.9", secret_key: secret("RADIUS_KEY") }], remote_role: "read-only" },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },
    interfaces: { ethernet: { "virtual-1": { description: "Management", addresses: ["${OWN}/24"] } } },
});
`
        );
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "users in RouterOS's own groups, as Circuit 1.4 wrote them, move to Circuit's groups, and diff then finds nothing to change",
        async () => {
            await as(
                "operator",
                password,
                [
                    `/user add name=looking-glass group=read password=${LOOKING_GLASS_PASSWORD}`,
                    `/user add name=noc group=write password=${NOC_PASSWORD}`,
                ].join("; ")
            );

            const planned = circuit("diff", "edge-01");
            expect(planned.output).toContain("+ add name=circuit-read-only policy=");
            expect(planned.output).toContain("+ add name=circuit-operator policy=");
            expect(planned.output).toContain("group=circuit-read-only");
            expect(planned.output).toContain("group=circuit-operator");
            expect(circuit("apply", "edge-01", "--confirm", "--secrets").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            expect(await as("operator", password, ":put [/user aaa get default-group]")).toBe("circuit-read-only");
        },
        TEST_MS
    );

    test(
        "read-only reads the configuration and runs ping and traceroute, and can't reboot, see the RADIUS key, change its password, or write",
        async () => {
            const user = (command: string) => as("looking-glass", LOOKING_GLASS_PASSWORD, command);

            expect(await user("/system reboot")).toContain(REFUSED);
            expect(
                await user(`/password old-password=${LOOKING_GLASS_PASSWORD} new-password=lab-changed confirm-new-password=lab-changed`)
            ).toContain(REFUSED);
            expect(await user("/ip address add address=192.0.2.99/32 interface=ether1")).toContain(REFUSED);
            expect(await user("/tool sniffer quick duration=1")).toContain(REFUSED);

            const sensitive = await user("/export show-sensitive");
            expect(sensitive).toContain("/radius");
            expect(sensitive).not.toContain(RADIUS_KEY);
            expect(await user("/radius print detail")).not.toContain(RADIUS_KEY);

            expect(await user(`/ping ${OWN} count=1`)).toContain("received=1");
            expect(await user(`/tool traceroute ${OWN} count=1`)).toMatch(new RegExp(`${OWN.replace(/\./g, "\\.")}\\s+0%`));
        },
        TEST_MS
    );

    test(
        "an operator writes and reboots, and can't see the RADIUS key, change users, or change its password",
        async () => {
            const user = (command: string) => as("noc", NOC_PASSWORD, command);

            expect(await user("/ip address add address=192.0.2.99/32 interface=ether1 comment=operator")).toBe("");
            expect(await user("/ip address print count-only where comment=operator")).toBe("1");
            expect(await user("/ip address remove [find comment=operator]")).toBe("");

            expect(await user("/user add name=intruder group=full password=lab-intruder")).toContain(REFUSED);
            expect(await user("/user group set circuit-operator policy=policy")).toContain(REFUSED);
            expect(
                await user(`/password old-password=${NOC_PASSWORD} new-password=lab-changed confirm-new-password=lab-changed`)
            ).toContain(REFUSED);

            const sensitive = await user("/export show-sensitive");
            expect(sensitive).toContain("/radius");
            expect(sensitive).not.toContain(RADIUS_KEY);

            // Over SSH with no terminal, RouterOS reboots without asking (CHR, 7.24.6).
            const marks = `:put [:len [/system script environment find name=${MARK}]]`;
            await as("operator", password, `:global ${MARK} true`);
            expect(await as("operator", password, marks)).toBe("1");
            await user("/system reboot");
            const deadline = Date.now() + BOOT_MS;
            let up = false;
            while (!up && Date.now() < deadline) {
                Bun.sleepSync(POLL_MS);
                up = await rebooted();
            }
            expect(up).toBe(true);
            await as("operator", password, ":put [/system resource get uptime]");

            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        TEST_MS
    );

    test(
        "a change to RouterOS's own group read is reset, as it can't be removed",
        async () => {
            await as("operator", password, "/user group set read policy=!sniff");
            expect(circuit("diff", "edge-01").output).toContain(
                "~ set read policy=local,telnet,ssh,reboot,read,test,winbox,password,web,sniff,"
            );
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
            const policy = await as("operator", password, ":put [/user group get read policy]");
            expect(policy).toContain("sniff");
            expect(policy).not.toContain("!sniff");
        },
        TEST_MS
    );
});
