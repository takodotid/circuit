import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { OnePassword } from "../core/one-password";
import { SecretsFile } from "../core/secrets-file";
import { Ui } from "./ui";
import { SecretsAgent } from "./secrets-agent";

export class Remember {
    private static readonly MINUTE_MS = 60_000;

    private static readonly typed = new Map<string, string>();
    private static until: number | undefined;
    private static offered = false;
    private static toldTheEnd = false;

    static typedPassword(file: SecretsFile, password: string): void {
        Remember.typed.set(resolve(file.path), password);
    }

    static async load(): Promise<void> {
        if (!existsSync(SecretsAgent.infoPath())) return;

        const answer = await SecretsAgent.ask({ op: "get" });
        if (!answer) return;

        Remember.until = answer.until;
        OnePassword.hold(answer.values ?? {});
        SecretsFile.hold(answer.passwords ?? {});
    }

    private static time(until: number): string {
        const end = new Date(until);
        const time = end.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        if (end.toDateString() === new Date().toDateString()) return time;

        return `${end.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
    }

    private static what(values: number, passwords: number): string {
        const parts = [];
        if (values) parts.push(values === 1 ? "the value that it read from 1Password" : `the ${values} values that it read from 1Password`);
        if (passwords) parts.push(passwords === 1 ? "the password that you typed" : "the passwords that you typed");
        return parts.join(" and ");
    }

    private static warning(what: string): string {
        return [
            `Circuit can keep ${what}. Then the next commands do not show a prompt.`,
            "",
            "While Circuit keeps them:",
            "- All programs that run as your user can read them, and 1Password does not show a prompt.",
            "- If you lock 1Password, Circuit continues to keep them.",
            "",
            "Circuit keeps them only in memory, not in a file. Circuit removes them at the end of the time, when the computer restarts, or when you run `circuit secrets forget`.",
        ].join("\n");
    }

    static async offer(): Promise<void> {
        const values = OnePassword.unheld();
        const passwords = Object.fromEntries([...Remember.typed].filter(([path, password]) => !SecretsFile.holds(path, password)));
        const count = { values: Object.keys(values).length, passwords: Object.keys(passwords).length };

        if (count.values + count.passwords > 0) {
            if (Remember.until === undefined) {
                if (!Ui.interactive || Remember.offered) return;
                Remember.offered = true;

                const minutes = await Remember.choose(Remember.warning(Remember.what(count.values, count.passwords)));
                if (!minutes || !(await Remember.turnOn(minutes))) return;
            }

            const answer = await SecretsAgent.ask({ op: "put", values, passwords });
            if (!answer) {
                Remember.until = undefined;
                return;
            }
            OnePassword.hold(values);
            SecretsFile.hold(passwords);
            Remember.until = answer.until;
            return;
        }

        if ((OnePassword.usedHeld || SecretsFile.usedHeld) && Remember.until !== undefined && !Remember.toldTheEnd && Ui.interactive) {
            Remember.toldTheEnd = true;
            console.error(
                Ui.dim(
                    `Circuit used the secrets that it keeps until ${Remember.time(Remember.until)}. To remove them, run \`circuit secrets forget\`.`
                )
            );
        }
    }

    private static async choose(warning: string): Promise<number | undefined> {
        Ui.note(warning, "Keep the secrets?");
        const minutes = await Ui.select(
            "Select how long Circuit keeps them.",
            [
                { value: 0, label: "Do not keep them" },
                { value: 10, label: "For 10 minutes" },
                { value: 30, label: "For 30 minutes" },
                { value: SecretsAgent.LONGEST_MINUTES, label: "For 24 hours" },
            ],
            0
        );
        return minutes || undefined;
    }

    private static async turnOn(minutes: number): Promise<boolean> {
        const until = Date.now() + minutes * Remember.MINUTE_MS;
        if (!(await Ui.wait("Keep the secrets in memory", () => SecretsAgent.start(until)))) {
            Ui.warn("Circuit cannot start the process that keeps the secrets. Thus Circuit does not keep them.");
            return false;
        }

        Remember.until = until;
        Ui.done(`Circuit keeps the secrets until ${Remember.time(until)}. To remove them, run \`circuit secrets forget\`.`);
        return true;
    }

    static async forget(): Promise<void> {
        const stopped = await SecretsAgent.ask({ op: "stop" });
        rmSync(SecretsAgent.infoPath(), { force: true });
        Remember.until = undefined;
        Ui.done(stopped ? "Circuit removed all secrets from memory." : "Circuit had no secrets in memory.");
    }
}
