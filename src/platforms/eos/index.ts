// Arista EOS. An apply replaces the whole configuration in a configuration session: the session starts from the factory default (`rollback clean-config`), takes the render, and commits with `commit timer`. EOS rolls it back unless a fresh login confirms it. So the device ends up running exactly the render, and a change that locks Circuit out undoes itself.

import { encrypt } from "unixcrypt";
import type { ClientChannel } from "ssh2";
import { Secrets } from "../../core/secrets";
import type { Device } from "../../model";
import { ConsoleShell, SerialConsole } from "../../transport/console";
import type { ConsoleDialect } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import { Platform } from "../platform";
import type {
    ApplyOptions,
    BgpLogLine,
    BgpSession,
    HealthCheck,
    HealthOptions,
    OsSupport,
    Plan,
    ReadOptions,
    ReadSession,
    Tool,
} from "../platform";
import { BgpHealth } from "../bgp-health";
import { EosNames } from "./names";
import { EosPlan } from "./plan";
import { EosRender } from "./render";
import { EosTools } from "./tools";
import { EosUnsupported } from "./unsupported";

/** A login to the CLI. `fresh` logs in again, as a new SSH connection or a new login on the console, and returns the new login. */
type Session = { shell: ConsoleShell; channel: ClientChannel; close: () => void; fresh: () => Promise<Session> };

