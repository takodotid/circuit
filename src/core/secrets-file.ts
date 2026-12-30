import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { OnePassword } from "./one-password";

export type SecretKind = "encrypted" | "1password" | "empty" | "not encrypted";

export class SecretsFile {
    static readonly DEFAULT = ".circuit/secrets";
    static readonly PASSWORD = "CIRCUIT_SECRETS_PASSWORD";
    static readonly HEADER =
        "# The secrets of Circuit. Each value is encrypted, thus you can commit this file. To change a secret, use circuit secrets.\n";

    private static readonly ENCRYPTED = "encrypted:";
    private static readonly VERSION = 1;
    private static readonly SALT_BYTES = 16;
    private static readonly IV_BYTES = 12;
    private static readonly TAG_BYTES = 16;
    private static readonly KEY_BYTES = 32;
    private static readonly PASSWORD_BYTES = 24;
    static readonly SCRYPT = { N: 131_072, r: 8, p: 1, maxmem: 268_435_456 };

    private static readonly ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/;

    private static readonly opened = new Map<string, SecretsFile>();
    private static readonly held = new Map<string, string>();
    static usedHeld = false;

    readonly path: string;
    private password: string | undefined;
    private readonly keys = new Map<string, Buffer>();

    private constructor(
        readonly root: string,
        readonly name: string
    ) {
        this.path = join(root, name);
    }

    static at(root: string, name: string = SecretsFile.DEFAULT): SecretsFile {
        const path = join(root, name);
        let file = SecretsFile.opened.get(path);
        if (!file) SecretsFile.opened.set(path, (file = new SecretsFile(root, name)));
        return file;
    }

    static forget(): void {
        SecretsFile.opened.clear();
        SecretsFile.held.clear();
        SecretsFile.usedHeld = false;
    }

    static hold(passwords: Readonly<Record<string, string>>): void {
        for (const [path, password] of Object.entries(passwords)) SecretsFile.held.set(resolve(path), password);
    }

    static holds(path: string, password: string): boolean {
        return SecretsFile.held.get(resolve(path)) === password;
    }

    static command(name: string, command: string): string {
        return `circuit secrets ${command}${name === SecretsFile.DEFAULT ? "" : ` --file ${name}`}`;
    }

    static isEncrypted(value: string): boolean {
        return value.startsWith(SecretsFile.ENCRYPTED);
    }

    static kindOf(value: string): SecretKind {
        if (!value.trim()) return "empty";
        if (SecretsFile.isEncrypted(value)) return "encrypted";
        if (value.startsWith("op://")) return "1password";
        return "not encrypted";
    }

    static problemsIn(text: string, name: string): string[] {
        const problems: string[] = [];
        const plain: string[] = [];

        for (const [key, value] of Object.entries(parseEnv(text) as Record<string, string>)) {
            if (key === SecretsFile.PASSWORD) {
                if (!value.startsWith("op://"))
                    problems.push(
                        `${name} contains the password of the file. The file can contain only a 1Password reference to it: ${SecretsFile.PASSWORD}="op://vault/item/field". Delete the line.`
                    );
            } else if (SecretsFile.kindOf(value) === "not encrypted") plain.push(key);
        }

        if (plain.length)
            problems.unshift(
                `${name} contains ${plain.join(", ")}, which is not encrypted. Encrypt the file with ${SecretsFile.command(name, "encrypt")}.`
            );
        return problems;
    }

    exists(): boolean {
        return existsSync(this.path);
    }

    private source(): string {
        return this.exists() ? readFileSync(this.path, "utf8") : "";
    }

    values(): Record<string, string> {
        return parseEnv(this.source()) as Record<string, string>;
    }

    names(): string[] {
        return Object.keys(this.values()).filter((name) => name !== SecretsFile.PASSWORD);
    }

    plaintext(): string[] {
        return Object.entries(this.values())
            .filter(([name, value]) => name !== SecretsFile.PASSWORD && SecretsFile.kindOf(value) === "not encrypted")
            .map(([name]) => name);
    }

    problems(): string[] {
        return SecretsFile.problemsIn(this.source(), this.name);
    }

    private encrypted(): [string, string][] {
        return Object.entries(this.values()).filter(([name, value]) => name !== SecretsFile.PASSWORD && SecretsFile.isEncrypted(value));
    }

    hasEncrypted(): boolean {
        return this.encrypted().length > 0;
    }

    private passwordSource(): { where: string; value: string } | undefined {
        const fromEnvironment = process.env[SecretsFile.PASSWORD];
        if (fromEnvironment) return { where: `the environment variable ${SecretsFile.PASSWORD}`, value: fromEnvironment };

        const inFile = this.values()[SecretsFile.PASSWORD];
        if (inFile?.startsWith("op://")) return { where: this.name, value: inFile };
        return undefined;
    }

    passwordLocation(): string | undefined {
        const source = this.passwordSource();
        if (!source) return undefined;
        return source.value.startsWith("op://") ? `1Password, ${source.value} (from ${source.where})` : source.where;
    }

    unlocked(): boolean {
        return this.password !== undefined;
    }

