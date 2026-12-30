import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Console, Device, IP, Secret } from "../model";
import { OnePassword } from "./one-password";
import { SecretsFile } from "./secrets-file";

export type DeviceLogin = {
    host?: IP;
    port: number;
    user: string;
    password: () => string;
    keys: readonly string[];
    console?: Console;
};

export class Secrets {
    private static readonly SSH_PORT = 22;

    private static root = process.cwd();
    private static fileName = SecretsFile.DEFAULT;

    private static values: Record<string, string> | undefined;

    static readonly REDACTED = "<redacted>";

    private static readonly SHORTEST_HIDDEN = 6;

    private static hidden: string[] = [];
    private static readonly watched = new Set<string>();

    static readonly MARKER = /<secret:([A-Za-z0-9_./:-]+)>/g;

    static useRoot(directory: string): void {
        Secrets.root = directory;
        Secrets.useFile(SecretsFile.DEFAULT);
    }

    static useFile(name: string = SecretsFile.DEFAULT): void {
        Secrets.fileName = name;
        Secrets.values = undefined;
    }

    static file(): SecretsFile {
        return SecretsFile.at(Secrets.root, Secrets.fileName);
    }

    private static stored(): Record<string, string> {
        if (Secrets.values) return Secrets.values;

        const file = Secrets.file();
        Secrets.refuseCutValues(file.exists() ? readFileSync(file.path, "utf8") : "", file.name);
        Secrets.values = file.values();
        return Secrets.values;
    }

    private static refuseCutValues(text: string, name: string): void {
        for (const line of text.split(/\r?\n/)) {
            const [, key, value] = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/.exec(line) ?? [];
            if (!key || !value || /^['"`]/.test(value) || !/\S#/.test(value)) continue;

            throw new Error(
                `${name}: the value of ${key} contains a #, and a # starts a comment in this file. Put the value in quotation marks.`
            );
        }
    }

    static isReference(value: unknown): value is Secret {
        return typeof value === "object" && value !== null && ("secret" in value || "secret_file" in value);
    }

    static referenceOf(secret: Secret): string {
        return "secret" in secret ? secret.secret : `file:${secret.secret_file}`;
    }

    static valueOf(reference: string): string {
        if (reference.startsWith("file:")) {
            const path = reference.slice("file:".length);
            const fullPath = join(Secrets.root, path);
            if (!existsSync(fullPath)) throw new Error(`The project has no secret file ${path}.`);

            const value = readFileSync(fullPath, "utf8").trimEnd();
            if (!value) throw new Error(`The secret file ${path} is empty.`);

            Secrets.hide(value);
            return value;
        }

        const fromFile = Secrets.stored()[reference];
        const fromEnvironment = process.env[reference];
        if (!fromEnvironment && fromFile === undefined)
            throw new Error(
                `The secret ${reference} has no value in ${Secrets.file().name}. Set it with ${SecretsFile.command(Secrets.file().name, `set ${reference}`)}.`
            );

        const revealed = fromEnvironment
            ? fromEnvironment.startsWith("op://")
                ? OnePassword.read(fromEnvironment, `The secret ${reference}`)
                : fromEnvironment
            : Secrets.file().decrypt(reference, fromFile!);
        if (!revealed) throw new Error(`The secret ${reference} is empty in ${Secrets.file().name}.`);

        Secrets.hide(revealed);
        return revealed;
    }

    static reveal(secret: Secret | string): string {
        return Secrets.valueOf(typeof secret === "string" ? secret : Secrets.referenceOf(secret));
    }

    static referencesIn(value: unknown, found = new Set<string>()): Set<string> {
        if (Secrets.isReference(value)) found.add(Secrets.referenceOf(value));
        else if (Array.isArray(value)) for (const item of value) Secrets.referencesIn(item, found);
        else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) Secrets.referencesIn(item, found);

        return found;
    }

    static lockedFor(value: unknown): SecretsFile | undefined {
        const file = Secrets.file();
        const needed = [...Secrets.referencesIn(value)].some(
            (reference) =>
                !reference.startsWith("file:") && !process.env[reference] && SecretsFile.isEncrypted(Secrets.stored()[reference] ?? "")
        );
        return needed && !file.tryUnlock() ? file : undefined;
    }

    static watch(references: Iterable<string>): void {
        for (const reference of references) Secrets.watched.add(reference);
    }

    static scrub(text: string): string {
        Secrets.learn();
        return Secrets.hidden.reduce((out, value) => out.replaceAll(value, Secrets.REDACTED), text);
    }

    private static hide(value: string): void {
        const added = [value, ...value.split(/\r?\n/)].filter(
            (each) => each.length >= Secrets.SHORTEST_HIDDEN && !Secrets.hidden.includes(each)
        );
        if (added.length) Secrets.hidden = [...new Set([...Secrets.hidden, ...added])].sort((a, b) => b.length - a.length);
    }

    private static learn(): void {
        let stored: Record<string, string> = {};
        try {
            stored = Secrets.stored();
        } catch {}

        for (const [name, value] of Object.entries(stored))
            if (name !== SecretsFile.PASSWORD && SecretsFile.kindOf(value) === "not encrypted") Secrets.hide(value);

        for (const reference of Secrets.watched) {
            let value: string | undefined;
            try {
                value = Secrets.storedValueOf(reference);
            } catch {
                continue;
            }
            if (value === undefined) continue;

            Secrets.watched.delete(reference);
            Secrets.hide(value);
        }
    }

    private static storedValueOf(reference: string): string | undefined {
        if (reference.startsWith("file:")) {
            const path = join(Secrets.root, reference.slice("file:".length));
            return existsSync(path) ? readFileSync(path, "utf8").trimEnd() : undefined;
        }

        const fromEnvironment = process.env[reference];
        if (fromEnvironment) return fromEnvironment.startsWith("op://") ? OnePassword.cached(fromEnvironment) : fromEnvironment;

        const value = Secrets.stored()[reference];
        return value ? Secrets.file().revealIfOpen(reference, value) : undefined;
    }

    static loginOf(device: Device): DeviceLogin {
        const user = device.system?.users?.[device.connection.user];
        if (!user)
            throw new Error(
                `${device.name}: the device has no user ${device.connection.user}, which connection.user gives. Add the user to system.users.`
            );

        return {
            ...(device.connection.host ? { host: device.connection.host } : {}),
            port: device.connection.port ?? Secrets.SSH_PORT,
            user: device.connection.user,
            password: () => Secrets.reveal(user.password),
            keys: user.ssh_keys ?? [],
            ...(device.connection.console ? { console: device.connection.console } : {}),
        };
    }

    static marker(secret: Secret): string {
        return `<secret:${Secrets.referenceOf(secret)}>`;
    }

    static substitute(text: string): string {
        return text.replace(Secrets.MARKER, (_, reference: string) => Secrets.valueOf(reference));
    }
}
