import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";

export class OnePassword {
    private static readonly cache = new Map<string, string>();
    private static readonly held = new Set<string>();
    static usedHeld = false;
    static waiting: ((message: string) => () => void) | undefined;

    static cached(reference: string): string | undefined {
        return OnePassword.cache.get(reference);
    }

    static hold(values: Readonly<Record<string, string>>): void {
        for (const [reference, value] of Object.entries(values)) {
            OnePassword.cache.set(reference, value);
            OnePassword.held.add(reference);
        }
    }

    static unheld(): Record<string, string> {
        return Object.fromEntries([...OnePassword.cache].filter(([reference]) => !OnePassword.held.has(reference)));
    }

    static forget(): void {
        OnePassword.cache.clear();
        OnePassword.held.clear();
        OnePassword.usedHeld = false;
    }

    static read(reference: string, what: string): string {
        const cached = OnePassword.cache.get(reference);
        if (cached !== undefined) {
            if (OnePassword.held.has(reference)) OnePassword.usedHeld = true;
            return cached;
        }

        const done = OnePassword.waiting?.(`Circuit reads ${reference} from 1Password`);
        let result: SpawnSyncReturns<string>;
        try {
            result = spawnSync("op", ["read", "--no-newline", reference], { encoding: "utf8" });
        } finally {
            done?.();
        }
        if (result.error)
            throw new Error(`${what} is in 1Password, but this computer does not have op, the CLI of 1Password. Install op first.`);
        if (result.status !== 0)
            throw new Error(
                `${what}: 1Password did not read ${reference}: ${result.stderr.trim() || `op stopped with code ${result.status}`}`
            );

        OnePassword.cache.set(reference, result.stdout);
        return result.stdout;
    }
}
