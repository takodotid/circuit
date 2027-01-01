import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export type Agent = { command: string; name: string; prompt: (text: string) => string[] };

/** The AI agents that a user can have on the computer. */
export class Agents {
    private static readonly ALL: readonly Agent[] = [
        { command: "claude", name: "Claude Code", prompt: (text) => [text] },
        { command: "codex", name: "Codex", prompt: (text) => [text] },
        { command: "gemini", name: "Gemini CLI", prompt: (text) => ["-i", text] },
    ];
    private static readonly WINDOWS_ENDINGS = [".exe", ".cmd"];

    static installed(): Agent[] {
        const folders = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
        const endings = process.platform === "win32" ? Agents.WINDOWS_ENDINGS : [""];
        return Agents.ALL.filter(({ command }) =>
            folders.some((folder) => endings.some((ending) => existsSync(join(folder, command + ending))))
        );
    }

    static start({ command, prompt }: Agent, text: string, folder: string): Promise<void> {
        const windows = process.platform === "win32";
        const args = prompt(text).map((each) => (windows && each.includes(" ") ? `"${each}"` : each));
        return new Promise((done, fail) => {
            spawn(command, args, { cwd: folder, stdio: "inherit", shell: windows })
                .on("error", fail)
                .on("close", () => done());
        });
    }
}
