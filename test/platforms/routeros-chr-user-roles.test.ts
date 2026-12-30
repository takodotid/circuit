import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Ssh } from "../../src/transport/ssh";

const chr = process.env.CIRCUIT_TEST_CHR;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-user-roles-")));

const TEST_MS = 600_000;

const BOOT_MS = 300_000;

const POLL_MS = 5000;

const MARK = "circuitUserRoles";

const LOOKING_GLASS_PASSWORD = "lab-looking-glass";
const NOC_PASSWORD = "lab-noc";
const RADIUS_KEY = "circuit-lab-radius-key";

const REFUSED = "not enough permissions";

const OWN = "10.0.0.1";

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

async function rebooted(): Promise<boolean> {
    try {
        return (await as("operator", password, `:put [:len [/system script environment find name=${MARK}]]`)) === "0";
    } catch (error) {
        console.log(`no answer yet: ${(error as Error).message}`);
        return false;
    }
}

function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

describe.skipIf(!chr)("The users of a CHR, by role", () => {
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
        "Circuit 1.4 wrote the users in the default groups of RouterOS. The apply moves them to the groups of Circuit, and then the diff has no changes",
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
        "The read-only role can read the configuration and run ping and traceroute. It cannot restart the router, read the RADIUS key, change its password, or write",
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
        "The operator role can write and restart the router. It cannot read the RADIUS key, change users, or change its password",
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
        "The apply resets a changed default group of RouterOS, because it cannot remove that group",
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
