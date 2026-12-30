import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export type Packaged = { update: string; uninstall: string };

export class Installation {
    static readonly PACKAGE_MARKER = join("..", "share", "circuit", "package-manager");

    static home(): string {
        return process.env.CIRCUIT_HOME || join(homedir(), ".circuit");
    }

    static binary(): string | undefined {
        return /^circuit(-[\w-]+)?(\.exe)?$/i.test(basename(process.execPath)) ? process.execPath : undefined;
    }

    static packaged(binary: string | undefined = Installation.binary()): Packaged | undefined {
        const marker = binary && join(dirname(binary), Installation.PACKAGE_MARKER);
        if (!marker || !existsSync(marker)) return undefined;

        const [update = "", uninstall = ""] = readFileSync(marker, "utf8")
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);
        return { update, uninstall };
    }
}
