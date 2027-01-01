import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { AgentProtocol, BaseAgent, Client, createAgent, utils } from "ssh2";
import type {
    AnyAuthMethod,
    ClientChannel,
    ConnectConfig,
    IdentityCallback,
    KeyboardInteractiveAuthMethod,
    ParsedKey,
    SignCallback,
    SigningRequestOptions,
} from "ssh2";
import type { Device } from "../model";
import { KnownHosts } from "./known-hosts";

export type Login = {
    host: string;
    port?: number;
    user: string;
    password: () => string;
    keys?: readonly string[];
    hostKeys?: string[];
};

type Way = { how: string; method: (fail: (error: Error) => void) => AnyAuthMethod; agent?: true };

class AgentTimeout extends Error {}

/** Each signature request has its connection to the agent, thus a timeout can close it. */
class OnlyKeys extends BaseAgent<ParsedKey> {
    constructor(
        private readonly agent: BaseAgent,
        private readonly keys: ParsedKey[]
    ) {
        super();
    }

    getIdentities(callback: IdentityCallback<ParsedKey>): void {
        callback(undefined, this.keys);
    }

    sign(key: ParsedKey, data: Buffer, options: SigningRequestOptions | SignCallback, callback?: SignCallback): void {
        const done = typeof options === "function" ? options : callback;
        let answered = false;
        let cleared: (() => void) | undefined;

        const answer = (error: Error | undefined, signature?: Buffer) => {
            if (answered) return;
            answered = true;
            clearTimeout(waiting);
            clearTimeout(timer);
            cleared?.();
            done?.(error, signature);
        };

        const waiting = setTimeout(
            () => (cleared = Ssh.waiting?.(`Circuit waits for the SSH agent to sign with ${key.comment || key.type}`)),
            Ssh.SLOW_SIGN_MS
        );
        let stream: Duplex | undefined;
        const timer = setTimeout(() => {
            stream?.destroy();
            answer(new Error("the SSH agent did not sign in time"));
        }, Ssh.SIGN_TIMEOUT_MS);

        const signOptions = typeof options === "function" ? {} : options;
        if (!this.agent.getStream)
            return this.agent.sign(key, data, signOptions, (error, signature) => answer(error ?? undefined, signature));

        this.agent.getStream((error, opened) => {
            if (error || !opened) return answer(error ?? new Error("the SSH agent did not reply"));
            stream = opened;

            const protocol = new AgentProtocol(true);
            protocol.on("error", (failed: Error) => answer(failed));
            protocol.pipe(opened).pipe(protocol);
            protocol.sign(key, data, signOptions, (failed, signature) => {
                opened.destroy();
                answer(failed ?? undefined, signature);
            });
        });
    }
}

export class Ssh {
    static readonly PORT = 22;
    static readonly READY_TIMEOUT_MS = 60_000;
    private static readonly AGENT_TIMEOUT_MS = 5000;
    static readonly SIGN_TIMEOUT_MS = 15_000;
    static readonly SLOW_SIGN_MS = 1000;

    static readonly LOGIN_TRIES = 4;

    private static readonly LOGIN_PAUSE_MS = 10_000;
    private static readonly SETTLE_MS = 1500;
    private static readonly BANNER_SETTLE_MS = 400;

    static loginPauseMs = Ssh.LOGIN_PAUSE_MS;

    /** Circuit tries a login again only on a device that is not in this list. */
    static readonly loggedIn = new Set<string>();

    private static readonly REFUSED_LEVEL = "client-authentication";

    /** Some servers sign only with `ssh-rsa`, but accept a newer algorithm in the negotiation. */
    static readonly INCORRECT_SIGNATURE = "signature verification failed";

    private static readonly PASSWORD = "the password";

    private static readonly PASSWORD_PROMPT = /^\s*password(?: for \S+)?\s*:?\s*$/i;

    private static readonly FINAL_LEVELS = new Set([Ssh.REFUSED_LEVEL, "client-timeout", KnownHosts.LEVEL]);

    static report: ((message: string, warning: boolean) => void) | undefined;

    static waiting: ((message: string) => () => void) | undefined;

    private static readonly reported = new Set<string>();

