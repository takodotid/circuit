import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHooks } from "../../src/cli/git-hooks";
import { Secrets } from "../../src/core/secrets";
import { SecretsFile } from "../../src/core/secrets-file";
import { removeGitVariables } from "./git-variables";

removeGitVariables();

const PASSWORD = "correct horse battery staple";
let root = "";

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "circuit-secrets-"));
    SecretsFile.forget();
    delete process.env[SecretsFile.PASSWORD];
});

afterEach(() => {
    delete process.env[SecretsFile.PASSWORD];
    if (root) rmSync(root, { recursive: true, force: true });
});

const opened = (name?: string) => {
    const file = SecretsFile.at(root, name);
    file.unlock(PASSWORD);
    return file;
};

describe("SecretsFile", () => {
    test("the file has the encrypted value with its name, and the password decrypts it", () => {
        const file = opened();
        file.set("EDGE_01_PASSWORD", "s3cr#t value");

        const text = readFileSync(join(root, ".circuit", "secrets"), "utf8");
        expect(text).toStartWith(SecretsFile.HEADER);
        expect(text).toContain('EDGE_01_PASSWORD="encrypted:');
        expect(text).not.toContain("s3cr#t");
        expect(file.reveal("EDGE_01_PASSWORD")).toBe("s3cr#t value");
    });

    test("one password opens all values, because they have the same salt", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        file.set("B_PASSWORD", "two");
        const salts = file.names().map((name) => SecretsFile.partsOf(file.values()[name]!).salt.toString("hex"));
        expect(new Set(salts).size).toBe(1);

        SecretsFile.forget();
        const again = SecretsFile.at(root);
        expect(again.unlocked()).toBe(false);
        again.unlock(PASSWORD);
        expect(again.reveal("B_PASSWORD")).toBe("two");
    });

    test("an incorrect password does not open the file", () => {
        opened().set("A_PASSWORD", "one");
        SecretsFile.forget();

        expect(() => SecretsFile.at(root).unlock("not the password")).toThrow("This password does not open .circuit/secrets");
    });

    test("a value does not open after you move it to a different name", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        const text = readFileSync(file.path, "utf8");
        writeFileSync(file.path, text.replace("A_PASSWORD=", "B_PASSWORD="));

        expect(() => file.reveal("B_PASSWORD")).toThrow("does not open with the password of the file");
    });

    test("a read without a password tells you how to give it", () => {
        opened().set("A_PASSWORD", "one");
        SecretsFile.forget();

        expect(() => SecretsFile.at(root).reveal("A_PASSWORD")).toThrow("Circuit has no password for it");
    });

    test("the password can come from the environment", () => {
        opened().set("A_PASSWORD", "one");
        SecretsFile.forget();
        process.env[SecretsFile.PASSWORD] = PASSWORD;

        const file = SecretsFile.at(root);
        expect(file.passwordLocation()).toBe(`the environment variable ${SecretsFile.PASSWORD}`);
        expect(file.reveal("A_PASSWORD")).toBe("one");
    });

    test("the 1Password reference of the password is in the file, but is not a secret", () => {
        const file = opened();
        file.setPasswordReference("op://Network/Circuit/password");

        expect(file.values()[SecretsFile.PASSWORD]).toBe("op://Network/Circuit/password");
        expect(file.passwordLocation()).toBe("1Password, op://Network/Circuit/password (from .circuit/secrets)");
        expect(file.names()).toEqual([]);
        expect(file.problems()).toEqual([]);
    });

    test("a password in the file and a value that is not encrypted stop a commit", () => {
        const text = `${SecretsFile.PASSWORD}="hunter2hunter2"\nBGP_PASSWORD=plain-text\nSNMP="op://Network/SNMP/password"\n`;

        expect(SecretsFile.problemsIn(text, ".circuit/secrets")).toEqual([
            expect.stringContaining(".circuit/secrets contains BGP_PASSWORD, which is not encrypted"),
            expect.stringContaining(".circuit/secrets contains the password of the file"),
        ]);
    });

    test("Circuit rejects a value that is not encrypted, and encrypt changes only that value", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        file.set("SNMP_COMMUNITY", "op://Network/SNMP/password");
        const encrypted = file.values().A_PASSWORD;
        writeFileSync(file.path, `${readFileSync(file.path, "utf8")}B_PASSWORD=two\n`);

        expect(() => file.reveal("B_PASSWORD")).toThrow("B_PASSWORD is not encrypted");
        expect(file.encryptAll()).toEqual(["B_PASSWORD"]);
        expect(file.values().A_PASSWORD).toBe(encrypted);
        expect(file.values().SNMP_COMMUNITY).toBe("op://Network/SNMP/password");
        expect(file.reveal("B_PASSWORD")).toBe("two");
        expect(file.problems()).toEqual([]);
    });

    test("a new password encrypts all values again, and the previous password does not open them", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        const before = file.values().A_PASSWORD;

        file.changePassword("a brand new password");
        expect(file.values().A_PASSWORD).not.toBe(before);
        expect(file.reveal("A_PASSWORD")).toBe("one");

        SecretsFile.forget();
        expect(() => SecretsFile.at(root).unlock(PASSWORD)).toThrow("does not open");
        SecretsFile.at(root).unlock("a brand new password");
    });

    test("remove deletes a name, and tells you if the file does not have it", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        file.set("B_PASSWORD", "two");

        expect(file.remove("A_PASSWORD")).toBe(true);
        expect(file.remove("A_PASSWORD")).toBe(false);
        expect(file.names()).toEqual(["B_PASSWORD"]);
    });

    test("the editor shows the decrypted values, the comments, and the reference of the password", () => {
        const file = opened();
        file.setPasswordReference("op://Network/Circuit/password");
        file.set("A_PASSWORD", "one");
        file.set("SPACED", " two ");
        file.set("SNMP", "op://Network/SNMP/password");

        expect(file.editable()).toBe(
            `${SecretsFile.HEADER}CIRCUIT_SECRETS_PASSWORD=op://Network/Circuit/password\nA_PASSWORD=one\nSPACED=" two "\nSNMP=op://Network/SNMP/password\n`
        );
    });

    test("when you save in the editor, Circuit encrypts only the changed values", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        file.set("B_PASSWORD", "two");
        const before = file.values();

        const edited = file.editable().replace("B_PASSWORD=two", 'B_PASSWORD=changed\n# a note\nC_PASSWORD="three"');
        expect(file.saveEditable(edited)).toBeUndefined();

        const after = file.values();
        expect(after.A_PASSWORD).toBe(before.A_PASSWORD);
        expect(after.B_PASSWORD).not.toBe(before.B_PASSWORD);
        expect(file.reveal("B_PASSWORD")).toBe("changed");
        expect(file.reveal("C_PASSWORD")).toBe("three");
        expect(readFileSync(file.path, "utf8")).toContain("# a note\n");
        expect(readFileSync(file.path, "utf8")).not.toContain("changed");
        expect(file.problems()).toEqual([]);
    });

    test("when you remove a line in the editor, Circuit deletes that secret and encrypts the other values", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        writeFileSync(file.path, `${readFileSync(file.path, "utf8")}B_PASSWORD=typed-by-hand\n`);

        expect(file.saveEditable(file.editable().replace(/^A_PASSWORD=.*\n/m, ""))).toBeUndefined();
        expect(file.names()).toEqual(["B_PASSWORD"]);
        expect(file.problems()).toEqual([]);
        expect(file.reveal("B_PASSWORD")).toBe("typed-by-hand");
    });

    test("Circuit rejects an incorrect line, a second line with the same name, and the password in the file", () => {
        const file = opened();
        expect(file.saveEditable("A=1\nnot a line\n")).toBe("line 2: write NAME=value, or start the comment with a #.");
        expect(file.saveEditable("A=1\nA=2\n")).toBe("line 2: A is in the file two times. Remove one of them.");
        expect(file.saveEditable(`${SecretsFile.PASSWORD}=hunter2hunter2\n`)).toContain("can only be a 1Password reference");
        expect(file.exists()).toBe(false);
    });

    test("a generated password is long, and different each time", () => {
        const made = SecretsFile.generatePassword();
        expect(made.length).toBe(32);
        expect(SecretsFile.generatePassword()).not.toBe(made);
    });
});