    tryUnlock(): boolean {
        if (this.unlocked()) return true;

        const source = this.passwordSource();
        if (!source) return this.unlockHeld();

        const password = source.value.startsWith("op://") ? OnePassword.read(source.value, `The password of ${this.name}`) : source.value;
        this.unlock(password, source.where);
        return true;
    }

    private unlockHeld(): boolean {
        const password = SecretsFile.held.get(resolve(this.path));
        if (password === undefined) return false;

        try {
            this.unlock(password);
        } catch {
            SecretsFile.held.delete(resolve(this.path));
            return false;
        }
        SecretsFile.usedHeld = true;
        return true;
    }

    unlock(password: string, from?: string): void {
        if (!password) throw new Error(`The password of ${this.name} cannot be empty.`);

        const first = this.encrypted()[0];
        if (first) {
            try {
                this.open(first[0], first[1], password);
            } catch {
                throw new Error(`${from ? `The password from ${from}` : "This password"} does not open ${this.name}.`);
            }
        }

        this.password = password;
    }

    static generatePassword(): string {
        return randomBytes(SecretsFile.PASSWORD_BYTES).toString("base64url");
    }

    private key(password: string, salt: Buffer): Buffer {
        const id = `${password}\0${salt.toString("hex")}`;
        let key = this.keys.get(id);
        if (!key) this.keys.set(id, (key = scryptSync(password, salt, SecretsFile.KEY_BYTES, SecretsFile.SCRYPT)));
        return key;
    }

    private seal(name: string, value: string, password: string, salt: Buffer): string {
        const iv = randomBytes(SecretsFile.IV_BYTES);
        const cipher = createCipheriv("aes-256-gcm", this.key(password, salt), iv);
        cipher.setAAD(Buffer.from(name, "utf8"));
        const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);

