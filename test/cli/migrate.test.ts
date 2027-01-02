import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Migrate } from "../../src/cli/migrate";
import { PortNumbering } from "../../src/cli/port-numbering";
import { OnePassword } from "../../src/core/one-password";
import { SecretsFile } from "../../src/core/secrets-file";
import { Project } from "../../src/project";
import { COMPILER_TIMEOUT_MS, COMPILERS, compilerErrors } from "../compiler";
import { Fixtures } from "../fixtures";
import type { Answer } from "./terminal";
import { circuit, newFolder, removeFolders } from "./terminal";

const parent = mkdtempSync(join(tmpdir(), "circuit-migrate-"));

const examples = new Map<string, string[]>();
for (const name of Fixtures.names()) {
    const example = name.split("--")[0]!;
    examples.set(example, [...(examples.get(example) ?? []), name]);
}

const v0 = (name: string) => JSON.parse(readFileSync(join(Fixtures.FOLDER, `${name}.v0.json`), "utf8"));

function withCertificateTexts(device: any, folder: string): any {
    const certificates = device.system?.certificates;
    if (!certificates) return device;

    const texts = Object.fromEntries(
        Object.entries<any>(certificates).map(([key, value]) => [
            key,
            { ...value, certificate_file: readFileSync(join(folder, value.certificate_file), "utf8") },
        ])
    );
    return { ...device, system: { ...device.system, certificates: texts } };
}

beforeAll(() => {
    for (const [example, names] of examples) {
        const migrated = Migrate.convert({ asn: 64500, devices: names.map(v0), site: () => example });
        Migrate.write(join(parent, example), migrated, { root: parent });
    }
});

afterEach(() => mock.restore());
afterAll(() => rmSync(parent, { recursive: true, force: true }));
afterAll(removeFolders);

test("each example has a project after `circuit migrate`, with the port numbers of the real devices", () => {
    expect(readdirSync(parent).sort()).toEqual([...examples.keys()].sort());
    for (const example of examples.keys()) expect(PortNumbering.recorded(join(parent, example))).toBe(true);
});

for (const compiler of Object.keys(COMPILERS) as (keyof typeof COMPILERS)[]) {
    test(
        `${compiler} accepts all projects with the editor types`,
        () => {
            const projects = [...examples.keys()].map((example) => join(parent, example));
            expect(compilerErrors(compiler, projects)).toBe("");
        },
        COMPILER_TIMEOUT_MS
    );
}

describe.each([...examples.keys()])("%s", (example) => {
    const folder = join(parent, example);

    test("Circuit reads the same devices as in the fixtures", async () => {
        const read = await Project.read(folder);
        const devices = read.networks[0]!.devices;

        for (const name of examples.get(example)!) {
            const fixture = Fixtures.device(name);
            expect(withCertificateTexts(devices[fixture.name], folder)).toEqual(withCertificateTexts(fixture, Fixtures.FOLDER));
        }
    });
});

test("a secret becomes `secret()`, and a long value uses more than one line", () => {
    expect(Migrate.print({ password: { secret: "EDGE_PASSWORD" }, key: { secret_file: "keys/edge.pem" } })).toBe(
        '{ password: secret("EDGE_PASSWORD"), key: secretFile("keys/edge.pem") }'
    );
    expect(Migrate.print({ "10g-1": { trunk_vlans: ["a", "b"] }, description: "x".repeat(90) })).toBe(
        `{
    "10g-1": { trunk_vlans: ["a", "b"] },
    description: "${"x".repeat(90)}",
}`
    );
});

test("the report shows the manual tasks for the site, the checks, and the communities", () => {
    const own = () => [];
    const migrated = Migrate.convert({
        asn: 64500,
        devices: [v0("single-site--router")],
        checks: [own],
        communities: [{ community: "64500:100", description: "learned from a transit" }],
    });
    const report = Migrate.report(migrated, []);

    expect(migrated.devices[0]!.site).toBe(Migrate.DEFAULT_SITE);
    expect(report).toContain("all devices are at `site-1`");
    expect(report).toContain("1 check(s) in `checks` are not in v1");
    expect(report).toContain("`64500:100`: learned from a transit");
});

test("a built-in check of 0.x becomes the built-in check of v1", () => {
    const exportsEndInReject = () => [];
    const migrated = Migrate.convert(
        { asn: 64500, devices: [v0("single-site--router")], checks: [exportsEndInReject] },
        { exportsEndInReject }
    );

    expect(migrated.settings.checks).toEqual({ exports_end_in_reject: true });
    expect(migrated.notes[Migrate.NETWORK_NOTES]!.some((note) => note.includes("are not in v1"))).toBe(false);
});