    private static agentDeclined = false;

    static agentPath(): string | undefined {
        return process.env.SSH_AUTH_SOCK || (process.platform === "win32" ? "\\\\.\\pipe\\openssh-ssh-agent" : undefined);
    }

    static keyFolder = (): string => join(homedir(), ".ssh");

    static blob(line: string): string {
        return line.trim().split(/\s+/)[1] ?? "";
    }

    private static agentKeys(agent: BaseAgent, wanted: ReadonlySet<string>): Promise<ParsedKey[]> {
        return new Promise((resolve) => {
            const timer = setTimeout(() => resolve([]), Ssh.AGENT_TIMEOUT_MS);

            agent.getIdentities((error, keys) => {
                clearTimeout(timer);
                if (error || !keys) return resolve([]);

                const parsed = keys.filter((key): key is ParsedKey => typeof key === "object" && "getPublicSSH" in key);
                resolve(parsed.filter((key) => wanted.has(key.getPublicSSH().toString("base64"))));
            });
        });
    }

    private static async ways(login: Login): Promise<Way[]> {
        const username = login.user;
        const wanted = new Set((login.keys ?? []).map((line) => Ssh.blob(line)).filter(Boolean));
        const ways: Way[] = [];

        const path = Ssh.agentPath();
        if (wanted.size && path && !Ssh.agentDeclined) {
            const agent = createAgent(path);
            const keys = await Ssh.agentKeys(agent, wanted);
            if (keys.length) {
                const names = keys.map((key) => key.comment || key.type).join(", ");
                ways.push({
                    how: `the key ${names} from the SSH agent`,
                    method: () => ({ type: "agent", username, agent: new OnlyKeys(agent, keys) }),
                    agent: true,
                });
            }
        }

        for (const name of ["id_ed25519", "id_ecdsa", "id_rsa"]) {
            const file = join(Ssh.keyFolder(), name);
            if (!wanted.size || !existsSync(file) || !existsSync(`${file}.pub`)) continue;
            if (!wanted.has(Ssh.blob(readFileSync(`${file}.pub`, "utf8")))) continue;

            const key = utils.parseKey(readFileSync(file));
            if (key instanceof Error) continue;

            ways.push({ how: `~/.ssh/${name}`, method: () => ({ type: "publickey", username, key }) });
        }

        ways.push({ how: Ssh.PASSWORD, method: () => ({ type: "password", username, password: login.password() }) });
        return ways;
    }

    private static prompted(login: Login): Way {
        let answered = false;

        const prompt =
            (fail: (error: Error) => void): KeyboardInteractiveAuthMethod["prompt"] =>
            (_name, _instructions, _language, prompts, finish) => {
                const asked = prompts.map((each) => JSON.stringify(each.prompt.trim())).join(" and ");
                if (answered)
                    return fail(
                        Ssh.refused(
                            `${login.host} got the password of ${login.user}, and then showed ${asked}. The password is incorrect, or the device wants a second authentication factor, which Circuit cannot give`
                        )
                    );

                const [only] = prompts;
                if (prompts.length !== 1 || only?.echo !== false || !Ssh.PASSWORD_PROMPT.test(only.prompt))
                    return fail(
                        Ssh.refused(
                            `${login.host} showed ${asked} at the login of ${login.user}. Circuit replies only to one password question without echo. Configure the device to show only that question, or give the user ssh_keys`
                        )
                    );

                answered = true;
                finish([login.password()]);
            };

        return {
            how: Ssh.PASSWORD,
            method: (fail) => ({ type: "keyboard-interactive", username: login.user, prompt: prompt(fail) }),
        };
    }

    private static noWayLeft(login: Login, tried: ReadonlySet<string>, offered: ReadonlySet<string>): Error {
        const list = (names: ReadonlySet<string>) => [...names].join(" and ");
        const takes = offered.size ? `The device accepts ${list(offered)}` : "The device gave no login method";
        return Ssh.refused(
            `${login.host} rejected the login of ${login.user} with ${list(tried)}. ${takes}. Check the password and the ssh_keys of the user, and the login methods of the SSH server on the device`
        );
    }

