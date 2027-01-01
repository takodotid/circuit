import type { Adapter, RenderTools } from "../config/adapter";
import { spell } from "../config/models";
import { Secrets } from "../core/secrets";
import type { Device, Finding } from "../model";
import { CliSession } from "../transport/cli-session";
import { ConsoleShell, SerialConsole } from "../transport/console";
import type { ConsoleDialect } from "../transport/console";
import { Ssh } from "../transport/ssh";
import { AdapterPlan } from "./adapter-plan";
import { DeviceReads } from "./device-reads";
import { Platform } from "./platform";
import type { ApplyOptions, OsSupport, Plan, ReadOptions, ReadSession, SessionOptions } from "./platform";

/** A platform from an `adapter()` of the project. */
export class ProjectPlatform extends Platform {
    private static readonly COMMAND_TIMEOUT_MS = 30_000;
    private static readonly READ_TIMEOUT_MS = 180_000;
    private static readonly SAVE_TIMEOUT_MS = 120_000;
    private static readonly APPLY_SETTLE_MS = 50;
    private static readonly APPLY_CONSOLE_SETTLE_MS = 300;
    private static readonly MINUTE_MS = 60_000;
    private static readonly ANSWER_CHARS = 300;
    private static readonly ENABLE_PASSWORD = "management.privilege_password";
    private static readonly NEVER = /$^/;
    private static readonly UNSAFE = /[;>?\r\n]/;
    private static readonly UNSENDABLE = /[?\p{Cc}]/u;

    override readonly name: string;
    override readonly os: OsSupport;
    override readonly extension = ".cfg";
    override readonly console: ConsoleDialect | undefined;

    private readonly lines: AdapterPlan;
    private readonly dialect: ConsoleDialect;

    constructor(private readonly adapter: Adapter) {
        super();
        this.name = adapter.name;
        this.os = { name: adapter.os, versions: "", testedOn: "", checked: false };
        this.lines = new AdapterPlan(adapter.name, adapter.plan, adapter.secrets);
        const { prompt, console } = adapter.cli;
        this.console = console && { ...console, prompt };
        this.dialect = this.console ?? { login: ProjectPlatform.NEVER, password: ProjectPlatform.NEVER, prompt, logout: "exit" };
    }

    private static tools(device: Device): RenderTools {
        return {
            portName: (port) => spell(device.platform, device.model, port),
            secretText: (secret) => Secrets.marker(secret),
        };
    }

    override render(device: Device): string {
        const config: unknown = this.adapter.render(device, ProjectPlatform.tools(device));
        if (typeof config !== "string") throw new Error("render must give the config as text. Join its lines with a line break.");
        return config.endsWith("\n") ? config : `${config}\n`;
    }

    override unsupported(device: Device): string[] {
        const reads = new DeviceReads(device);
        try {
            this.render(reads.device);
        } catch {
            return [];
        }
        return reads.unread().filter((path) => path !== ProjectPlatform.ENABLE_PASSWORD || !this.adapter.cli.enable);
    }

