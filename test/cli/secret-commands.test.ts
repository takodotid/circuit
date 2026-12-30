import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TextEditor } from "../../src/cli/text-editor";
import { OnePassword } from "../../src/core/one-password";
import { SecretsFile } from "../../src/core/secrets-file";
import type { Answer } from "./terminal";
import { CTRL_C, addFiles, circuit, newFolder, removeFolders } from "./terminal";

const PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "a brand new password";
const REFERENCE = "op://Network/Circuit/password";
const { N } = SecretsFile.SCRYPT;

const project = (secrets?: string, settings = "", device = "") => {
    const folder = newFolder({
        "circuit.ts": `export const as64500 = circuit({ asn: 64500, sites: { lab: {} }, ${settings} });\n`,
        "sites/lab/edge-01.ts": `import { as64500 } from "../../circuit";

export default as64500.device({
    name: "edge-01",
    site: "lab",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "192.0.2.1", user: "netops" },
    system: { users: { netops: { role: "admin", password: secret("EDGE_01_PASSWORD") } } },
    ${device}
});
`,
    });
    if (secrets !== undefined) addFiles(folder, { [SecretsFile.DEFAULT]: secrets });
    return folder;
};

const path = (folder: string, name = SecretsFile.DEFAULT) => join(folder, name);

/** A project with its secrets encrypted, as a new process sees it. */
const encrypted = (values: Readonly<Record<string, string>>) => {
    const folder = project();
    const file = SecretsFile.at(folder);
    file.unlock(PASSWORD);
    for (const [name, value] of Object.entries(values)) file.set(name, value);
    SecretsFile.forget();
    return folder;
};

const secrets = (folder: string, args: readonly string[], answers?: readonly Answer[], password?: string) =>
    circuit(folder, ["secrets", ...args], {
        ...(answers ? { answers } : {}),
        environment: { [SecretsFile.PASSWORD]: password, EDGE_01_PASSWORD: undefined },
    });

const stored = (folder: string, password = PASSWORD) => {
    SecretsFile.forget();
    const file = SecretsFile.at(folder);
    file.unlock(password);
    return file;
};

beforeAll(() => void Object.assign(SecretsFile.SCRYPT, { N: 1024 }));
beforeEach(() => {
    SecretsFile.forget();
    OnePassword.forget();
});
afterEach(() => mock.restore());
afterAll(() => {
    Object.assign(SecretsFile.SCRYPT, { N });
    SecretsFile.forget();
    OnePassword.forget();
    removeFolders();
});

describe("the list of the secrets", () => {
    test("shows the storage of each secret, and the secrets that the file does not have", async () => {
        const folder = project(`A_TOKEN="plain"\nEMPTY=\nSNMP="op://Network/SNMP/password"\n${SecretsFile.PASSWORD}="${REFERENCE}"\n`);
        const { output, exitCode } = await secrets(folder, ["list"]);
        expect(output).toMatch(/│ A_TOKEN +│ NOT ENCRYPTED +│/);
        expect(output).toMatch(/│ EDGE_01_PASSWORD +│ missing +│/);
        expect(output).toMatch(/│ EMPTY +│ empty +│/);
        expect(output).toMatch(/│ SNMP +│ 1Password {2}op:\/\/Network\/SNMP\/password +│/);
        expect(output).toContain(`The password comes from 1Password, ${REFERENCE} (from .circuit/secrets)`);
        expect(output).toContain(
            "These secrets in .circuit/secrets are not encrypted: A_TOKEN. Before you commit, run `circuit secrets encrypt`."
        );
        expect(exitCode).toBe(0);
    });

    test("shows a secret from the environment, and an encrypted secret without its value", async () => {
        const folder = encrypted({ EDGE_01_PASSWORD: "s3cret value", OTHER: "s3cret other" });
        const environment = { EDGE_01_PASSWORD: "from the environment", [SecretsFile.PASSWORD]: undefined };
        const { output } = await circuit(folder, ["secrets"], { environment });
        expect(output).toMatch(/│ EDGE_01_PASSWORD +│ from the environment +│/);
        expect(output).toMatch(/│ OTHER +│ encrypted +│/);
        expect(output).not.toContain("s3cret");
    });

    test("tells you how to add the first secret", async () => {
        const folder = newFolder({ "circuit.ts": "export const as64500 = circuit({ asn: 64500, sites: {} });\n" });
        expect((await secrets(folder, ["list"])).output).toContain(
            "The project has no secrets. To add one, run `circuit secrets set NAME`."
        );
    });

    test("is available although the project has errors", async () => {
        const folder = newFolder({ "circuit.ts": "export const as64500 = circuit({ asn: 64500, sites: {}, unknown: 1 });\n" });
        const { output, exitCode } = await secrets(folder, ["list"]);
        expect(output).toContain("The project has errors. Thus Circuit cannot find the secrets that the config uses.");
        expect(exitCode).toBe(0);
    });
});