test("the report tells you to copy the files of `secretFile()`", () => {
    const device = { ...v0("single-site--router"), system: { certificates: { web: { key: { secret_file: "keys/web.pem" } } } } };
    const migrated = Migrate.convert({ asn: 64500, devices: [device] });

    expect(Migrate.report({ ...migrated, devices: [{ ...migrated.devices[0]!, device }] }, [])).toContain(
        "Put the files that `secretFile()` uses in this folder, and do not commit them: `keys/web.pem`."
    );
});

describe("`circuit migrate`", () => {
    const V0 = `export default {
    asn: 64500,
    devices: [
        {
            name: "tor-01",
            platform: "junos",
            model: "QFX5100-48S-6Q",
            connection: { host: "192.0.2.1", user: "netops" },
            users: { netops: { role: "admin", password: { secret: "NETOPS_PASSWORD" } } },
        },
    ],
};
`;
    const migrate = (files: Record<string, string>, args: string[] = [], answers?: Answer[], environment = {}) => {
        const folder = newFolder(files);
        return circuit(folder, ["migrate", ".", "--out", "new", ...args], {
            ...(answers ? { answers } : {}),
            environment: { [SecretsFile.PASSWORD]: undefined, ...environment },
        }).then((result) => ({ ...result, folder, out: join(folder, "new") }));
    };
    const report = (out: string) => readFileSync(join(out, "MIGRATION.md"), "utf8");

    test("writes a project that Circuit can read, and tells you the next steps", async () => {
        const { output, exitCode, out } = await migrate({ "circuit.config.ts": V0 });
        expect(output).toContain("✔ new has 1 device(s).");
        expect(output).toContain(`Next\ncd ${out}\nDo the tasks in \`MIGRATION.md\`.\nSet each secret with \`circuit secrets set NAME\`.`);
        expect(exitCode).toBe(0);
        expect(report(out)).toContain("## Errors and warnings");
        expect(readFileSync(join(out, "sites", "site-1", "tor-01.ts"), "utf8")).toContain('password: secret("NETOPS_PASSWORD")');
    });

    test("writes the errors of the new project in the report", async () => {
        const { out } = await migrate({ "circuit.config.ts": V0.replace('"QFX5100-48S-6Q"', '"QFX1"') });
        expect(report(out)).toContain("Correct each error, and then run `circuit validate`.\n\n- ");
        expect(report(out)).toContain("QFX1");
    });

    test("does not write in a folder with files, and does not read a folder without a 0.x project", async () => {
        const full = await migrate({ "circuit.config.ts": V0, "new/notes.txt": "" });
        expect(full.output).toContain(`${full.out} is not empty. Give an empty folder with \`--out\`.`);
        expect(full.exitCode).toBe(1);

        const stops: [Record<string, string>, string][] = [
            [{}, "has no circuit.config.ts. Give the folder of the 0.x project, or give its config file with `--config`."],
            [
                { "circuit.config.ts": 'import { defineNetwork } from "@takodotid/circuit";\n' },
                "First install the packages of the 0.x project: run `npm install` or `bun install` in that folder.",
            ],
            [{ "circuit.config.ts": 'throw new Error("no such file");\n' }, "Circuit cannot read the 0.x config: no such file"],
            [
                { "circuit.config.ts": "export default { devices: {} };\n" },
                "circuit.config.ts does not export a network. It must have `export default defineNetwork({ devices: [...] })`.",
            ],
        ];
        for (const [files, message] of stops) {
            const { output, exitCode } = await migrate(files);
            expect(output).toContain(message);
            expect(exitCode).toBe(1);
        }
    });

    test("finds the built-in checks of the installed 0.x package", async () => {
        const helpers = "node_modules/@takodotid/circuit/src/helpers/index.ts";
        const { out } = await migrate({
            "circuit.config.ts": `import { Checks } from "./${helpers}";\n${V0.replace("asn: 64500,", "asn: 64500, checks: [Checks.exportsEndInReject],")}`,
            [helpers]: "export const Checks = { exportsEndInReject: () => [] };\n",
            "node_modules/@takodotid/circuit/package.json": "{}",
        });
        expect(readFileSync(join(out, "circuit.ts"), "utf8")).toContain("checks: { exports_end_in_reject: true }");

        const broken = await migrate({
            "circuit.config.ts": V0,
            [helpers]: 'throw new Error("old");\n',
            "node_modules/@takodotid/circuit/package.json": "{}",
        });
        expect(broken.exitCode).toBe(0);
    });

    const ENV = 'NETOPS_PASSWORD="hunter2"\nOLD="encrypted:BDq1"\nEMPTY=""\nDOTENV_PUBLIC_KEY="03ab"\n';

    test("encrypts the values of `.env`, but not a value that 0.x encrypted, an empty value, or a key of dotenvx", async () => {
        const { output, out } = await migrate({ "circuit.config.ts": V0, ".env": ENV }, [], [true], {
            [SecretsFile.PASSWORD]: "a long password",
        });
        expect(output).toContain("? Encrypt the values of the 0.x `.env` file, and add them to the secrets of the new project?");
        expect(output).toContain(
            "because they are encrypted in the `.env` file of 0.x: OLD. Set each one with `circuit secrets set NAME`."
        );
        expect(output).toContain("Keep the password of the secrets in your password manager.");

        const file = readFileSync(join(out, SecretsFile.DEFAULT), "utf8");
        expect(file).toContain("NETOPS_PASSWORD=");
        for (const text of ["hunter2", "OLD", "EMPTY", "DOTENV_PUBLIC_KEY"]) expect(file).not.toContain(text);

        SecretsFile.forget();
        const secrets = SecretsFile.at(out);
        secrets.unlock("a long password");
        expect(secrets.reveal("NETOPS_PASSWORD")).toBe("hunter2");
    });

    test("does not copy `.env` if you do not agree, or in a script", async () => {
        const files = { "circuit.config.ts": V0, ".env": ENV };
        for (const answers of [[false], undefined]) {
            const { out, exitCode } = await migrate(files, [], answers);
            expect(exitCode).toBe(0);
            expect(existsSync(join(out, SecretsFile.DEFAULT))).toBe(false);
        }
    });

    test("with `--yes`, reads the password from 1Password if the variable has an address", async () => {
        const read = spyOn(OnePassword, "read").mockReturnValue("a long password");
        const { out } = await migrate({ "circuit.config.ts": V0, ".env": ENV }, ["--yes"], undefined, {
            [SecretsFile.PASSWORD]: "op://network/circuit/password",
        });
        expect(read.mock.calls[0]![0]).toBe("op://network/circuit/password");
        expect(existsSync(join(out, SecretsFile.DEFAULT))).toBe(true);
    });
});