describe("the secret of a device", () => {
    test("comes from the file of the network, and is decrypted", () => {
        opened().set("EDGE_01_PASSWORD", "from-the-file");
        Secrets.useRoot(root);

        expect(Secrets.reveal({ secret: "EDGE_01_PASSWORD" })).toBe("from-the-file");
        expect(Secrets.scrub("password from-the-file sent")).toBe(`password ${Secrets.REDACTED} sent`);
    });

    test("Circuit removes a secret of 6 characters or more from a text, after the file is open", () => {
        const file = opened();
        file.set("OSPF_KEY", "first-line\nsecond-line");
        file.set("SNMP_COMMUNITY", "short");
        SecretsFile.forget();
        Secrets.useRoot(root);
        Secrets.watch(["OSPF_KEY", "SNMP_COMMUNITY"]);

        const answer = "key first-line\r\nsecond-line, community short";
        expect(Secrets.scrub(answer)).toBe(answer);

        Secrets.file().unlock(PASSWORD);
        expect(Secrets.scrub(answer)).toBe(`key ${Secrets.REDACTED}\r\n${Secrets.REDACTED}, community short`);
    });

    test("comes from the secrets file in the settings of the network", () => {
        opened(".circuit/lab-secrets").set("EDGE_01_PASSWORD", "from-the-lab");
        Secrets.useRoot(root);
        Secrets.useFile(".circuit/lab-secrets");

        expect(Secrets.reveal({ secret: "EDGE_01_PASSWORD" })).toBe("from-the-lab");
    });

    test("is locked if the environment does not give the password", () => {
        opened().set("EDGE_01_PASSWORD", "one");
        SecretsFile.forget();
        Secrets.useRoot(root);

        const device = { system: { users: { netops: { password: { secret: "EDGE_01_PASSWORD" } } } } };
        expect(Secrets.lockedFor(device)?.name).toBe(SecretsFile.DEFAULT);

        process.env[SecretsFile.PASSWORD] = PASSWORD;
        expect(Secrets.lockedFor(device)).toBeUndefined();
    });
});