export class Eos extends Platform {
    static readonly CONSOLE: ConsoleDialect = {
        login: /login:\s*$/,
        password: /Password:\s*$/,
        prompt: /(^|\n)[\w.-]+(\([^)\n]*\))?[>#] ?$/,
        logout: "exit",
        // Any configuration mode: `end` leaves it for the privileged prompt.
        others: [[/(^|\n)[\w.-]+\(config[^)\n]*\)# ?$/, "end\n"]],
    };

    /** How the CLI says no: `% Invalid input`, `% Incomplete command`, `% Ambiguous command`, `% Subnet ... overlaps ...`. A line starting with `!` is only a warning. */
    private static readonly REFUSED = /^% .*/m;

    /** The release the adapter renders for, as `show version` prints it. */
    private static readonly RELEASE = "4.29";

    /** Commands that only read: `show`, with filters that only print, never `| redirect`, `| append`, or `| tee`, which write files. A `?` opens the CLI's help, so a line with one is refused. */
    private static readonly READS = /^show\s[^?|>]*(\|\s*(include|exclude|begin|section|json|no-more)\b[^?|>]*)*$/;

    /** Lines inside a session apply only once committed. A session left pending is dropped when the switch restarts. */
    private static readonly SESSION_PREFIX = "circuit-";

    /** A secret's marker on a user's line or the enable password, which the switch takes as a SHA-512 crypt hash so the password never crosses the wire. */
    private static readonly USER_SECRET = /((?:secret|enable password) sha512 )<secret:([A-Za-z0-9_./:-]+)>/;

    /** What a secret sent as text may not hold: a `?` opens the CLI's help and a line break ends the line, and both change the value without an error. */
    private static readonly UNSENDABLE = /[?\r\n]/;

    /** A secret's type, as EOS prints it before the secret: in clear, a type 5 or SHA-512 hash, a type 7 cipher, or an AES cipher. */
    private static readonly TYPE = "(?: (?:0|5|7|8a|sha512))?";

    /**
     * The lines that hold a secret, each with the secret after its first group: a password's hash, a key in clear or as a cipher, and an SNMP community. Only these lines are touched, so a description, a banner, or an SNMP location that says "password" or "key" stays as it is. A user's public key, `ssh-key`, stays too.
     */
    private static readonly SECRETS: readonly RegExp[] = [
        new RegExp(`^(username \\S+ (?!ssh-key )(?:\\S+ )*?secret${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^(enable (?:password|secret)${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^(aaa root secret${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^((?:tacacs|radius)-server (?:\\S+ )*?key${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^(ntp authentication-key \\d+ \\S+${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^( *ip ospf message-digest-key \\d+ md5${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^( *ip ospf authentication-key${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^( *(?:isis )?authentication key${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^( *neighbor \\S+ password${Eos.TYPE}) \\S+`, "gm"),
        new RegExp(`^( *vrrp \\d+ peer authentication (?:text|ietf-md5 key-string)${Eos.TYPE}) \\S+`, "gm"),
        /^(snmp-server community) \S+/gm,
        /^(snmp-server host \S+(?: vrf \S+)? version 2c) \S+/gm,
    ];

    /** A secret sent as one word, an SNMP community or a server's key, may hold no space. */
    private static readonly ONE_WORD = /^(snmp-server (community|host) |(tacacs|radius)-server host )/;

    /** What `show ip route summary` says of the routing model that runs, which changes only at a reload. */
    private static readonly OPERATING_MODEL = /Operating routing protocol model: (\S+)/;

    private static readonly MINUTES_PER_HOUR = 60;

    private static readonly LOGIN_TIMEOUT_MS = 30_000;
    private static readonly COMMAND_TIMEOUT_MS = 30_000;
    private static readonly DUMP_TIMEOUT_MS = 180_000;
    private static readonly COMMIT_TIMEOUT_MS = 120_000;
    /** How long the console keeps quiet after a banner's line, which gets no prompt. */
    private static readonly BANNER_QUIET_MS = 300;

    /** How much of the device's answer an error shows. */
    private static readonly ANSWER_CHARS = 300;

    override readonly name = "eos";

    override readonly os: OsSupport = {
        name: "Arista EOS",
        versions: Eos.RELEASE,
        testedOn: "DCS-7060CX-32S, EOS 4.29.7M",
        checked: true,
    };

    override readonly extension = ".cfg";

    /** Built from Arista's documentation: no peer was at hand to prove a session's state, its route limit, the log, or `clear`. */
    override readonly experimentalTools: readonly Tool[] = ["bgp", "health"];

    override readonly console = Eos.CONSOLE;

    override unsupported(device: Device): string[] {
        return EosUnsupported.of(device);
    }

    override render(device: Device): string {
        return EosRender.of(device);
    }

    override async read(device: Device, _network: readonly Device[], options: ReadOptions = {}): Promise<string> {
        const session = await Eos.open(device, options);

        try {
            const dump = await session.shell.run("show running-config", Eos.DUMP_TIMEOUT_MS);
            if (!/^end$/m.test(dump)) throw new Error(`${device.name} returned an incomplete configuration`);

            // The header names the command, the device, and its image: comments, not configuration.
            const body = dump
                .replace(/\r/g, "")
                .split("\n")
                .filter((line) => !/^! (Command|device|boot system):?/.test(line) && line !== "end");
            return `${Eos.hideKeys(body.join("\n").trim())}\n`;
        } finally {
            session.close();
        }
    }

    override scrubOutput(text: string): string {
        return Eos.hideKeys(text);
    }

    /** What the switch prints of a secret: a password's hash, a key or password in clear or as a cipher, an SNMP community, and an SNMPv3 user's keys. */
    private static hideKeys(text: string): string {
        return Eos.SECRETS.reduce((hidden, pattern) => hidden.replace(pattern, "$1 <redacted>"), text).replace(
            /^snmp-server user .*$/gm,
            (line) => line.replace(/\b(auth|priv) (\S+) \S+/g, "$1 $2 <redacted>")
        );
    }

    override plan(desired: string, current: string, options: Pick<ApplyOptions, "secrets">): Plan {
        return EosPlan.of(desired, current, options);
    }

    override async apply(device: Device, _network: readonly Device[], plan: Plan, options: ApplyOptions): Promise<void> {
        const config = EosPlan.configOf(plan);
        if (!config) return;

        // Every secret is filled in before anything is sent, so one that can't be sent stops the apply before it starts.
        const lines = config.map(Eos.fill);
        const name = `${Eos.SESSION_PREFIX}${Date.now()}`;
        let session = await Eos.open(device, options);

        // Each line's answer ends at the prompt: an answer is a line or two, so no quiet is waited for.
        let shell = new ConsoleShell(session.channel, Eos.CONSOLE);

        try {
            await Eos.checkModel(device, shell);
        } catch (error) {
            session.close();
            throw error;
        }

        try {
            await Eos.configure(session.channel, shell, name, lines);
            await Eos.expectAccepted(shell, `commit timer ${Eos.timer(options.rollback)}`, Eos.COMMIT_TIMEOUT_MS);
        } catch (error) {
            await shell.run("abort", Eos.COMMAND_TIMEOUT_MS).catch(() => undefined);
            session.close();
            throw error;
        }

        session = await session.fresh().catch((error: unknown) => {
            session.close();
            throw new Error(
                `committed for ${options.rollback} minute(s), but a fresh login failed, so EOS rolls it back then: ${error instanceof Error ? error.message : String(error)}`
            );
        });

        try {
            shell = new ConsoleShell(session.channel, Eos.CONSOLE);
            await Eos.expectAccepted(shell, `configure session ${name} commit`, Eos.COMMIT_TIMEOUT_MS);
            const written = await shell.run("write memory", Eos.COMMIT_TIMEOUT_MS);
            if (!/Copy completed successfully/.test(written))
                throw new Error(`confirmed, but not written to the startup configuration: ${written.trim().slice(0, Eos.ANSWER_CHARS)}`);
        } finally {
            session.close();
        }

        console.log("  applied, logged in again, confirmed, written");
    }

    /** The render is written for the multi-agent routing model, and a switch takes another model only at its next reload, so an apply waits for that. */
    private static async checkModel(device: Device, shell: ConsoleShell): Promise<void> {
        const summary = await shell.run("show ip route summary", Eos.COMMAND_TIMEOUT_MS);
        const model = Eos.OPERATING_MODEL.exec(summary)?.[1];
        if (model !== EosRender.ROUTING_MODEL)
            throw new Error(
                `${device.name} runs the ${model ?? "unknown"} routing model, and Circuit writes for ${EosRender.ROUTING_MODEL}: configure \`service routing protocols model ${EosRender.ROUTING_MODEL}\`, run \`write memory\`, reload the switch, and apply again`
            );
    }

    /** Enters a session that starts from the factory default and sends the configuration into it. A block's lines are indented, and a line followed by deeper ones opens a block. Each block is left before a line at a shallower level, so no line lands in the block above it. */
    private static async configure(channel: ClientChannel, shell: ConsoleShell, name: string, lines: readonly string[]): Promise<void> {
        const write = (line: string) => SerialConsole.listen(channel, `${line}\n`, Eos.BANNER_QUIET_MS, Eos.COMMAND_TIMEOUT_MS);
        await Eos.expectAccepted(shell, `configure session ${name}`);
        await Eos.expectAccepted(shell, "rollback clean-config");

        const levelOf = (line: string) => (line.length - line.trimStart().length) / EosNames.INDENT.length;
        let depth = 0;
        let banner = false;

        for (const [index, raw] of lines.entries()) {
            // A banner's text gets no prompt until the line that ends it.
            if (banner) {
                banner = raw !== EosRender.BANNER_END;
                if (banner) await write(raw);
                else await Eos.expectAccepted(shell, raw);
                continue;
            }

            const level = levelOf(raw);
            for (; depth > level; depth--) await Eos.expectAccepted(shell, "exit");

            const line = raw.trim();
            if (line === "banner login") {
                banner = true;
                await write(line);
                continue;
            }

            await Eos.expectAccepted(shell, line);
            const next = lines[index + 1];
            depth = next !== undefined && levelOf(next) > level ? level + 1 : level;
        }
    }

    /** Runs a line, and throws with the device's answer when the CLI refuses it. The secret a line holds never reaches the error. */
    private static async expectAccepted(shell: ConsoleShell, line: string, timeout = Eos.COMMAND_TIMEOUT_MS): Promise<void> {
        const answer = await shell.run(line, timeout);
        const refusal = Eos.REFUSED.exec(answer);
        if (refusal) throw new Error(`${Eos.hideKeys(Secrets.scrub(line))}\n    device said: ${refusal[0].slice(0, Eos.ANSWER_CHARS)}`);
    }

    /** A line with its secrets: a user's password as its SHA-512 crypt hash, any other secret as text it can hold. */
    private static fill(line: string): string {
        // A replacer function, as a hash holds `$` and digits that a replacement string would take for its groups.
        if (Eos.USER_SECRET.test(line))
            return line.replace(
                Eos.USER_SECRET,
                (_, keyword: string, reference: string) => `${keyword}${encrypt(Secrets.valueOf(reference))}`
            );

        return line.replace(Secrets.MARKER, (_, reference: string) => {
            const value = Secrets.valueOf(reference);
            if (Eos.UNSENDABLE.test(value) || (Eos.ONE_WORD.test(line.trim()) && /\s/.test(value)))
                throw new Error(
                    `the secret ${reference} holds a character the EOS CLI can't take there: a ? or a line break, or a space in an SNMP community or a server's key`
                );
            return value;
        });
    }

    /** Minutes as `commit timer` takes them: `hh:mm:00`. */
    private static timer(minutes: number): string {
        const pad = (value: number) => String(value).padStart(2, "0");
        return `${pad(Math.floor(minutes / Eos.MINUTES_PER_HOUR))}:${pad(minutes % Eos.MINUTES_PER_HOUR)}:00`;
    }

    override readOnly(command: string): boolean {
        return Eos.READS.test(command);
    }

    override async session(device: Device, options: ReadOptions = {}): Promise<ReadSession> {
        const session = await Eos.open(device, options);
        return { run: (command, timeout) => session.shell.run(command, timeout), close: session.close };
    }

    override bgpSessions(device: Device, session: ReadSession): Promise<BgpSession[]> {
        return EosTools.bgpSessions(device, session);
    }

    override bgpLog(session: ReadSession, minutes: number): Promise<BgpLogLine[]> {
        return EosTools.bgpLog(session, minutes);
    }

    override bgpClearLimit(session: ReadSession, sessions: readonly BgpSession[]): Promise<void> {
        return EosTools.bgpClearLimit(session, sessions);
    }

    /** Each BGP session established before the apply must be established again. */
    override health(device: Device, _plan: Plan, options: HealthOptions = {}): Promise<HealthCheck> {
        return BgpHealth.check(this, device, options);
    }

    /** Logs in, moves to the privileged prompt, turns paging and wrapping off, and refuses a device that doesn't run EOS at the release the adapter renders for. */
    private static async open(device: Device, options: ReadOptions = {}): Promise<Session> {
        const session = options.console ? await Eos.openConsole(device) : await Eos.openSsh(device);

        try {
            await Eos.prepare(session, device);
            const version = await session.shell.run("show version", Eos.COMMAND_TIMEOUT_MS);
            const release = /Software image version: (\d+\.\d+)\.\S+/.exec(version);
            if (!release) throw new Error(`${device.name} did not answer as EOS`);
            if (release[1] !== Eos.RELEASE)
                throw new Error(`${device.name} runs EOS ${release[1]}; this adapter renders for EOS ${Eos.RELEASE}`);
        } catch (error) {
            session.close();
            throw error;
        }

        return session;
    }

    /** A login starts at the unprivileged prompt unless AAA authorizes the user's privilege, so `enable` moves it on, with the enable password when the switch asks. A terminal 80 columns wide wraps a long line's echo with a space in it, so wrapping is turned off. */
    private static async prepare(session: Session, device: Device): Promise<void> {
        const prompts = [Eos.CONSOLE.prompt, Eos.CONSOLE.password];
        const asked = await SerialConsole.expect(session.channel, "enable\n", prompts, Eos.COMMAND_TIMEOUT_MS);
        if (asked.index === 1) {
            const password = device.management?.privilege_password;
            if (!password) throw new Error(`${device.name} asks for an enable password: write management.privilege_password`);
            const answer = await SerialConsole.expect(session.channel, `${Secrets.reveal(password)}\n`, prompts, Eos.COMMAND_TIMEOUT_MS);
            // The switch keeps only the password's hash, so Circuit has no other value to answer with.
            if (!/#\s*$/.test(answer.text))
                throw new Error(
                    `${device.name} refused management.privilege_password at enable. Circuit answers enable with the config's password, so it can't change it on EOS: set the new one on the switch by hand, with enable password in configure, then plan again`
                );
        }

        for (const command of ["terminal length 0", "terminal width 32767"]) await session.shell.run(command, Eos.COMMAND_TIMEOUT_MS);
    }

    private static async openSsh(device: Device): Promise<Session> {
        const { port, user, password, keys } = Secrets.loginOf(device);
        const client = await Ssh.connect({ host: Ssh.hostOf(device), port, user, password, keys });
        const channel = await Ssh.shell(client);
        const close = () => {
            channel.end();
            client.end();
        };

        const banner = await Ssh.readUntil(channel, (text) => Eos.CONSOLE.prompt.test(text.replace(/\r/g, "")), Eos.LOGIN_TIMEOUT_MS);
        if (!Eos.CONSOLE.prompt.test(banner.replace(/\r/g, ""))) {
            close();
            throw new Error(`${device.name} did not answer as EOS`);
        }

        return {
            shell: new ConsoleShell(channel, Eos.CONSOLE, ConsoleShell.SETTLE),
            channel,
            close,
            fresh: async () => {
                close();
                return Ssh.retrying(() => Eos.open(device));
            },
        };
    }

    private static async openConsole(device: Device): Promise<Session> {
        const { console, user, password } = SerialConsole.of(device);
        const opened = await SerialConsole.open(console);
        const login = () => SerialConsole.login(opened.channel, Eos.CONSOLE, user, password, console.password_only);

        try {
            await login();
        } catch (error) {
            void opened.close();
            throw error;
        }

        const session: Session = {
            shell: new ConsoleShell(opened.channel, Eos.CONSOLE, ConsoleShell.SETTLE),
            channel: opened.channel,
            close: () => {
                opened.channel.write(`${Eos.CONSOLE.logout}\n`);
                void opened.close();
            },
            // Logging in again on the console logs the session out first, then proves the login still works.
            fresh: async () => {
                await login();
                await Eos.prepare(session, device);
                return session;
            },
        };

        return session;
    }
}