describe("the file of the secrets", () => {
    test("must be in the project, and Circuit tells you if no network uses it", async () => {
        const outside = await secrets(project(), ["list", "--file", "../secrets"]);
        expect(outside.output).toContain("../secrets is not in the folder of the project, ");
        expect(outside.exitCode).toBe(1);

        const unused = await secrets(project(), ["list", "--file", "lab-secrets"]);
        expect(unused.output).toContain("No network uses lab-secrets. The secrets files of the project are: .circuit/secrets");
        expect(unused.exitCode).toBe(0);
    });

    test("is necessary as an option if the networks use a different file", async () => {
        const { output, exitCode } = await secrets(project(undefined, 'secrets: { file: ".circuit/lab" }'), ["list"]);
        expect(output).toContain("This project keeps its secrets in .circuit/lab. Add `--file .circuit/lab`.");
        expect(exitCode).toBe(1);
    });
});

describe("one secret", () => {
    test("set encrypts the value, and get prints it", async () => {
        const folder = encrypted({ OTHER: "one" });
        const set = await secrets(folder, ["set", "EDGE_01_PASSWORD", "s3cret value"], undefined, PASSWORD);
        expect(set.output).toContain("✔ Circuit wrote EDGE_01_PASSWORD in .circuit/secrets.");
        expect(readFileSync(path(folder), "utf8")).not.toContain("s3cret value");
        expect(stored(folder).reveal("EDGE_01_PASSWORD")).toBe("s3cret value");

        SecretsFile.forget();
        const get = await secrets(folder, ["get", "OTHER"], undefined, PASSWORD);
        expect(get.output).toEndWith("\none\n");
    });

    test("set shows prompts for the name, the value, and the password in a terminal", async () => {
        const folder = encrypted({ OTHER: "one" });
        const { output } = await secrets(folder, ["set"], ["NEW_TOKEN", "", "two", "not the password", PASSWORD]);
        expect(output).toContain("? Type the value of NEW_TOKEN, or its 1Password reference (op://vault/item/field).\nType a value.\n");
        expect(output).toContain("This password does not open .circuit/secrets.\n? Type the password of .circuit/secrets.\n");
        expect(stored(folder).reveal("NEW_TOKEN")).toBe("two");
    });

    test("set writes a 1Password reference without a password", async () => {
        const folder = project();
        const { output } = await secrets(folder, ["set", "EDGE_01_PASSWORD", "op://Network/Edge/password"]);
        expect(output).toContain("✔ Circuit reads EDGE_01_PASSWORD from 1Password.");
        expect(readFileSync(path(folder), "utf8")).toContain('EDGE_01_PASSWORD="op://Network/Edge/password"');

        const incorrect = await secrets(project(), ["set", "EDGE_01_PASSWORD", 'op://a"b']);
        expect(incorrect.output).toContain('op://a"b is not a 1Password reference');
        expect(incorrect.exitCode).toBe(1);
    });

    test("set stops on an incorrect name, and in a script without the name or the value", async () => {
        for (const [args, message] of [
            [["set", "1ST"], "1ST cannot be the name of a secret."],
            [["set", SecretsFile.PASSWORD, "x"], `${SecretsFile.PASSWORD} cannot be the name of a secret.`],
            [["set"], "Give the name of the secret."],
            [["set", "NAME"], "Give the value of the secret."],
            [["get"], "Give the name of the secret, such as `circuit secrets get EDGE_01_PASSWORD`."],
            [["get", "NAME"], "NAME is not in .circuit/secrets."],
            [["delete"], "Give the name of the secret to delete."],
            [["delete", "NAME"], "NAME is not in .circuit/secrets."],
        ] as const) {
            const { output, exitCode } = await secrets(project(), args);
            expect(output).toContain(message);
            expect(exitCode).toBe(1);
        }
    });

    test("get does not print a value that is not encrypted", async () => {
        const { output, exitCode } = await secrets(project("A_TOKEN=plain\n"), ["get", "A_TOKEN"]);
        expect(output).toContain("A_TOKEN is not encrypted in .circuit/secrets.");
        expect(exitCode).toBe(1);
    });

    test("without the password, a script stops, and a terminal stops after three incorrect passwords", async () => {
        const folder = encrypted({ OTHER: "one" });
        const script = await secrets(folder, ["get", "OTHER"]);
        expect(script.output).toContain(
            `.circuit/secrets is encrypted, and its password is necessary. Set the variable ${SecretsFile.PASSWORD}.`
        );
        expect(script.exitCode).toBe(1);

        const terminal = await secrets(folder, ["get", "OTHER"], ["one", "two", "three"]);
        expect(terminal.output).toEndWith("Circuit cannot open .circuit/secrets without its password.\n");
        expect(terminal.exitCode).toBe(1);
    });

    test("delete removes a secret after you agree", async () => {
        const folder = encrypted({ A: "one", B: "two" });
        const script = await secrets(folder, ["delete", "A"]);
        expect(script.output).toContain("Circuit did not delete the secret. Without a terminal, add `--confirm`.");
        expect(script.exitCode).toBe(1);

        expect((await secrets(folder, ["delete", "A"], [false])).output).toEndWith("? Delete A from .circuit/secrets?\n");
        expect(SecretsFile.at(folder).names()).toEqual(["A", "B"]);

        expect((await secrets(folder, ["delete", "A"], [true])).output).toEndWith("✔ Circuit deleted A.\n");
        await secrets(folder, ["delete", "B", "--confirm"]);
        expect(SecretsFile.at(folder).names()).toEqual([]);
    });

    test("Ctrl+C at a prompt stops Circuit, and the file does not change", async () => {
        const folder = encrypted({ A: "one" });
        const { output, exitCode } = await secrets(folder, ["delete", "A"], [CTRL_C]);
        expect(output).toContain("Circuit stopped, and made no changes.");
        expect(exitCode).toBe(130);
        expect(SecretsFile.at(folder).names()).toEqual(["A"]);
    });
});

