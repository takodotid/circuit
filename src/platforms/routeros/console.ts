import type { Console } from "../../model";
import { ConsoleShell, SerialConsole } from "../../transport/console";
import type { ConsoleDialect, ConsoleSession } from "../../transport/console";

export type ConsoleLogin = { console: Console; user: string; password: string; opened?: ConsoleSession };

/** A login on the serial console of a router. */
export class RouterOsConsole {
    private static readonly CTRL_C = "\x03";

    static readonly DIALECT: ConsoleDialect = {
        login: /Login: $/,
        password: /Password: $/,
        prompt: /\] > $/,
        logout: "/quit",
        others: [
            [/-- \[Q quit\|D dump\|(?:C-z pause\|)?down\]$/, "D"],
            [/\[Y\/n\]:? ?$/, "n"],
            [/new password\W{0,2}$/, RouterOsConsole.CTRL_C],
        ],
        user: (user) => `${user}+cwt`,
    };

    private constructor(
        private readonly shell: ConsoleShell,
        private readonly login: () => Promise<void>,
        private readonly close: () => Promise<void>
    ) {}

    static async open({ console, user, password, opened }: ConsoleLogin, settle = 0): Promise<RouterOsConsole> {
        const { channel, close } = opened ?? (await SerialConsole.open(console));
        const login = () => SerialConsole.login(channel, RouterOsConsole.DIALECT, user, password, console.password_only);

        try {
            await login();
        } catch (error) {
            void close();
            throw error;
        }

        return new RouterOsConsole(new ConsoleShell(channel, RouterOsConsole.DIALECT, settle), login, close);
    }

    run(command: string, timeout?: number): Promise<string> {
        return this.shell.run(command, timeout);
    }

    async fresh(): Promise<this> {
        await this.login();
        return this;
    }

    end(): Promise<void> {
        this.shell.logout();
        return this.close();
    }
}
