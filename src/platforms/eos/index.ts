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
import { EosLearn } from "./learn";
import { EosIgp } from "./igp";
import { EosNames } from "./names";
import { EosPlan } from "./plan";
import { EosRender } from "./render";
import { EosTools } from "./tools";
import { EosUnsupported } from "./unsupported";

type Session = { shell: ConsoleShell; channel: ClientChannel; close: () => void; fresh: () => Promise<Session> };

export class Eos extends Platform {
    static readonly CONSOLE: ConsoleDialect = {
        login: /login:\s*$/,
        password: /Password:\s*$/,
        prompt: /(^|\n)[\w.-]+(\([^)\n]*\))?[>#] ?$/,
        logout: "exit",
        others: [[/(^|\n)[\w.-]+\(config[^)\n]*\)# ?$/, "end\n"]],
    };

    private static readonly REFUSED = /^% .*/m;

    private static readonly RELEASE = "4.29";

    private static readonly READS = /^show\s[^?|>]*(\|\s*(include|exclude|begin|section|json|no-more)\b[^?|>]*)*$/;

    private static readonly SESSION_PREFIX = "circuit-";

    private static readonly USER_SECRET = /((?:secret|enable password) sha512 )<secret:([A-Za-z0-9_./:-]+)>/;

    private static readonly UNSENDABLE = /[?\r\n]/;

    private static readonly SECRET_TYPE = "(?: (?:0|5|7|8a|sha512))?";

    private static readonly SECRETS: readonly RegExp[] = [
        new RegExp(`^(username \\S+ (?!ssh-key )(?:\\S+ )*?secret${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^(enable (?:password|secret)${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^(aaa root secret${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^((?:tacacs|radius)-server (?:\\S+ )*?key${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^(ntp authentication-key \\d+ \\S+${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^( *ip ospf message-digest-key \\d+ md5${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^( *ip ospf authentication-key${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^( *(?:isis )?authentication key${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^( *neighbor \\S+ password${Eos.SECRET_TYPE}) \\S+`, "gm"),
        new RegExp(`^( *vrrp \\d+ peer authentication (?:text|ietf-md5 key-string)${Eos.SECRET_TYPE}) \\S+`, "gm"),
        /^(service unsupported-transceiver) \S.*$/gm,
        /^(snmp-server community) \S+/gm,
        /^(snmp-server host \S+(?: vrf \S+)? version 2c) \S+/gm,
    ];

    private static readonly ONE_WORD = /^(snmp-server (community|host) |(tacacs|radius)-server host |service unsupported-transceiver )/;

    private static readonly OPERATING_MODEL = /Operating routing protocol model: (\S+)/;

    private static readonly MINUTES_PER_HOUR = 60;

    private static readonly LOGIN_TIMEOUT_MS = 30_000;
    private static readonly COMMAND_TIMEOUT_MS = 30_000;
    private static readonly DUMP_TIMEOUT_MS = 180_000;
    private static readonly COMMIT_TIMEOUT_MS = 120_000;
    private static readonly BANNER_QUIET_MS = 300;

    private static readonly ANSWER_CHARS = 300;

    override readonly name = "eos";

    override readonly os: OsSupport = {
        name: "Arista EOS",
        versions: Eos.RELEASE,
        testedOn: "DCS-7060CX-32S, EOS 4.29.7M",
        checked: true,
    };

    override readonly extension = ".cfg";

    override readonly experimentalTools: readonly Tool[] = ["bgp", "health"];

    override readonly console = Eos.CONSOLE;
    override readonly hardware = EosLearn.READER;

    override unsupported(device: Device): string[] {
        return EosUnsupported.of(device);
    }

    override experimental(device: Device): string[] {
        return [...EosIgp.experimental(device), ...(EosNames.runsWithoutStp(device) ? ["switching without switching.stp"] : [])];
    }

    override render(device: Device): string {
        return EosRender.of(device);
    }

    override async read(device: Device, _network: readonly Device[], options: ReadOptions = {}): Promise<string> {
        const session = await Eos.open(device, options);

        try {
            const dump = await session.shell.run("show running-config", Eos.DUMP_TIMEOUT_MS);
            if (!/^end$/m.test(dump)) throw new Error(`${device.name} did not give the full configuration.`);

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

        const lines = config.map(Eos.fill);
        const name = `${Eos.SESSION_PREFIX}${Date.now()}`;
        let session = await Eos.open(device, options);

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
                `The switch committed for ${options.rollback} minute(s), but a new login failed. EOS then restores the previous configuration: ${error instanceof Error ? error.message : String(error)}`
            );
        });

