import { ConsoleShell, SerialConsole } from "./console";
import type { ConsoleDialect, ConsoleSession } from "./console";
import { Ssh } from "./ssh";
import type { Login } from "./ssh";

type Channel = ConsoleSession["channel"];

export class CliSession {
    private static readonly PROMPT_TIMEOUT_MS = 30_000;
    private static readonly QUESTIONS = 5;
    private static readonly LOGOUT_TIMEOUT_MS = 5000;
    private static readonly LOGOUT_STEPS = 5;

    private constructor(
        readonly channel: Channel,
        private readonly shell: ConsoleShell,
        private readonly end: (logout?: string) => Promise<void>
    ) {}

    static async ssh(login: Login, dialect: ConsoleDialect, settle = ConsoleShell.SETTLE): Promise<CliSession> {
        const client = await Ssh.connect(login);
        try {
            const channel = await Ssh.shell(client);
            const prompt = await CliSession.firstPrompt(channel, dialect, settle);
            return new CliSession(channel, new ConsoleShell(channel, dialect, settle, prompt), async () => {
                channel.end();
                client.end();
            });
        } catch (error) {
            client.end();
            throw error;
        }
    }

    static async console(
        { channel, close }: ConsoleSession,
        login: { user: string; password: string; passwordOnly?: boolean | undefined },
        dialect: ConsoleDialect,
        settle = ConsoleShell.SETTLE
    ): Promise<CliSession> {
        try {
            await SerialConsole.login(channel, dialect, login.user, login.password, login.passwordOnly);
            const { text } = await SerialConsole.expect(channel, "\n", [dialect.prompt], CliSession.PROMPT_TIMEOUT_MS, settle);
            return new CliSession(
                channel,
                new ConsoleShell(channel, dialect, settle, CliSession.lastLine(text)),
                (logout = dialect.logout) => CliSession.logout(channel, dialect, logout).then(close)
            );
        } catch (error) {
            await close();
            throw error;
        }
    }

    private static async firstPrompt(channel: Channel, dialect: ConsoleDialect, settle: number): Promise<string> {
        const questions = dialect.others ?? [];
        const patterns = [...questions.map(([pattern]) => pattern), dialect.prompt];

        let reply = "";
        for (let step = 0; step <= CliSession.QUESTIONS; step++) {
            const { index, text } = await SerialConsole.expect(channel, reply, patterns, CliSession.PROMPT_TIMEOUT_MS, settle);
            const question = questions[index];
            if (!question) return CliSession.lastLine(text);
            reply = question[1];
        }
        throw new Error("the device continued to show questions after the login");
    }

    private static async logout(channel: Channel, dialect: ConsoleDialect, command: string): Promise<void> {
        const states = [dialect.prompt, dialect.login, dialect.password];
        for (let step = 0; step < CliSession.LOGOUT_STEPS; step++) {
            const answer = await SerialConsole.expect(channel, `${command}\n`, states, CliSession.LOGOUT_TIMEOUT_MS).catch(() => undefined);
            if (answer?.index !== 0) return;
        }
    }

    private static lastLine(text: string): string {
        return text.split("\n").at(-1)!;
    }

    get prompt(): string {
        return this.shell.prompt;
    }

    run(command: string, timeout?: number): Promise<string> {
        return this.shell.run(command, timeout);
    }

    /** `logout` is only for a serial console, because SSH closes the session. */
    close(logout?: string): Promise<void> {
        return this.end(logout);
    }
}
