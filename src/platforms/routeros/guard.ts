// RouterOS applies each command as it arrives, with no candidate configuration. So before anything is sent, every command is checked on the device without running it, and after a restore the backup is removed once the device runs it.

import { setTimeout as sleep } from "node:timers/promises";
import { RouterOsExport } from "./export";
import { RouterOsFirewall } from "./firewall";

/** A session that runs one command at a time and returns what it printed. */
type Runner = { run(command: string, timeout?: number): Promise<string> };

/** A command of a plan, under the title of its step. */
type Titled = { title: string; command: string };

export class RouterOsGuard {
    /** The scheduler that restores an apply's backup unless a fresh login removes it. */
    static readonly ROLLBACK_SCHEDULER = "apply-rollback";

    /** Removes every backup an apply saved: each holds every credential. */
    static readonly REMOVE_BACKUPS = `/file remove [find name~"^pre-apply-[0-9]+.backup"]`;

    /** How long a restored device may take to run the backup again: a CCR2216 was unreachable for about a minute. */
    private static readonly RESTORED_WAIT_MS = 300_000;

    /** How often Circuit tries to log in while a restored device restarts. */
    private static readonly RESTORED_POLL_MS = 15_000;

    /** `RESTORED_WAIT_MS` and `RESTORED_POLL_MS`, which a test shortens. */
    static restoredWaitMs = RouterOsGuard.RESTORED_WAIT_MS;
    static restoredPollMs = RouterOsGuard.RESTORED_POLL_MS;

    private static readonly SECOND_MS = 1000;

    private static readonly MINUTE_MS = 60_000;

    /** How much of the device's answer an error quotes. */
    private static readonly QUOTE_CHARS = 200;

    /** Why the device refuses a command, which it compiles without running, or undefined. */
    static async refusal(session: Runner, command: string): Promise<string | undefined> {
        const compiled = (await session.run(`:put [:parse "${RouterOsGuard.escapeForString(command)}"]`)).trim();
        const refused = !compiled.startsWith("(") || /syntax error|bad parameter|no such|expected/.test(compiled);
        return refused ? compiled.slice(0, RouterOsGuard.QUOTE_CHARS) : undefined;
    }

    /**
     * Why the device would refuse a switch rule's protocol, or undefined. `:parse` passes any value of a switch rule, and the device refuses one only once it adds the rule (TRAPS.md). So a protocol must be a name the device lists for it, or a number. Its list of kinds of frame names only some of them, so `mac-protocol` is not checked.
     */
    static async unknownSwitchRuleProtocol(session: Runner, commands: readonly Titled[]): Promise<string | undefined> {
        const menu = RouterOsFirewall.SWITCH_RULES;
        let known: { names: Set<string>; numbers: boolean } | undefined;

        for (const { title, command } of commands) {
            if (!command.startsWith(`${menu} add `)) continue;

            const [rule] = RouterOsExport.parse(`${menu}\n${command.slice(menu.length + 1)}`).commands;
            const protocol = rule?.attrs.protocol;
            if (protocol === undefined) continue;

            known ??= await RouterOsGuard.switchRuleProtocols(session);
            if (known.names.has(protocol) || (known.numbers && /^\d+$/.test(protocol))) continue;

            const takes = [...(known.numbers ? ["a number"] : []), ...known.names].join(", ") || "nothing it lists";
            return `${title}: the device has no switch rule protocol named ${protocol}. It takes ${takes}`;
        }

        return undefined;
    }

    /**
     * Loading a backup restarts the device. Once it runs the backup, which holds no rollback scheduler, and has restarted since, the backup is removed, as after a good apply. A rollback still armed means the restore has not happened yet, so the backup stays for it. Says what became of the backup.
     */
    static async removeRestored(
        open: () => Promise<Runner & { end(): void }>,
        backup: string,
        loaded: number,
        rollback: number
    ): Promise<string> {
        while (Date.now() - loaded < RouterOsGuard.restoredWaitMs) {
            await sleep(RouterOsGuard.restoredPollMs);

            const session = await open().catch(() => undefined);
            if (!session) continue;

            try {
                const seconds = Math.ceil((Date.now() - loaded) / RouterOsGuard.SECOND_MS);
                const restored = await session.run(
                    `:put (([:len [/system scheduler find name="${RouterOsGuard.ROLLBACK_SCHEDULER}"]] = 0) && ([/system resource get uptime] < ${seconds}s))`
                );
                if (restored.trim() !== "true") continue;

                await session.run(RouterOsGuard.REMOVE_BACKUPS);
                return "the device restarted with it, and Circuit removed it";
            } catch {
                continue;
            } finally {
                session.end();
            }
        }

        const minutes = RouterOsGuard.restoredWaitMs / RouterOsGuard.MINUTE_MS;
        return `Circuit did not see the device run it within ${minutes} minutes, and the rollback loads it within ${rollback}. It holds every credential: the next apply removes it, or remove ${backup}.backup by hand`;
    }

    /** Escape a command so it can sit inside a quoted string on the device. */
    private static escapeForString(text: string): string {
        return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$");
    }

    /** The protocol names a switch rule takes, and whether it takes a number, as the device lists them. */
    private static async switchRuleProtocols(session: Runner): Promise<{ names: Set<string>; numbers: boolean }> {
        const listed = await session.run(
            `:foreach s in=[/console inspect as-value request=syntax path=interface,ethernet,switch,rule,add,protocol] do={ :put (($s->"symbol") . "|" . ($s->"symbol-type") . "|" . ($s->"text")) }`
        );
        const rows = listed.split("\n").map((line) => line.trim().split("|"));

        // A name is a leaf the device explains; a number is a definition that starts with its range, `0..255`.
        const names = new Set(rows.filter(([, kind]) => kind === "explanation").map(([symbol]) => symbol!));
        const numbers = rows.some(([, kind, text]) => kind === "definition" && /^\d+\.\./.test(text ?? ""));
        return { names, numbers };
    }
}
