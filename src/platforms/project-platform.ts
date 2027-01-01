import type { Adapter, RenderTools } from "../config/adapter";
import { spell } from "../config/models";
import { Secrets } from "../core/secrets";
import type { Device, Finding } from "../model";
import { ConsoleShell } from "../transport/console";
import type { ConsoleDialect } from "../transport/console";
import { Ssh } from "../transport/ssh";
import { AdapterPlan } from "./adapter-plan";
import { DeviceReads } from "./device-reads";
import { Platform } from "./platform";
import type { ApplyOptions, OsSupport, Plan, ReadSession } from "./platform";

/** A platform from an `adapter()` of the project. */
export class ProjectPlatform extends Platform {
    private static readonly LOGIN_TIMEOUT_MS = 30_000;
    private static readonly COMMAND_TIMEOUT_MS = 30_000;
    private static readonly READ_TIMEOUT_MS = 180_000;
    private static readonly ANSWER_CHARS = 300;
    private static readonly NEVER = /$^/;
    private static readonly UNSAFE = /[;>?\r\n]/;

    override readonly name: string;
    override readonly os: OsSupport;
    override readonly extension = ".cfg";
    override readonly canApply = false;

    private readonly lines: AdapterPlan;
    private readonly dialect: ConsoleDialect;

    constructor(private readonly adapter: Adapter) {
        super();
        this.name = adapter.name;
        this.os = { name: adapter.os, versions: "", testedOn: "", checked: false };
        this.lines = new AdapterPlan(adapter.name, adapter.plan, adapter.secrets);
        this.dialect = { login: ProjectPlatform.NEVER, password: ProjectPlatform.NEVER, prompt: adapter.cli.prompt, logout: "exit" };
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
        return reads.unread();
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
            return [error(`render stopped: ${error_ instanceof Error ? error_.message : String(error_)}`)];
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

    override async read(device: Device): Promise<string> {
        const session = await this.open(device);
        try {
            return `${this.scrubOutput(await this.accepted(session, this.adapter.read, ProjectPlatform.READ_TIMEOUT_MS)).trim()}\n`;
        } finally {
            session.close();
        }
    }

    override session(device: Device): Promise<ReadSession> {
        return this.open(device);
    }

    override apply(device: Device): Promise<void> {
        return Promise.reject(new Error(`${device.name}: Circuit cannot apply the config of an adapter of the project.`));
    }

    private async accepted(session: ReadSession, command: string, timeout = ProjectPlatform.COMMAND_TIMEOUT_MS): Promise<string> {
        const answer = await session.run(command, timeout);
        if (this.adapter.cli.refused.test(answer))
            throw new Error(
                `${command}\n    The device replied: ${this.scrubOutput(answer.trim()).slice(0, ProjectPlatform.ANSWER_CHARS)}`
            );
        return answer;
    }

    private async open(device: Device): Promise<ReadSession> {
        const { port, user, password, keys } = Secrets.loginOf(device);
        const client = await Ssh.connect({ host: Ssh.hostOf(device), port, user, password, keys });
        const channel = await Ssh.shell(client);
        const shell = new ConsoleShell(channel, this.dialect, ConsoleShell.SETTLE);
        const session: ReadSession = {
            run: (command, timeout) => shell.run(command, timeout),
            close: () => {
                channel.end();
                client.end();
            },
        };

        try {
            const { prompt, start = [], identify } = this.adapter.cli;
            const atPrompt = (text: string) => prompt.test(text.replace(/\r/g, ""));
            const banner = await Ssh.readUntil(channel, atPrompt, ProjectPlatform.LOGIN_TIMEOUT_MS);
            if (!atPrompt(banner))
                throw new Error(
                    `${device.name}: cli.prompt of the adapter ${this.name} does not agree with the prompt of the device: ${JSON.stringify(banner.slice(-ProjectPlatform.ANSWER_CHARS))}`
                );

            for (const command of start) await this.accepted(session, command);
            const answer = await this.accepted(session, identify.command);
            if (!identify.answer.test(answer))
                throw new Error(
                    `${device.name} is not ${this.os.name}, or has a different version. It replied to ${identify.command}: ${answer.trim().slice(0, ProjectPlatform.ANSWER_CHARS)}`
                );
        } catch (error) {
            session.close();
            throw error;
        }

        return session;
    }
}