describe("the pre-commit hook", () => {
    const git = (...args: string[]) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: process.env });

    beforeEach(() => {
        git("init", "--initial-branch=main");
    });

    test("install writes the hook and connects git to it", () => {
        expect(GitHooks.install(root)).toContain("pre-commit");
        expect(git("config", "--get", "core.hooksPath").stdout.trim()).toBe(".circuit/hooks");
        expect(readFileSync(join(root, ".circuit", "hooks", "pre-commit"), "utf8")).toBe(GitHooks.PRE_COMMIT);
        expect(GitHooks.install(root)).toBeUndefined();
    });

    test("you can commit an encrypted file and 1Password references", () => {
        const file = opened();
        file.set("A_PASSWORD", "one");
        file.set("SNMP", "op://Network/SNMP/password");
        file.setPasswordReference("op://Network/Circuit/password");
        git("add", ".circuit/secrets");

        expect(GitHooks.stagedProblems(root, [SecretsFile.DEFAULT])).toEqual([]);
    });

    test("a value that is not encrypted stops the commit, in each secrets file", () => {
        mkdirSync(join(root, ".circuit"), { recursive: true });
        writeFileSync(join(root, ".circuit", "secrets"), "A_PASSWORD=one\n");
        writeFileSync(join(root, "lab-secrets"), "B_PASSWORD=two\n");
        git("add", ".circuit/secrets", "lab-secrets");

        expect(GitHooks.stagedProblems(root, [SecretsFile.DEFAULT, "lab-secrets"])).toEqual([
            expect.stringContaining(".circuit/secrets contains A_PASSWORD, which is not encrypted"),
            expect.stringContaining("lab-secrets contains B_PASSWORD, which is not encrypted"),
        ]);
    });

    test("Circuit does not examine a file that is not a secrets file", () => {
        writeFileSync(join(root, "notes.env"), "A_PASSWORD=one\n");
        git("add", "notes.env");

        expect(GitHooks.stagedProblems(root, [SecretsFile.DEFAULT])).toEqual([]);
    });

    describe.skipIf(process.platform === "win32")("without circuit on PATH", () => {
        const PACKAGE = join("node_modules", "@takodotid", "circuit", "src", "cli");

        const commit = (withBun: boolean) => {
            const bin = join(root, "bin");
            mkdirSync(bin);
            if (withBun) symlinkSync(process.execPath, join(bin, "bun"));

            GitHooks.install(root);
            const author = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
            return spawnSync("git", ["-C", root, ...author, "commit", "--allow-empty", "-m", "one"], {
                encoding: "utf8",
                env: { HOME: root, PATH: `${bin}:/usr/bin:/bin` },
            });
        };

        const fullInstall = (exitCode?: number) => {
            writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { "@takodotid/circuit": "1.0.0" } }));
            if (exitCode === undefined) return;
            mkdirSync(join(root, PACKAGE), { recursive: true });
            writeFileSync(
                join(root, PACKAGE, "index.ts"),
                `console.error("ran " + process.argv.slice(2).join(" ")); process.exit(${exitCode});`
            );
        };

        test("a full install uses the Circuit of the project for the check", () => {
            fullInstall(0);
            const result = commit(true);
            expect(result.stderr).toContain("ran hook pre-commit");
            expect(result.status).toBe(0);
        });

        test("an error in the check of a full install stops the commit", () => {
            fullInstall(1);
            const result = commit(true);
            expect(result.stderr).toContain("ran hook pre-commit");
            expect(result.status).not.toBe(0);
        });

        test("a commit stops if Circuit is not installed, and tells you to install it", () => {
            const plain = commit(false);
            expect(plain.stderr).toContain("Install Circuit");
            expect(plain.status).not.toBe(0);
        });

        test("a full install without its packages tells you to run `bun install`", () => {
            fullInstall();
            const result = commit(true);
            expect(result.stderr).toContain("bun install");
            expect(result.status).not.toBe(0);
        });

        test("a full install without Bun tells you to install it", () => {
            fullInstall(0);
            const result = commit(false);
            expect(result.stderr).toContain("https://bun.sh");
            expect(result.status).not.toBe(0);
        });
    });
});
