import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { OnePassword } from "../../src/core/one-password";
import { Secrets } from "../../src/core/secrets";
import { SecretsFile } from "../../src/core/secrets-file";

const folder = mkdtempSync(join(tmpdir(), "circuit-secrets-"));
const programs = join(folder, "programs");
const path = process.env.PATH;
const password = process.env[SecretsFile.PASSWORD];

const write = (text: string) => writeFileSync(join(folder, SecretsFile.DEFAULT), text);
const opOf = (script: string) => {
    writeFileSync(join(programs, "op"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(programs, "op"), 0o755);
};

beforeAll(() => {
    mkdirSync(join(folder, ".circuit"));
    mkdirSync(programs);
    delete process.env[SecretsFile.PASSWORD];
});

beforeEach(() => {
    SecretsFile.forget();
    OnePassword.forget();
    Secrets.useRoot(folder);
});

afterAll(() => {
    process.env.PATH = path;
    if (password !== undefined) process.env[SecretsFile.PASSWORD] = password;
    SecretsFile.forget();
    OnePassword.forget();
    rmSync(folder, { recursive: true, force: true });
});

test("the error for a secret without a value tells the command that sets it", () => {
    write('EMPTY=""\n');

    expect(() => Secrets.reveal("BGP_KEY")).toThrow(
        "The secret BGP_KEY has no value in .circuit/secrets. Set it with circuit secrets set BGP_KEY."
    );
    expect(() => Secrets.reveal("EMPTY")).toThrow("The secret EMPTY is empty in .circuit/secrets.");
});

test("Circuit rejects a value with a # and no quotation marks, because the # starts a comment", () => {
    write("BGP_KEY=abc#def\n");

    expect(() => Secrets.reveal("BGP_KEY")).toThrow(
        ".circuit/secrets: the value of BGP_KEY contains a #, and a # starts a comment in this file. Put the value in quotation marks."
    );
});

test("a secret file must be in the project, and it must have a value", () => {
    writeFileSync(join(folder, "empty.key"), "\n");

    expect(() => Secrets.reveal({ secret_file: "wg.key" })).toThrow("The project has no secret file wg.key.");
    expect(() => Secrets.reveal({ secret_file: "empty.key" })).toThrow("The secret file empty.key is empty.");
});

test("Circuit puts the value of a secret file in a command, and removes the value from the text that it shows", () => {
    writeFileSync(join(folder, "wg.key"), "wg-value-01\n");
    const command = `set private-key=${Secrets.marker({ secret_file: "wg.key" })}`;

    expect(Secrets.substitute(command)).toBe("set private-key=wg-value-01");
    expect(Secrets.scrub("private-key=wg-value-01")).toBe(`private-key=${Secrets.REDACTED}`);
});

test("Circuit removes the secrets of a device from a text when it cannot read the secrets file", () => {
    write("BGP_KEY=abc#def\n");
    writeFileSync(join(folder, "ospf.key"), "ospf-value-01\n");
    process.env.SNMP_KEY = "snmp-value-01";
    Secrets.watch(["BGP_KEY", "file:ospf.key", "SNMP_KEY"]);

    expect(Secrets.scrub("ospf-value-01 snmp-value-01")).toBe(`${Secrets.REDACTED} ${Secrets.REDACTED}`);
    delete process.env.SNMP_KEY;
});

test("the user of the connection must be a user of the device", () => {
    expect(() =>
        Secrets.loginOf({
            name: "edge-01",
            site: "lab",
            platform: "routeros",
            model: "CHR",
            connection: { host: "192.0.2.1", user: "operator" },
        })
    ).toThrow("edge-01: the device has no user operator, which connection.user gives. Add the user to system.users.");
});

test("a secrets file rejects an empty password, an incorrect 1Password reference, and the name of its password", () => {
    const file = SecretsFile.at(folder);

    expect(() => file.unlock("")).toThrow("The password of .circuit/secrets cannot be empty.");
    expect(() => file.set("BGP_KEY", 'op://lab/"bgp"')).toThrow(
        'op://lab/"bgp" is not a 1Password reference, such as op://vault/item/field.'
    );
    expect(() => file.set(SecretsFile.PASSWORD, "op://lab/circuit/password")).toThrow(
        "CIRCUIT_SECRETS_PASSWORD contains the 1Password reference of the password. Write it with circuit secrets password."
    );
    expect(() => SecretsFile.partsOf("encrypted:AAAA")).toThrow("Circuit did not encrypt this value.");
});

test.skipIf(process.platform === "win32")("Circuit reads a 1Password reference one time, and shows the error of 1Password", () => {
    process.env.PATH = `${programs}${delimiter}${path}`;
    const waits: string[] = [];
    OnePassword.waiting = (message) => {
        waits.push(message);
        return () => waits.push("done");
    };

    opOf("printf value-1");
    expect(OnePassword.read("op://lab/bgp/key", "BGP_KEY")).toBe("value-1");
    opOf("printf value-2");
    expect(OnePassword.read("op://lab/bgp/key", "BGP_KEY")).toBe("value-1");
    expect(waits).toEqual(["Circuit reads op://lab/bgp/key from 1Password", "done"]);

    write('BGP_KEY="op://lab/bgp/key"\n');
    Secrets.useFile();
    Secrets.watch(["BGP_KEY"]);
    expect(Secrets.scrub("password value-1")).toBe(`password ${Secrets.REDACTED}`);

    opOf("printf value-3");
    process.env.API_KEY = "op://lab/api/key";
    expect(Secrets.reveal("API_KEY")).toBe("value-3");
    delete process.env.API_KEY;

    opOf("echo 'no item with this name' >&2; exit 1");
    expect(() => OnePassword.read("op://lab/wg/key", "WG_KEY")).toThrow(
        "WG_KEY: 1Password did not read op://lab/wg/key: no item with this name"
    );
    opOf("exit 6");
    expect(() => OnePassword.read("op://lab/wg/key", "WG_KEY")).toThrow(
        "WG_KEY: 1Password did not read op://lab/wg/key: op stopped with code 6"
    );

    process.env.PATH = folder;
    expect(() => OnePassword.read("op://lab/wg/key", "WG_KEY")).toThrow(
        "WG_KEY is in 1Password, but this computer does not have op, the CLI of 1Password. Install op first."
    );
    OnePassword.waiting = undefined;
});