describe("encrypt", () => {
    test("encrypts each value that is not encrypted, with a password that you type two times", async () => {
        const folder = project("A=one\nB=two\n");
        const { output } = await secrets(folder, ["encrypt"], [PASSWORD, PASSWORD]);
        expect(output).toContain("? Type a password for .circuit/secrets. If you type no password, Circuit generates one.");
        expect(output).toEndWith("✔ Circuit encrypted A, B.\n");
        expect(stored(folder).reveal("B")).toBe("two");

        expect((await secrets(folder, ["encrypt"])).output).toContain("✔ All values in the file are encrypted.");
    });

    test("can generate the password, and shows it one time", async () => {
        const folder = project("A=one\n");
        const { output } = await secrets(folder, ["encrypt"], [""]);
        const password = /New password\n(\S{32})\n/.exec(output)![1]!;
        expect(stored(folder, password).reveal("A")).toBe("one");
    });

    test("stops if the password is short, or if the two passwords are different", async () => {
        const folder = project("A=one\n");
        for (const [answers, message] of [
            [["short"], "Circuit did not change the password. Use a minimum of 12 characters"],
            [[PASSWORD, NEW_PASSWORD], "Circuit did not change the password, because the two passwords are different."],
        ] as const) {
            const { output, exitCode } = await secrets(folder, ["encrypt"], answers);
            expect(output).toContain(message);
            expect(exitCode).toBe(1);
        }
        expect(SecretsFile.at(folder).plaintext()).toEqual(["A"]);

        const script = await secrets(folder, ["encrypt"]);
        expect(script.output).toContain(".circuit/secrets does not have a password. Run this command in a terminal to set one");
    });

    test("stops if the password from the environment does not open the file", async () => {
        const folder = encrypted({ A: "one" });
        writeFileSync(path(folder), `${readFileSync(path(folder), "utf8")}B=two\n`);
        const { output, exitCode } = await secrets(folder, ["encrypt"], undefined, NEW_PASSWORD);
        expect(output).toContain(`The password from the environment variable ${SecretsFile.PASSWORD} does not open .circuit/secrets.`);
        expect(exitCode).toBe(1);
    });
});

