import { connect } from "node:net";
import { Platforms } from ".";
import { CliSession } from "../transport/cli-session";
import { SerialConsole } from "../transport/console";
import type { ConsoleDialect, ConsoleSession } from "../transport/console";
import { Ssh } from "../transport/ssh";
import type { LearnedModel, LearnLogin } from "./platform";

export type FoundDevice = LearnedModel & { platform: string };

/** A device with an OS that no adapter of Circuit knows. */
export type UnknownDevice = { platform: undefined; prompt: string };

type ConsoleLogin = Extract<LearnLogin, { opened?: ConsoleSession }>;

export class DeviceHardware {
    private static readonly ROUTEROS = "routeros";
    private static readonly ROUTEROS_SSH = /^SSH-2\.0-ROSSSH/;
    private static readonly ROUTEROS_CONSOLE = /MikroTik \d|\S+ Login: $|\] > $/;
    private static readonly SSH_NAME_TIMEOUT_MS = 5000;
    private static readonly OLD_HOST_KEYS = ["ssh-rsa"];
    private static readonly SILENCE_MS = 1000;

    /** With `exec`, one `exit` closes the CLI and the Unix shell that Junos opens for the user `root`. */
    private static readonly JUNOS_CLI = "exec cli";
    private static readonly UNIX_SHELL = /% ?$/;

    static readonly DIALECT: ConsoleDialect = {
        login: /(?:login|username): ?$/i,
        password: /password: ?$/i,
        prompt: /(?:^|\n)[^\n]+[>#$%] ?$/,
        logout: "exit",
        others: [
            [/-{2,} ?\(?more\b[^\n]*$/i, " "],
            [/\[Y\/N\]:? ?$/i, "N\n"],
            [/\(Press 'a' to accept\): ?$/, "a"],
            [/Press ENTER[^\n]*$/i, "\n"],
        ],
    };

    private static readonly CONSOLE_DIALECT: ConsoleDialect = {
        ...DeviceHardware.DIALECT,
        others: [[/(?:^|\n)<[^>\n]+> ?$/, "quit\n"], ...DeviceHardware.DIALECT.others!],
    };

    static async read(login: LearnLogin): Promise<FoundDevice | UnknownDevice> {
        const opened = "console" in login ? await SerialConsole.open(login.console, 1) : undefined;
        if (await DeviceHardware.isRouterOs(login, opened)) {
            const router = await Platforms.get(DeviceHardware.ROUTEROS).learn!(opened ? { ...(login as ConsoleLogin), opened } : login);
            return { ...router, platform: DeviceHardware.ROUTEROS };
        }

        const session = await DeviceHardware.open(login, opened);
        try {
            return await DeviceHardware.find(session);
        } finally {
            await DeviceHardware.close(session);
        }
    }

    private static async isRouterOs(login: LearnLogin, opened: ConsoleSession | undefined): Promise<boolean> {
        if (opened)
            return DeviceHardware.ROUTEROS_CONSOLE.test(await SerialConsole.listen(opened.channel, "\n", DeviceHardware.SILENCE_MS));
        return "host" in login && DeviceHardware.ROUTEROS_SSH.test(await DeviceHardware.sshName(login.host, login.port));
    }

    static async session(login: LearnLogin): Promise<CliSession> {
        return DeviceHardware.open(login, "console" in login ? await SerialConsole.open(login.console, 1) : undefined);
    }

    static async close(session: CliSession): Promise<void> {
        await session.close(DeviceHardware.logout(session.prompt));
    }

    private static open(login: LearnLogin, opened: ConsoleSession | undefined): Promise<CliSession> {
        const { user, password } = login;
        if (opened) return CliSession.console(opened, { user, password }, DeviceHardware.CONSOLE_DIALECT);
        const { host, port } = login as Extract<LearnLogin, { host: string }>;
        const ssh = { host, port, user, password: () => password };
        return CliSession.ssh(ssh, DeviceHardware.DIALECT).catch((error: Error) => {
            if (!error.message.includes(Ssh.INCORRECT_SIGNATURE)) throw error;
            return CliSession.ssh({ ...ssh, hostKeys: DeviceHardware.OLD_HOST_KEYS }, DeviceHardware.DIALECT);
        });
    }

    private static logout(prompt: string): string {
        return prompt.startsWith("<") ? "quit" : DeviceHardware.DIALECT.logout;
    }

    private static sshName(host: string, port: number): Promise<string> {
        return new Promise((done) => {
            const socket = connect({ host, port });
            const finish = (name: string) => {
                socket.destroy();
                done(name);
            };
            socket.setTimeout(DeviceHardware.SSH_NAME_TIMEOUT_MS, () => finish(""));
            socket.once("data", (chunk: Buffer) => finish(chunk.toString("latin1")));
            socket.once("error", () => finish(""));
        });
    }

    private static async find(session: CliSession): Promise<FoundDevice | UnknownDevice> {
        if (DeviceHardware.UNIX_SHELL.test(session.prompt)) await session.run(DeviceHardware.JUNOS_CLI);

        const answers = new Map<string, string>();
        for (const { name, hardware } of Platforms.all()) {
            if (!hardware) continue;
            const { command, answer } = hardware;
            const output = answers.get(command) ?? (await session.run(command));
            answers.set(command, output);
            if (answer.test(output)) return { ...(await hardware.read(session, output)), platform: name };
        }
        return { platform: undefined, prompt: session.prompt };
    }
}