        return (
            SecretsFile.ENCRYPTED +
            Buffer.concat([Buffer.from([SecretsFile.VERSION]), salt, iv, body, cipher.getAuthTag()]).toString("base64")
        );
    }

    static partsOf(value: string): { salt: Buffer; iv: Buffer; body: Buffer; tag: Buffer } {
        const bytes = Buffer.from(value.slice(SecretsFile.ENCRYPTED.length), "base64");
        const head = 1 + SecretsFile.SALT_BYTES + SecretsFile.IV_BYTES;
        if (bytes[0] !== SecretsFile.VERSION || bytes.length < head + SecretsFile.TAG_BYTES)
            throw new Error("Circuit did not encrypt this value.");

        return {
            salt: bytes.subarray(1, 1 + SecretsFile.SALT_BYTES),
            iv: bytes.subarray(1 + SecretsFile.SALT_BYTES, head),
            body: bytes.subarray(head, bytes.length - SecretsFile.TAG_BYTES),
            tag: bytes.subarray(bytes.length - SecretsFile.TAG_BYTES),
        };
    }

    private open(name: string, value: string, password: string): string {
        const { salt, iv, body, tag } = SecretsFile.partsOf(value);
        const decipher = createDecipheriv("aes-256-gcm", this.key(password, salt), iv);
        decipher.setAAD(Buffer.from(name, "utf8"));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    }

    private salt(): Buffer {
        const first = this.encrypted()[0];
        return first ? Buffer.from(SecretsFile.partsOf(first[1]).salt) : randomBytes(SecretsFile.SALT_BYTES);
    }

    private needPassword(): string {
        if (this.password === undefined && !this.tryUnlock())
            throw new Error(
                `${this.name} is encrypted, and Circuit has no password for it. Type the password when Circuit shows the prompt, or give it in ${SecretsFile.PASSWORD}.`
            );
        return this.password!;
    }

    reveal(name: string): string {
        const value = this.values()[name];
        if (value === undefined || name === SecretsFile.PASSWORD) throw new Error(`${name} is not in ${this.name}.`);
        return this.decrypt(name, value);
    }

    decrypt(name: string, value: string): string {
        const kind = SecretsFile.kindOf(value);
        if (kind === "1password") return OnePassword.read(value, name);
        if (kind === "empty") return value;
        if (kind === "not encrypted")
            throw new Error(
                `${name} is not encrypted in ${this.name}. Encrypt it first with ${SecretsFile.command(this.name, "encrypt")}.`
            );

        try {
            return this.open(name, value, this.needPassword());
        } catch (error) {
            if ((error as Error).message.includes("Circuit has no password")) throw error;
            throw new Error(
                `${name} in ${this.name} does not open with the password of the file. A person changed the value or its name manually.`,
                {
                    cause: error,
                }
            );
        }
    }

    revealIfOpen(name: string, value: string): string | undefined {
        if (SecretsFile.kindOf(value) === "1password") return OnePassword.cached(value);
        if (!SecretsFile.isEncrypted(value)) return value;
        return this.unlocked() ? this.open(name, value, this.password!) : undefined;
    }

    set(name: string, value: string): void {
        if (name === SecretsFile.PASSWORD)
            throw new Error(
                `${name} contains the 1Password reference of the password. Write it with ${SecretsFile.command(this.name, "password")}.`
            );
        const stored = value.startsWith("op://") ? SecretsFile.reference(value) : this.seal(name, value, this.needPassword(), this.salt());
        this.write(SecretsFile.upsert(this.source(), name, stored));
    }

    setPasswordReference(reference: string | undefined): void {
        if (reference === undefined) {
            this.write(SecretsFile.without(this.source(), SecretsFile.PASSWORD));
            return;
        }
        this.write(SecretsFile.upsert(this.source(), SecretsFile.PASSWORD, SecretsFile.reference(reference)));
    }

    private static reference(value: string): string {
        if (!/^op:\/\/[^"\r\n]+$/.test(value)) throw new Error(`${value} is not a 1Password reference, such as op://vault/item/field.`);
        return value;
    }

    remove(name: string): boolean {
        if (!(name in this.values()) || name === SecretsFile.PASSWORD) return false;
        this.write(SecretsFile.without(this.source(), name));
        return true;
    }

    private static shown(value: string): string {
        return /^\s|\s$|^["']/.test(value) ? `"${value}"` : value;
    }

    private static typed(text: string): string {
        const value = text.trim();
        return /^(["']).*\1$/s.test(value) && value.length >= 2 ? value.slice(1, -1) : value;
    }

    editable(): string {
        const lines = (this.source() || SecretsFile.HEADER).replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
        return `${lines
            .map((line) => {
                const name = SecretsFile.ASSIGNMENT.exec(line)?.[1];
                if (!name) return line;
                const value = (parseEnv(line) as Record<string, string>)[name] ?? "";
                return `${name}=${SecretsFile.shown(name === SecretsFile.PASSWORD ? value : this.decryptForEdit(name, value))}`;
            })
            .join("\n")}\n`;
    }

    private decryptForEdit(name: string, value: string): string {
        return SecretsFile.isEncrypted(value) ? this.open(name, value, this.needPassword()) : value;
    }

    saveEditable(text: string): string | undefined {
        const before = new Map<string, { stored: string; value: string }>();
        for (const [name, stored] of Object.entries(this.values()))
            before.set(name, { stored, value: name === SecretsFile.PASSWORD ? stored : this.decryptForEdit(name, stored) });

        const password = this.needPassword();
        const salt = this.salt();
        const seen = new Set<string>();
        const out: string[] = [];
        const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");

        for (const [i, line] of lines.entries()) {
            if (!line.trim() || line.trim().startsWith("#")) {
                out.push(line);
                continue;
            }

            const match = SecretsFile.ASSIGNMENT.exec(line);
            if (!match) return `line ${i + 1}: write NAME=value, or start the comment with a #.`;
            const [, name, raw] = match as unknown as [string, string, string];
            if (seen.has(name)) return `line ${i + 1}: ${name} is in the file two times. Remove one of them.`;
            seen.add(name);

            const value = SecretsFile.typed(raw);
            if (name === SecretsFile.PASSWORD) {
                if (!value.startsWith("op://") || value.includes('"'))
                    return `line ${i + 1}: ${name} can only be a 1Password reference, such as op://vault/item/field. Do not write the password in the file.`;
                out.push(`${name}="${value}"`);
                continue;
            }

            if (value.includes('"') && value.startsWith("op://"))
                return `line ${i + 1}: a 1Password reference cannot contain a quotation mark.`;
            const old = before.get(name);
            const stored =
                old?.value === value && SecretsFile.kindOf(old.stored) !== "not encrypted"
                    ? old.stored
                    : value.startsWith("op://") || !value
                      ? value
                      : this.seal(name, value, password, salt);
            out.push(`${name}="${stored}"`);
        }

        this.write(`${out.join("\n")}\n`);
        return undefined;
    }

    encryptAll(): string[] {
        const names = this.plaintext();
        if (!names.length) return [];

        const password = this.needPassword();
        const salt = this.salt();
        let text = this.source();
        for (const name of names) text = SecretsFile.upsert(text, name, this.seal(name, this.values()[name]!, password, salt));

        this.write(text);
        return names;
    }

    changePassword(next: string): void {
        if (!next) throw new Error(`The password of ${this.name} cannot be empty.`);

        const old = this.needPassword();
        const salt = randomBytes(SecretsFile.SALT_BYTES);
        let text = this.source();
        for (const [name, value] of this.encrypted())
            text = SecretsFile.upsert(text, name, this.seal(name, this.open(name, value, old), next, salt));

        this.write(text);
        this.password = next;
    }

    private write(text: string): void {
        mkdirSync(dirname(this.path), { recursive: true });
        writeFileSync(this.path, text || SecretsFile.HEADER);
    }

    private static line(name: string): RegExp {
        return new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=.*$`, "m");
    }

    static upsert(text: string, name: string, value: string): string {
        const line = `${name}="${value}"`;
        if (SecretsFile.line(name).test(text)) return text.replace(SecretsFile.line(name), () => line);

        const base = text || SecretsFile.HEADER;
        return `${base}${base.endsWith("\n") ? "" : "\n"}${line}\n`;
    }

    static without(text: string, name: string): string {
        return text.replace(new RegExp(`${SecretsFile.line(name).source}\\r?\\n?`, "m"), "");
    }
}
