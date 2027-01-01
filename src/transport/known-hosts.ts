import { createHash, createHmac } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ServerHostKeyAlgorithm } from "ssh2";

type Entry = { file: string; line: number; type: string; key: Buffer; revoked: boolean };

export type HostKeyCheck = {
    algorithms: ServerHostKeyAlgorithm[] | undefined;
    verify: (key: Buffer) => boolean;
    /** Saves a new key only now, because some devices show a key and then sign incorrectly with it. */
    signed: () => void;
    explain: (error: Error) => Error;
};

/** Checks host keys in the same way as OpenSSH with `StrictHostKeyChecking accept-new`. */
export class KnownHosts {
    static readonly SYSTEM_FILE = "/etc/ssh/ssh_known_hosts";

    static readonly LEVEL = "host-key";

    private static readonly PORT = 22;

    private static readonly LENGTH_BYTES = 4;

    private static readonly FOLDER_MODE = 0o700;
    private static readonly FILE_MODE = 0o600;

    private static readonly HASHED = /^\|1\|([^|]+)\|([^|]+)$/;

    private static readonly NO_COMMON_TYPE = /no matching host key format/;

    private static readonly ALGORITHMS: Readonly<Record<string, readonly ServerHostKeyAlgorithm[]>> = {
        "ssh-ed25519": ["ssh-ed25519"],
        "ecdsa-sha2-nistp256": ["ecdsa-sha2-nistp256"],
        "ecdsa-sha2-nistp384": ["ecdsa-sha2-nistp384"],
        "ecdsa-sha2-nistp521": ["ecdsa-sha2-nistp521"],
        "ssh-rsa": ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"],
    };

    private static readonly LABELS: Readonly<Record<string, string>> = {
        "ssh-ed25519": "ED25519",
        "ecdsa-sha2-nistp256": "ECDSA",
        "ecdsa-sha2-nistp384": "ECDSA",
        "ecdsa-sha2-nistp521": "ECDSA",
        "ssh-rsa": "RSA",
        "ssh-dss": "DSA",
    };

    static files = (): KnownHosts => new KnownHosts(join(homedir(), ".ssh", "known_hosts"), [KnownHosts.SYSTEM_FILE]);

    constructor(
        private readonly file: string,
        private readonly readOnly: readonly string[] = []
    ) {}

    static nameOf(host: string, port: number): string {
        const lower = host.toLowerCase();
        return port === KnownHosts.PORT ? lower : `[${lower}]:${port}`;
    }

    static fingerprint(key: Buffer): string {
        return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
    }

    static typeOf(key: Buffer): string {
        const length = key.length >= KnownHosts.LENGTH_BYTES ? key.readUInt32BE(0) : 0;
        return key.subarray(KnownHosts.LENGTH_BYTES, KnownHosts.LENGTH_BYTES + length).toString("latin1");
    }

    check(host: string, port: number, allowed?: readonly string[], tell?: (message: string) => void): HostKeyCheck {
        const name = KnownHosts.nameOf(host, port);
        const where = port === KnownHosts.PORT ? host : `${host} on port ${port}`;
        const entries = this.entries(name);
        const known = entries.filter((entry) => !entry.revoked);
        const algorithms = KnownHosts.offered(known.length ? new Set(known.map((entry) => entry.type)) : undefined, allowed);

        if (known.length && !algorithms?.length) {
            const types = [...new Set(known.map((entry) => entry.type))].join(", ");
            const takes = allowed ?? Object.values(KnownHosts.ALGORITHMS).flat();
            const scan = `ssh-keyscan${port === KnownHosts.PORT ? "" : ` -p ${port}`} ${host} >> ${KnownHosts.shown(this.file)}`;
            throw KnownHosts.refusal(
                `Circuit cannot check the host key of ${where}. ${KnownHosts.lines(known)} contains its ${types} key, and Circuit logs in to it only with a host key of type ${takes.join(", ")}. If you trust the device, add its other keys with \`${scan}\`, and connect again.`
            );
        }

        let refused: Error | undefined;
        let save: (() => string) | undefined;
        const verify = (key: Buffer): boolean => {
            const type = KnownHosts.typeOf(key);
            const described = `${KnownHosts.LABELS[type] ?? type} key ${KnownHosts.fingerprint(key)}`;
            const shows = `the ${described}`;

            const revoked = entries.find((entry) => entry.revoked && entry.key.equals(key));
            if (revoked) {
                refused = KnownHosts.refusal(
                    `${where} shows ${shows}, and ${KnownHosts.lines([revoked])} marks that key as @revoked. Thus Circuit sent no password and no key. Give the device a new host key.`
                );
                return false;
            }

            if (!known.length) {
                save = () => this.add(name, key, `First login to ${where}: its ${described}`);
                return true;
            }
            if (known.some((entry) => entry.key.equals(key))) return true;

            const sameType = known.filter((entry) => entry.type === type);
            const held = sameType.length ? sameType : known;
            const holds = held.map((entry) => `${KnownHosts.lines([entry])} contains ${KnownHosts.fingerprint(entry.key)}`).join(", and ");
            refused = KnownHosts.refusal(
                `The host key of ${where} changed: it shows ${shows}, but ${holds}. It is possible that an attacker between you and the device wants the password. Thus Circuit sent no password and no key. If you replaced the device or installed it again, remove the previous key with ${KnownHosts.removal(held, name)}, and connect again.`
            );
            return false;
        };

        const explain = (error: Error): Error => {
            if (refused) return refused;
            if (!known.length || !KnownHosts.NO_COMMON_TYPE.test(error.message)) return error;

            const types = [...new Set(known.map((entry) => KnownHosts.LABELS[entry.type] ?? entry.type))].join(", ");
            return KnownHosts.refusal(
                `${where} has none of the host key types that ${KnownHosts.lines(known)} contains for it (${types}). It can be a different device, or an attacker between you and the device. Thus Circuit sent no password and no key. If you replaced the device or installed it again, remove the previous key with ${KnownHosts.removal(known, name)}, and connect again.`
            );
        };

        const signed = (): void => {
            if (save) tell?.(save());
            save = undefined;
        };

        return { algorithms, verify, signed, explain };
    }