test("in Junos, the rate of an ACL gets a burst of 10 ms, and a minimum of one full frame", () => {
    const rate = (platform: string, value: string) => {
        const acls = { in: [{ match: { dst: "192.0.2.0/24" }, rate: value, action: "accept" }] };
        const device = Migrate.device({ name: "a", platform, connection: {}, acls }, "lab", () => "");
        return device.switching.acls.in[0].rate;
    };
    expect(rate("junos", "1G")).toEqual({ cir: "1G", bc: 1_250_000 });
    expect(rate("junos", "1M")).toEqual({ cir: "1M", bc: 1500 });
    expect(rate("vrp", "1G")).toBe("1G");
});

test("the static routes of a FortiOS VDOM get the names of v1", () => {
    const vdoms = { customer: { static: [{ prefix: "0.0.0.0/0", via: "192.0.2.1" }] } };
    const device = Migrate.device({ name: "fw-01", platform: "fortios", connection: {}, vdoms }, "lab", () => "");
    expect(device.system.vdoms).toEqual({ customer: { static_routes: [{ prefix: "0.0.0.0/0", next_hop: "192.0.2.1" }] } });
});

test("the report shows a `call` rule that lost its description, and the role from NetBox", () => {
    const device = {
        ...v0("single-site--router"),
        policies: { "from-peer": [{ call: "bogons", description: "Remove the bogons" }, { action: "accept" }] },
    };
    const netbox = { url: "https://netbox.example.com", api_token: { secret: "T" }, device: () => ({ role: "Router" }) };
    const migrated = Migrate.convert({ asn: 64500, devices: [device], netbox, site: () => "home" });
    const report = Migrate.report(migrated, []);

    expect(report).toContain("## router\n\n- Route policy `from-peer`: 1 `call` rule(s) had a description.");
    expect(report).toContain("NetBox: the `role` of each device comes from `netbox.device`.");
    expect(migrated.devices[0]!.device.role).toBe("Router");
    expect(migrated.settings.integrations.netbox).toEqual({ url: "https://netbox.example.com", api_token: { secret: "T" } });
});
