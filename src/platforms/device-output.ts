import type { CliSession } from "../transport/cli-session";
import { ConsoleShell, SerialConsole } from "../transport/console";
import { DeviceHardware } from "./device-hardware";
import type { LearnLogin } from "./platform";

export type OutputRead = { prompt: string; start: string[]; answers: Map<string, string> };

/** Reads the output of a device with an unknown OS, and sends only commands that read. */
export class DeviceOutput {
    private static readonly START = ["terminal length 0", "terminal pager 0", "screen-length 0 temporary"];

    static readonly VERSIONS = ["show version", "display version", "get system status", 'vtysh -c "show version"', "cat /etc/os-release"];
    static readonly CONFIGS = [
        "show running-config",
        "show configuration",
        "display current-configuration",
        'vtysh -c "show running-config"',
    ];
    private static readonly HARDWARE = [
        "show inventory",
        "show interfaces status",
        "show interface status",
        "show interface brief",
        "show ip interface brief",
        "display device",
        "display interface brief",
    ];

    static readonly ENABLE = "enable";
    private static readonly REFUSED =
        /^\s*(?:%|\^|(?:error|invalid|unknown|unrecognized|incomplete|ambiguous|syntax error)\b)|(?:command|not) (?:not )?(?:found|recognized)/i;
    private static readonly FIRST_LINES = 3;
    private static readonly TIMEOUT_MS = 30_000;
    private static readonly CONFIG_TIMEOUT_MS = 180_000;

    static async read(login: LearnLogin, enablePassword?: string): Promise<OutputRead> {
        const session = await DeviceHardware.session(login);
        try {
            if (enablePassword) await DeviceOutput.enable(session, enablePassword);
            const start = await DeviceOutput.answersTo(session, DeviceOutput.START);
            const answers = await DeviceOutput.answersTo(session, [
                ...DeviceOutput.VERSIONS,
                ...DeviceOutput.HARDWARE,
                ...DeviceOutput.CONFIGS,
            ]);
            return {
                prompt: session.prompt,
                start: [...start.keys()],
                answers: new Map([...answers].filter(([, answer]) => answer.trim())),
            };
        } finally {
            await DeviceHardware.close(session);
        }
    }

    private static async enable(session: CliSession, password: string): Promise<void> {
        const { password: question, prompt } = DeviceHardware.DIALECT;
        const send = (text: string) =>
            SerialConsole.expect(session.channel, `${text}\n`, [question, prompt], DeviceOutput.TIMEOUT_MS, ConsoleShell.SETTLE);

        if ((await send(DeviceOutput.ENABLE)).index === 1) return;
        const { index, text } = await send(password);
        if (index === 0 || DeviceOutput.isRefused(text)) throw new Error("the device rejected the password for the command enable");
    }

    private static async answersTo(session: CliSession, commands: readonly string[]): Promise<Map<string, string>> {
        const answers = new Map<string, string>();
        for (const command of commands) {
            const timeout = DeviceOutput.CONFIGS.includes(command) ? DeviceOutput.CONFIG_TIMEOUT_MS : DeviceOutput.TIMEOUT_MS;
            const answer = await session.run(command, timeout);
            if (!DeviceOutput.isRefused(answer) && (!answer.trim() || ![...answers.values()].includes(answer)))
                answers.set(command, answer);
        }
        return answers;
    }

    private static isRefused(answer: string): boolean {
        const lines = answer.split("\n").filter((line) => line.trim());
        return lines.slice(0, DeviceOutput.FIRST_LINES).some((line) => DeviceOutput.REFUSED.test(line));
    }
}