    private static refused(message: string): Error {
        return Object.assign(new Error(message), { level: Ssh.REFUSED_LEVEL });
    }

    private static tell(login: Login, used: Way | undefined, ways: readonly Way[], agentRefused: string): void {
        if (!used || !Ssh.report || !login.keys?.length) return;

        const key = `${login.host}\u0000${used.how}`;
        if (Ssh.reported.has(key)) return;
        Ssh.reported.add(key);

        const offered = ways.filter((way) => way !== used && way.how !== Ssh.PASSWORD).map((way) => way.how);
        if (used.how !== Ssh.PASSWORD) Ssh.report(`Circuit logged in to ${login.host} with ${used.how}.`, false);
        else if (agentRefused)
            Ssh.report(
                `Circuit logged in to ${login.host} with the password, because the SSH agent did not sign with ${offered.join(" and ")} (${agentRefused}). In 1Password, accept the request for the key.`,
                true
            );
        else if (offered.length)
            Ssh.report(
                `Circuit logged in to ${login.host} with the password, because the device rejected ${offered.join(" and ")}. It is possible that the device does not have the key.`,
                true
            );
        else
            Ssh.report(
                `Circuit logged in to ${login.host} with the password. The SSH agent and ~/.ssh on this computer have none of the ssh_keys of the user.`,
                false
            );
    }

    static hostKey(host: string, port: number, allowed?: readonly string[]) {
        const check = KnownHosts.files().check(host, port, allowed, (message) => Ssh.report?.(message, true));
        const options: Pick<ConnectConfig, "hostVerifier" | "algorithms"> = {
            hostVerifier: check.verify,
            ...(check.algorithms ? { algorithms: { serverHostKey: check.algorithms } } : {}),
        };

        return { options, signed: check.signed, explain: check.explain };
    }

    static hostOf(device: Device): string {
        if (!device.connection.host) throw new Error(`${device.name} has no management address. Connect to it through its console`);
        return device.connection.host;
    }

    static async connect(login: Login): Promise<Client> {
        const address = `${login.host}:${login.port ?? Ssh.PORT}`;
        if (Ssh.loggedIn.has(address)) return Ssh.connectOnce(login);

        const client = await Ssh.retrying(() => Ssh.connectOnce(login));
        Ssh.loggedIn.add(address);
        return client;
    }

    private static async connectOnce(login: Login): Promise<Client> {
        const ways = await Ssh.ways(login);

        try {
            return await Ssh.attempt(login, ways);
        } catch (error) {
            const rest = ways.filter((way) => !way.agent);
            if (!(error instanceof AgentTimeout) || rest.length === ways.length) throw error;
            return Ssh.attempt(login, rest, error.message);
        }
    }

    static async retrying<T>(login: () => Promise<T>): Promise<T> {
        for (let tried = 1; ; tried++) {
            try {
                return await login();
            } catch (error) {
                const level = (error as { level?: string }).level;
                if (level && Ssh.FINAL_LEVELS.has(level)) throw error;
                if ((error as Error).message.includes(Ssh.INCORRECT_SIGNATURE)) throw error;
                if (tried >= Ssh.LOGIN_TRIES) throw new Error(`${(error as Error).message}, on all ${tried} tries`, { cause: error });

                const cleared = Ssh.waiting?.(`The login stopped (${(error as Error).message}). Circuit tries again`);
                await new Promise((done) => setTimeout(done, Ssh.loginPauseMs));
                cleared?.();
            }
        }
    }

