import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Installation } from "../core/installation";
import { Ui } from "./ui";

export class App {
    static readonly MARKER = "# Added by Circuit";

    static readonly UNINSTALL_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Circuit";

    private static readonly DELETE_TRIES = 10_000;

    private static readonly SHELL_STARTUP_FILES = [".zshrc", ".bashrc", ".bash_profile", ".profile", ".config/fish/config.fish"];

    static withoutMarked(text: string): string {
        return text
            .split("\n")
            .filter((line) => !line.trimEnd().endsWith(App.MARKER))
            .join("\n");
    }

    static self(): string[] {
        return Installation.binary() ? [process.execPath] : [process.execPath, join(import.meta.dir, "index.ts")];
    }

    static async uninstall(confirmed: boolean): Promise<void> {
        const binary = Installation.binary() ?? Ui.fail("This Circuit runs from its source code. There is no installed app to remove.");
        const packaged = Installation.packaged();
        if (packaged) Ui.fail(`A package manager installed this Circuit. To remove it, run: ${packaged.uninstall}`);
        const folder = dirname(binary);

        if (!confirmed) {
            if (!Ui.interactive) Ui.fail("Circuit is not removed. Without a terminal, add `--confirm`.");
            Ui.note(`${binary}\n${Installation.home()}\nCircuit does not change your projects.`, "Circuit will remove");
            if (!(await Ui.confirm("Uninstall Circuit?"))) return;
        }

        rmSync(Installation.home(), { recursive: true, force: true });

        if (process.platform === "win32") {
            App.removeFromWindowsPath(folder);
            spawnSync("reg", ["delete", App.UNINSTALL_KEY, "/f"], { stdio: "ignore" });
            App.deleteAfterExit(binary);
        } else {
            rmSync(binary, { force: true });
            for (const profile of App.SHELL_STARTUP_FILES) {
                const path = join(homedir(), profile);
                if (existsSync(path)) writeFileSync(path, App.withoutMarked(readFileSync(path, "utf8")));
            }
        }

        Ui.done("Circuit is uninstalled. To complete the task, open a new terminal.");
    }

    /** Windows does not delete a program while the program runs, thus `cmd` deletes it after Circuit stops. */
    private static deleteAfterExit(binary: string): void {
        const remove = `del /f /q "${binary}" "${binary}.old" 2>nul & if not exist "${binary}" (rmdir "${dirname(binary)}" 2>nul & exit)`;
        spawn("cmd", ["/d", "/c", `for /l %i in (1,1,${App.DELETE_TRIES}) do @(${remove})`], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
            windowsVerbatimArguments: true,
        }).unref();
    }

    private static removeFromWindowsPath(folder: string): void {
        const script = `$p = [Environment]::GetEnvironmentVariable('Path', 'User'); $n = ($p -split ';' | Where-Object { $_ -and $_.TrimEnd('\\') -ne '${folder.replace(/'/g, "''")}'.TrimEnd('\\') }) -join ';'; [Environment]::SetEnvironmentVariable('Path', $n, 'User')`;
        spawnSync("powershell", ["-NoProfile", "-Command", script], { stdio: "ignore" });
    }
}