describe("the password of the file", () => {
    test("changes after you agree, and the previous password does not open the file", async () => {
        const folder = encrypted({ A: "one" });
        const answers = [true, PASSWORD, NEW_PASSWORD, NEW_PASSWORD];
        const { output } = await secrets(folder, ["password"], answers);
        expect(output).toContain("After the change, the previous password does not open the file.");
        expect(output).toEndWith("✔ Circuit changed the password. Commit .circuit/secrets.\n");
        expect(() => stored(folder)).toThrow("does not open");
        expect(stored(folder, NEW_PASSWORD).reveal("A")).toBe("one");
    });

    test("does not change if you do not agree, or in a script without `--confirm` or a new password", async () => {
        const folder = encrypted({ A: "one" });
        expect((await secrets(folder, ["password"], [false])).exitCode).toBe(0);

        const script = await secrets(folder, ["password"], undefined, PASSWORD);
        expect(script.output).toContain("Circuit did not change the password. Without a terminal, add `--confirm`.");
        expect(script.exitCode).toBe(1);

        const without = await secrets(folder, ["password", "--confirm"], undefined, PASSWORD);
        expect(without.output).toContain("Without a terminal, set the new password in the variable `CIRCUIT_SECRETS_NEW_PASSWORD`.");
        expect(stored(folder).reveal("A")).toBe("one");
    });

    test("can come from 1Password, and Circuit tells you to change it there", async () => {
        const folder = encrypted({ A: "one" });
        const read = spyOn(OnePassword, "read").mockReturnValue(PASSWORD);
        const set = await secrets(folder, ["password", "--1password", REFERENCE]);
        expect(set.output).toContain(`✔ Circuit reads the password of .circuit/secrets from ${REFERENCE}. Commit .circuit/secrets.`);
        expect(SecretsFile.at(folder).values()[SecretsFile.PASSWORD]).toBe(REFERENCE);

        SecretsFile.forget();
        const changed = await circuit(folder, ["secrets", "password", "--confirm"], {
            environment: { [SecretsFile.PASSWORD]: undefined, CIRCUIT_SECRETS_NEW_PASSWORD: NEW_PASSWORD },
        });
        expect(changed.output).toContain(`1Password has the previous password at ${REFERENCE}. Put the new password there immediately.`);

        read.mockReturnValue(PASSWORD);
        SecretsFile.forget();
        const different = await secrets(folder, ["password", "--1password", REFERENCE]);
        expect(different.output).toContain(`The password from ${REFERENCE} does not open .circuit/secrets.`);
        expect(different.exitCode).toBe(1);

        const forget = await secrets(folder, ["password", "--forget-1password"]);
        expect(forget.output).toContain("✔ Circuit does not read the password of .circuit/secrets from 1Password.");
        expect(SecretsFile.at(folder).values()[SecretsFile.PASSWORD]).toBeUndefined();

        const text = await secrets(folder, ["password", "--1password", "Network/Circuit"]);
        expect(text.output).toContain("Give a 1Password reference, such as `op://vault/item/field`.");
    });

    test("can be set before the first secret", async () => {
        const { output } = await secrets(project(), ["password"], [PASSWORD, PASSWORD]);
        expect(output).toEndWith("✔ .circuit/secrets has a password. To add a secret, run `circuit secrets set NAME`.\n");
    });
});

describe("the editor", () => {
    test("opens the decrypted secrets, and encrypts them when you save", async () => {
        const folder = encrypted({ A: "one" });
        const open = spyOn(TextEditor, "open").mockImplementation(async ({ save, text }) => {
            expect(save("not a line")).toBe("line 1: write NAME=value, or start the comment with a #.");
            expect(save(`${text}EDGE_01_PASSWORD=two\n`)).toBeUndefined();
        });
        const { output } = await secrets(folder, [], [PASSWORD]);
        expect(open.mock.calls[0]![0]).toMatchObject({
            title: "Secrets: .circuit/secrets",
            note: "The config uses EDGE_01_PASSWORD. Add a line NAME=value for each.",
        });
        expect(open.mock.calls[0]![0].text).toContain("A=one\n");
        expect(output).toEndWith("✔ .circuit/secrets has 2 secret(s). Commit it.\n");
        expect(stored(folder).reveal("EDGE_01_PASSWORD")).toBe("two");
    });

    test("shows an error of the save, and does not write the file", async () => {
        const folder = encrypted({ A: "one" });
        const before = readFileSync(path(folder), "utf8");
        spyOn(TextEditor, "open").mockImplementation(async ({ save }) => {
            writeFileSync(path(folder), before.replace("A=", "B="));
            expect(save("A=two\n")).toBeString();
            writeFileSync(path(folder), before);
        });
        await secrets(folder, ["edit"], [PASSWORD]);
        expect(readFileSync(path(folder), "utf8")).toBe(before);
    });

    test("needs a terminal, and the correct password", async () => {
        const script = await secrets(project(), ["edit"]);
        expect(script.output).toContain("A terminal is necessary for the editor. Without one, use `circuit secrets set NAME`.");
        expect(script.exitCode).toBe(1);

        const incorrect = await secrets(encrypted({ A: "one" }), ["edit"], [], NEW_PASSWORD);
        expect(incorrect.output).toContain("does not open .circuit/secrets.");
        expect(incorrect.exitCode).toBe(1);
    });
});

test("diff shows a prompt for the password of the file before it connects to the device", async () => {
    const folder = encrypted({ EDGE_01_PASSWORD: "one" });
    const environment = { [SecretsFile.PASSWORD]: undefined, EDGE_01_PASSWORD: undefined };
    const { output, exitCode } = await circuit(folder, ["diff", "edge-01"], { environment });
    expect(output).toContain(".circuit/secrets is encrypted, and its password is necessary.");
    expect(exitCode).toBe(1);
    expect(existsSync(path(folder))).toBe(true);
});