    private static attempt(login: Login, ways: readonly Way[], refusedBefore = ""): Promise<Client> {
        let agentRefused = refusedBefore;
        return new Promise((resolve, reject) => {
            const port = login.port ?? Ssh.PORT;
            const hostKey = Ssh.hostKey(login.host, port, login.hostKeys);
            const client = new Client();
            const left = [...ways];
            const tried = new Set<string>();
            const offered = new Set<string>();
            let used: Way | undefined;
            let prompted = false;
            let ready = false;

            const fail = (error: Error) => {
                reject(error);
                client.end();
            };

            const next = (partial: boolean): Way | undefined => {
                const promptsOnly = offered.has("keyboard-interactive") && !offered.has("password");
                const way = left.shift();
                if (way && (way.how !== Ssh.PASSWORD || !promptsOnly)) return way;

                const second = partial && used?.how === Ssh.PASSWORD;
                if (!promptsOnly || second || prompted) return undefined;
                prompted = true;
                return Ssh.prompted(login);
            };

            client
                .on("handshake", hostKey.signed)
                .on("ready", () => {
                    ready = true;
                    Ssh.tell(login, used, ways, agentRefused);
                    resolve(client);
                })
                .on("error", (error: Error & { level?: string }) => {
                    if (error.level !== "agent") return reject(hostKey.explain(error));
                    agentRefused = error.message;
                    Ssh.agentDeclined = true;
                })
                .on("close", () => {
                    if (ready) return;
                    if (agentRefused) reject(new AgentTimeout(agentRefused));
                    else reject(new Error(`${login.host} closed the connection before Circuit logged in`));
                })
                .connect({
                    host: login.host,
                    port,
                    username: login.user,
                    readyTimeout: Ssh.READY_TIMEOUT_MS,
                    ...hostKey.options,
                    authHandler: (methods: string[] | null, partial: boolean | null, done) => {
                        for (const method of methods ?? []) offered.add(method);

                        used = next(partial ?? false);
                        if (!used) return fail(Ssh.noWayLeft(login, tried, offered));
                        tried.add(used.how);
                        done(used.method(fail));
                    },
                });
        });
    }

    static exec(client: Client, command: string, timeout = 120_000): Promise<string> {
        return new Promise((resolve, reject) => {
            client.exec(command, (error, stream) => {
                if (error) return reject(error);

                let output = "";
                const append = (chunk: Buffer) => (output += chunk.toString("utf8"));
                const timer = setTimeout(() => resolve(output.trim()), timeout);

                stream.on("data", append);
                stream.stderr.on("data", append);

                stream.on("close", () => {
                    clearTimeout(timer);
                    resolve(output.trim());
                });
            });
        });
    }

    static shell(client: Client, columns = 200, rows = 1000): Promise<ClientChannel> {
        return new Promise((resolve, reject) => {
            client.shell({ cols: columns, rows }, (error, channel) => (error ? reject(error) : resolve(channel)));
        });
    }

    static readUntil(
        channel: ClientChannel,
        done: (output: string) => boolean,
        timeout: number,
        settle = Ssh.BANNER_SETTLE_MS
    ): Promise<string> {
        return new Promise((resolve) => {
            let output = "";
            let finished = false;

            const finish = () => {
                if (finished) return;

                finished = true;
                clearTimeout(giveUp);
                channel.removeListener("data", onData);
                resolve(output);
            };

            const onData = (chunk: Buffer) => {
                output += chunk.toString("utf8");
                if (done(output)) setTimeout(finish, settle);
            };

            channel.on("data", onData);
            const giveUp = setTimeout(finish, timeout);
        });
    }

    static send(channel: ClientChannel, line: string, timeout = 20_000, settle = Ssh.SETTLE_MS): Promise<string> {
        channel.write(`${line}\n`);

        return new Promise((resolve) => {
            let output = "";
            let timer: ReturnType<typeof setTimeout>;

            const finish = () => {
                channel.removeListener("data", onData);
                resolve(output);
            };

            const onData = (chunk: Buffer) => {
                output += chunk.toString("utf8");
                clearTimeout(timer);
                timer = setTimeout(finish, settle);
            };

            channel.on("data", onData);
            timer = setTimeout(finish, timeout);
        });
    }

    static download(client: Client, path: string): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            client.sftp((error, sftp) => {
                if (error) return reject(error);

                sftp.readFile(path, (readError, content) => {
                    sftp.end();

                    if (readError) reject(readError);
                    else resolve(content);
                });
            });
        });
    }

    static upload(client: Client, path: string, content: string | Buffer): Promise<void> {
        return new Promise((resolve, reject) => {
            client.sftp((error, sftp) => {
                if (error) return reject(error);

                sftp.writeFile(path, content, (writeError) => {
                    sftp.end();

                    if (writeError) reject(writeError);
                    else resolve();
                });
            });
        });
    }
}
