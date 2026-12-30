import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { RouterOsExport } from "../../src/platforms/routeros/export";
import { RouterOsGuard } from "../../src/platforms/routeros/guard";
import { Fixtures } from "../fixtures";
import { FakeConsole } from "./fake-console";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

const example = Fixtures.device("platforms--example-router");
const PEM = readFileSync(join(Fixtures.FOLDER, "platforms--example-router.web.pem"));
const SECRETS = [...JSON.stringify(example).matchAll(/"secret":"(\w+)"/g)].map(([, name]) => name!);
const KEY = "-----BEGIN PRIVATE KEY-----\nbGFiIGtleQ==\n-----END PRIVATE KEY-----";
const FINGERPRINT = /fingerprint=(\S+)/.exec(platform.render(example))![1]!;

const line = (name: string, fingerprint = FINGERPRINT) => `add fingerprint=${fingerprint} name=${name} private-key=yes`;
const withCertificates = (...lines: string[]) => platform.render(example).replace(line("web"), lines.join("\n"));

let listed: string;

const answer = (command: string): string => {
    if (command === ":put [/system resource get version]") return "7.24.8\n";
    if (command === "/export") return withCertificates();
    if (command === RouterOsExport.READ) return `${withCertificates()}${RouterOsExport.END}\n`;
    if (command.startsWith(":foreach c in=[/certificate find]")) return listed;
    if (command.startsWith(":put [:parse ")) return "(evaluate)\n";
    if (command.startsWith(":put (([:len [/system scheduler find")) return "true\n";
    return "";
};

const ssh = new FakeSshDevice("admin", answer);
const serial = new FakeConsole(answer, () => "[admin@example-router] > ");

let device: Device;
const pollMs = RouterOsGuard.restoredPollMs;

const plan = (current: string) => platform.plan(platform.render(device), current, options);
const steps = (current: string) => plan(current).steps.flatMap(({ show, send }) => [show, send]);

beforeAll(async () => {
    const user = Object.keys(example.system!.users!)[0]!;
    for (const name of SECRETS) process.env[name] = FakeSshDevice.PASSWORD;
    device = { ...example, connection: { host: "127.0.0.1", port: await ssh.listen(), user, console: FakeConsole.PORT } };
    RouterOsGuard.restoredPollMs = 10;
});

beforeEach(() => {
    Fixtures.device("platforms--example-router");
    process.env.EXAMPLE_WEB_KEY = KEY;
    listed = "";
    ssh.commands.length = 0;
    ssh.files.clear();
});

afterAll(() => {
    for (const name of SECRETS) delete process.env[name];
    RouterOsGuard.restoredPollMs = pollMs;
    ssh.close();
});

test("An apply writes a new certificate and its key to files, imports the two files, and then removes them", async () => {
    await platform.apply(device, [device], plan(withCertificates()), options);

    expect(ssh.files.get("web.crt")).toEqual(PEM);
    expect(ssh.files.get("web.key")?.toString()).toBe(`${KEY}\n`);

    const imports = ssh.commands.filter((command) => /^\/certificate import|^\/file remove \[find name="web/.test(command));
    expect(imports).toEqual([
        '/certificate import file-name=web.crt name=web passphrase=""',
        '/certificate import file-name=web.key name=web passphrase=""',
        '/file remove [find name="web.crt" or name="web.key"]',
    ]);
    expect(ssh.commands.some((command) => command.includes('[/certificate get [find name="web"] private-key]'))).toBe(true);
});

test("A private key in Base64 goes to the device as its PEM text", async () => {
    process.env.EXAMPLE_WEB_KEY = Buffer.from(`${KEY}\n`).toString("base64");

    await platform.apply(device, [device], plan(withCertificates()), options);
    expect(ssh.files.get("web.key")?.toString()).toBe(`${KEY}\n`);
});

test("A certificate without a private key is one file and one import", async () => {
    const { certificate_file } = example.system!.certificates!.web!;
    const authority: Device = { ...device, system: { ...device.system, certificates: { web: { certificate_file } } } };

    await platform.apply(authority, [authority], plan(withCertificates()), options);
    expect([...ssh.files.keys()]).toEqual(["web.crt"]);
    expect(ssh.commands.filter((command) => command.startsWith("/certificate import"))).toHaveLength(1);
});

test("The plan renames a certificate that has a different name on the device, and does not install it again", () => {
    expect(steps(withCertificates(line("old-web")))).toEqual([
        ["~ rename old-web to web"],
        ['/certificate set [ find name="old-web" ] name="web"'],
    ]);
});

test("The plan replaces a certificate that has a different fingerprint, and removes a certificate that is not in the config", () => {
    expect(steps(withCertificates(line("web", "0000"), line("lab", "1111")))).toEqual([
        ["~ install web"],
        ['/certificate remove [ find name="web" ]', "#install-certificate web"],
        ["- lab"],
        ['/certificate remove [ find name="lab" ]'],
    ]);
});

test("A read adds the certificates of the device to its config, and the plan then has no changes", async () => {
    listed = `${line("web")}\n`;

    const current = await platform.read(device, [device]);
    expect(current).toContain(`/certificate\n${line("web")}\n`);
    expect(steps(current)).toEqual([]);
});

test("A read stops if the answer of the device is not a list of certificates", async () => {
    listed = "failure: certificate store is busy\n";
    await expect(platform.read(device, [device])).rejects.toThrow(
        "example-router: Circuit could not read the certificate list: failure: certificate store is busy"
    );
});

test("A console cannot write a file, thus an apply through it stops at a certificate and tells the user to use SSH", async () => {
    serial.connect();
    try {
        const apply = platform.apply(device, [device], plan(withCertificates()), { ...options, console: true });
        await expect(apply).rejects.toMatchObject({
            message: expect.stringMatching(/^The apply stopped, and the device loaded pre-apply-\d+/),
            cause: {
                message:
                    "Circuit installs certificate web from a file, and only SSH can write a file. To install it, apply without --console.",
            },
        });
        expect(serial.commands.some((command) => command.startsWith("/system backup load name=pre-apply-"))).toBe(true);
        expect(serial.commands.some((command) => command.startsWith("/certificate import"))).toBe(false);
    } finally {
        serial.disconnect();
    }
});