    override checks(device: Device): Finding[] {
        const error = (message: string): Finding => ({
            level: "error",
            device: device.name,
            message: `the adapter ${this.name}: ${message}`,
        });

        let config: string;
        try {
            config = this.render(device);
        } catch (error_) {
            return [error(`render stopped: ${ProjectPlatform.textOf(error_)}`)];
        }

        return config
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.includes("<secret:") && AdapterPlan.withoutSecret(line, this.adapter.secrets, "").includes("<secret:"))
            .map((line) =>
                error(`no pattern in secrets finds the secret of this line: ${line}. Add the text before the secret to secrets.`)
            );
    }

    override plan(desired: string, current: string, options: ApplyOptions): Plan {
        return this.lines.of(desired, current, options);
    }

    override readOnly(command: string): boolean {
        return !ProjectPlatform.UNSAFE.test(command) && this.adapter.cli.read_only.test(command);
    }

    override scrubOutput(text: string): string {
        return text
            .split("\n")
            .map((line) => {
                const start = line.length - line.trimStart().length;
                return line.slice(0, start) + AdapterPlan.withoutSecret(line.slice(start), this.adapter.secrets, AdapterPlan.REDACTED);
            })
            .join("\n");
    }

    override async read(device: Device, _network?: readonly Device[], options: ReadOptions = {}): Promise<string> {
        const session = await this.open(device, options);
        try {
            return this.fromFile(await this.accepted(session, this.adapter.read, ProjectPlatform.READ_TIMEOUT_MS));
        } finally {
            await session.close();
        }
    }

    override fromFile(text: string): string {
        return `${this.scrubOutput(text.replaceAll("\r\n", "\n")).trim()}\n`;
    }

    override session(device: Device, options: SessionOptions = {}): Promise<ReadSession> {
        return this.open(device, options);
    }

    override applyProblem(options: ApplyOptions): string | undefined {
        const { apply } = this.adapter;
        if (!apply) return `\`circuit apply\` is not available, because the adapter ${this.name} does not have the field \`apply\`.`;
        if (apply.rollback || options.experimental) return undefined;
        return `The adapter ${this.name} has no rollback. If a change stops the connection, the device keeps the change. To apply without a rollback, add \`--experimental\`.`;
    }

    override async apply(device: Device, _network: readonly Device[], plan: Plan, options: ApplyOptions): Promise<void> {
        const problem = this.applyProblem(options);
        if (problem) throw new Error(`${device.name}: ${problem}`);

        const { enter, leave, rollback } = this.adapter.apply!;
        const commands = plan.steps.flatMap((step) => step.send);
        const filled = commands.map((command) => ProjectPlatform.fill(command));
        const session = await this.open(
            device,
            options,
            options.console ? ProjectPlatform.APPLY_CONSOLE_SETTLE_MS : ProjectPlatform.APPLY_SETTLE_MS
        );
        const ends = Date.now() + options.rollback * ProjectPlatform.MINUTE_MS;

        try {
            await this.sendAll(session, rollback?.arm(options.rollback) ?? []);
            if (rollback) console.log(`  The device has a rollback of ${options.rollback} minute(s)`);

            await this.sendAll(session, enter);
            for (const [i, command] of filled.entries()) {
                this.checkTime(options, ends);
                await this.accepted(session, command, undefined, commands[i]);
            }
            await this.sendAll(session, leave);
        } catch (error) {
            throw this.stopped(error, options);
        } finally {
            await session.close();
        }

        await this.confirm(device, options, ends);
    }

    private async confirm(device: Device, options: ApplyOptions, ends: number): Promise<void> {
        const { save, rollback } = this.adapter.apply!;
        const open = () => this.open(device, options);
        const session = await (options.console ? open() : Ssh.retrying(open)).catch((error: unknown) => {
            throw this.stopped(error, options);
        });

        try {
            this.checkTime(options, ends);
            await this.sendAll(session, rollback?.disarm ?? []).catch((error: unknown) => {
                throw this.stopped(error, options);
            });
            await this.sendAll(session, save).catch((error: unknown) => {
                throw new Error(`The device has the changes, but it did not save them: ${ProjectPlatform.textOf(error)}`);
            });
        } finally {
            await session.close();
        }
        console.log("  Circuit logged in again and saved the config");
    }

    private checkTime(options: ApplyOptions, ends: number): void {
        if (!this.adapter.apply?.rollback || Date.now() < ends) return;
        throw new Error(
            `The changes needed more than ${options.rollback} minute(s), and the rollback of the device started. Use a larger value for \`--rollback\`.`
        );
    }

    private async sendAll(session: ReadSession, commands: readonly string[]): Promise<void> {
        for (const command of commands) await this.accepted(session, command, ProjectPlatform.SAVE_TIMEOUT_MS);
    }

    private static textOf(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }

    private stopped(error: unknown, options: ApplyOptions): Error {
        const result = this.adapter.apply?.rollback
            ? `If the rollback is armed, the device loads the previous config after ${options.rollback} minute(s).`
            : "The device has no rollback, thus it can have a part of the changes. Run `circuit diff` to see them.";
        return new Error(`${ProjectPlatform.textOf(error)}\n  ${result}`);
    }

    private static fill(command: string): string {
        return command.replace(Secrets.MARKER, (_, reference: string) => {
            const value = Secrets.valueOf(reference);
            if (ProjectPlatform.UNSENDABLE.test(value))
                throw new Error(
                    `The secret ${reference} contains a ? or a control character, such as a line break. A CLI cannot accept it.`
                );
            return value;
        });
    }

    private async accepted(
        session: ReadSession,
        command: string,
        timeout = ProjectPlatform.COMMAND_TIMEOUT_MS,
        shown = command
    ): Promise<string> {
        const answer = await session.run(command, timeout);
        if (this.adapter.cli.refused.test(answer))
            throw new Error(
                `${shown}\n    The device replied: ${this.scrubOutput(Secrets.scrub(answer.trim())).slice(0, ProjectPlatform.ANSWER_CHARS)}`
            );
        return answer;
    }

    private async connect(device: Device, options: SessionOptions, settle: number): Promise<CliSession> {
        try {
            if (options.console) {
                const { console, user, password } = SerialConsole.of(device);
                const login = { user, password, passwordOnly: console.password_only };
                return await CliSession.console(await SerialConsole.open(console), login, this.dialect, settle);
            }

            const { port, user, password, keys } = Secrets.loginOf(device);
            return await CliSession.ssh({ host: Ssh.hostOf(device), port, user, password, keys }, this.dialect, settle);
        } catch (error) {
            const [, shown] = ProjectPlatform.textOf(error).split(`${SerialConsole.NO_REPLY}: `);
            if (shown === undefined) throw error;
            throw new Error(
                `${device.name}: ${options.console ? "cli.prompt or cli.console" : "cli.prompt"} of the adapter ${this.name} does not agree with the text of the device: ${JSON.stringify(shown)}`,
                { cause: error }
            );
        }
    }

    private async enable(session: CliSession, device: Device): Promise<void> {
        const { enable, prompt, refused } = this.adapter.cli;
        if (!enable) return;

        const send = (text: string) =>
            SerialConsole.expect(
                session.channel,
                `${text}\n`,
                [enable.password, prompt],
                ProjectPlatform.COMMAND_TIMEOUT_MS,
                ConsoleShell.SETTLE
            );
        const first = await send(enable.command);
        if (first.index === 1) {
            if (refused.test(first.text)) throw new Error(`${device.name} rejected the command ${enable.command}.`);
            return;
        }

        const password = device.management?.privilege_password;
        if (!password)
            throw new Error(`${device.name} needs a password for the command ${enable.command}. Write management.privilege_password.`);
        const second = await send(ProjectPlatform.fill(Secrets.marker(password)));
        if (second.index === 0 || refused.test(second.text))
            throw new Error(`${device.name} rejected management.privilege_password for the command ${enable.command}.`);
    }

    private async open(device: Device, options: SessionOptions = {}, settle = ConsoleShell.SETTLE): Promise<CliSession> {
        const session = await this.connect(device, options, settle);
        try {
            const { start = [], identify } = this.adapter.cli;
            await this.enable(session, device);
            for (const command of start) await this.accepted(session, command);
            const answer = await this.accepted(session, identify.command);
            if (!identify.answer.test(answer))
                throw new Error(
                    `${device.name} is not ${this.os.name}, or has a different version. It replied to ${identify.command}: ${answer.trim().slice(0, ProjectPlatform.ANSWER_CHARS)}`
                );
        } catch (error) {
            await session.close();
            throw error;
        }

        return session;
    }
}