        try {
            shell = new ConsoleShell(session.channel, Eos.CONSOLE);
            await Eos.expectAccepted(shell, `configure session ${name} commit`, Eos.COMMIT_TIMEOUT_MS);
            const written = await shell.run("write memory", Eos.COMMIT_TIMEOUT_MS);
            if (!/Copy completed successfully/.test(written))
                throw new Error(
                    `The commit is permanent, but the switch did not write it to \`startup-config\`: ${written.trim().slice(0, Eos.ANSWER_CHARS)}`
                );
        } finally {
            session.close();
        }

        console.log("  Circuit logged in again, confirmed the commit, and wrote the startup-config.");
    }

    private static async checkModel(device: Device, shell: ConsoleShell): Promise<void> {
        const summary = await shell.run("show ip route summary", Eos.COMMAND_TIMEOUT_MS);
        const model = Eos.OPERATING_MODEL.exec(summary)?.[1];
        if (model !== EosRender.ROUTING_MODEL)
            throw new Error(
                `${device.name} runs the ${model ?? "unknown"} routing model, but Circuit needs ${EosRender.ROUTING_MODEL}. Configure \`service routing protocols model ${EosRender.ROUTING_MODEL}\`, run \`write memory\`, and reload the switch. Then apply again.`
            );
    }

    private static async configure(channel: ClientChannel, shell: ConsoleShell, name: string, lines: readonly string[]): Promise<void> {
        const write = (line: string) => SerialConsole.listen(channel, `${line}\n`, Eos.BANNER_QUIET_MS, Eos.COMMAND_TIMEOUT_MS);
        await Eos.expectAccepted(shell, `configure session ${name}`);
        await Eos.expectAccepted(shell, "rollback clean-config");

        const levelOf = (line: string) => (line.length - line.trimStart().length) / EosNames.INDENT.length;
        let depth = 0;
        let banner = false;

        for (const [index, raw] of lines.entries()) {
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

    private static async expectAccepted(shell: ConsoleShell, line: string, timeout = Eos.COMMAND_TIMEOUT_MS): Promise<void> {
        const answer = await shell.run(line, timeout);
        const refusal = Eos.REFUSED.exec(answer);
        if (refusal)
            throw new Error(`${Eos.hideKeys(Secrets.scrub(line))}\n    The device replied: ${refusal[0].slice(0, Eos.ANSWER_CHARS)}`);
    }

    private static fill(line: string): string {
        if (Eos.USER_SECRET.test(line))
            return line.replace(
                Eos.USER_SECRET,
                (_, keyword: string, reference: string) => `${keyword}${encrypt(Secrets.valueOf(reference))}`
            );

        return line.replace(Secrets.MARKER, (_, reference: string) => {
            const value = Secrets.valueOf(reference);
            if (Eos.UNSENDABLE.test(value) || (Eos.ONE_WORD.test(line.trim()) && /\s/.test(value)))
                throw new Error(
                    `The secret ${reference} contains a character that the EOS CLI cannot accept there. Such a character is a ?, or a line break. In an SNMP community, a server key, or a transceiver license, it is also a space.`
                );
            return value;
        });
    }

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

    override health(device: Device, _plan: Plan, options: HealthOptions = {}): Promise<HealthCheck> {
        return BgpHealth.check(this, device, options);
    }

    private static async open(device: Device, options: ReadOptions = {}): Promise<Session> {
        const session = options.console ? await Eos.openConsole(device) : await Eos.openSsh(device);

        try {
            await Eos.prepare(session, device);
            const version = await session.shell.run("show version", Eos.COMMAND_TIMEOUT_MS);
            const release = /Software image version: (\d+\.\d+)\.\S+/.exec(version);
            if (!release) throw new Error(`${device.name} did not answer as EOS.`);
            if (release[1] !== Eos.RELEASE)
                throw new Error(`${device.name} runs EOS ${release[1]}, but this adapter renders for EOS ${Eos.RELEASE}.`);
        } catch (error) {
            session.close();
            throw error;
        }

        return session;
    }

    private static async prepare(session: Session, device: Device): Promise<void> {
        const prompts = [Eos.CONSOLE.prompt, Eos.CONSOLE.password];
        const asked = await SerialConsole.expect(session.channel, "enable\n", prompts, Eos.COMMAND_TIMEOUT_MS);
        if (asked.index === 1) {
            const password = device.management?.privilege_password;
            if (!password) throw new Error(`${device.name} needs an enable password. Write management.privilege_password.`);
            const answer = await SerialConsole.expect(session.channel, `${Secrets.reveal(password)}\n`, prompts, Eos.COMMAND_TIMEOUT_MS);
            if (!/#\s*$/.test(answer.text))
                throw new Error(
                    `${device.name} rejected management.privilege_password at enable. Circuit answers enable with the password in the config, thus it cannot change the password on EOS. Set the new password on the switch with enable password in configure. Then plan again.`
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
            throw new Error(`${device.name} did not answer as EOS.`);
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
            fresh: async () => {
                await login();
                await Eos.prepare(session, device);
                return session;
            },
        };

        return session;
    }
}