    private entries(name: string): Entry[] {
        return [this.file, ...this.readOnly].flatMap((file) => {
            if (!existsSync(file)) return [];

            return readFileSync(file, "utf8")
                .split("\n")
                .flatMap((text, index) => {
                    const fields = text.trim().split(/\s+/);
                    if (!fields[0] || fields[0].startsWith("#")) return [];

                    const marker = fields[0].startsWith("@") ? fields.shift() : undefined;
                    const [hosts, type, key] = fields;
                    if (marker && marker !== "@revoked") return [];
                    if (!hosts || !type || !key || !KnownHosts.matches(hosts, name)) return [];

                    return [{ file, line: index + 1, type, key: Buffer.from(key, "base64"), revoked: marker === "@revoked" }];
                });
        });
    }

    static matches(hosts: string, name: string): boolean {
        const hashed = KnownHosts.HASHED.exec(hosts);
        if (hashed) {
            const hash = createHmac("sha1", Buffer.from(hashed[1]!, "base64")).update(name).digest("base64");
            return hash === hashed[2];
        }

        let matched = false;
        for (const pattern of hosts.split(",")) {
            const negated = pattern.startsWith("!");
            const glob = (negated ? pattern.slice(1) : pattern)
                .replace(/[.+^${}()|[\]\\]/g, "\\$&")
                .replace(/\*/g, ".*")
                .replace(/\?/g, ".");
            if (!new RegExp(`^${glob}$`, "i").test(name)) continue;
            if (negated) return false;
            matched = true;
        }

        return matched;
    }

    private static offered(
        types: ReadonlySet<string> | undefined,
        allowed: readonly string[] | undefined
    ): ServerHostKeyAlgorithm[] | undefined {
        if (!types && !allowed) return undefined;

        return Object.entries(KnownHosts.ALGORITHMS)
            .filter(([type]) => !types || types.has(type))
            .flatMap(([, algorithms]) => algorithms)
            .filter((algorithm) => !allowed || allowed.includes(algorithm));
    }

    private add(name: string, key: Buffer, first: string): string {
        try {
            mkdirSync(dirname(this.file), { recursive: true, mode: KnownHosts.FOLDER_MODE });
            const text = existsSync(this.file) ? readFileSync(this.file, "utf8") : "";
            const start = text && !text.endsWith("\n") ? "\n" : "";
            appendFileSync(this.file, `${start}${name} ${KnownHosts.typeOf(key)} ${key.toString("base64")}\n`, {
                mode: KnownHosts.FILE_MODE,
            });
            return `${first} was not in ${KnownHosts.shown(this.file)}. Circuit added it.`;
        } catch (error) {
            return `${first} is not in ${KnownHosts.shown(this.file)}, and Circuit could not add it (${(error as Error).message}). Thus the next login cannot check the key.`;
        }
    }

    private static lines(entries: readonly Entry[]): string {
        return [...new Set(entries.map((entry) => `${KnownHosts.shown(entry.file)} line ${entry.line}`))].join(" and ");
    }

    private static removal(entries: readonly Entry[], name: string): string {
        const quoted = name.startsWith("[") ? `'${name}'` : name;
        return [...new Set(entries.map((entry) => entry.file))]
            .map((file) => `\`ssh-keygen -f ${KnownHosts.shown(file)} -R ${quoted}\``)
            .join(" and ");
    }

    private static shown(path: string): string {
        const home = homedir();
        return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
    }

    private static refusal(message: string): Error {
        return Object.assign(new Error(message), { level: KnownHosts.LEVEL });
    }
}
