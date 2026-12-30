import { setTimeout as sleep } from "node:timers/promises";
import { RouterOsExport } from "./export";
import { RouterOsFirewall } from "./firewall";

type Runner = { run(command: string, timeout?: number): Promise<string> };

type Titled = { title: string; command: string };

export class RouterOsGuard {
    static readonly ROLLBACK_SCHEDULER = "apply-rollback";

    static readonly REMOVE_BACKUPS = `/file remove [find name~"^pre-apply-[0-9]+.backup"]`;

    private static readonly RESTORED_WAIT_MS = 300_000;

    private static readonly RESTORED_POLL_MS = 15_000;

    static restoredWaitMs = RouterOsGuard.RESTORED_WAIT_MS;
    static restoredPollMs = RouterOsGuard.RESTORED_POLL_MS;

    private static readonly SECOND_MS = 1000;

    private static readonly MINUTE_MS = 60_000;

    private static readonly QUOTE_CHARS = 200;

    static async refusal(session: Runner, command: string): Promise<string | undefined> {
        const compiled = (await session.run(`:put [:parse "${RouterOsGuard.escapeForString(command)}"]`)).trim();
        const refused = !compiled.startsWith("(") || /syntax error|bad parameter|no such|expected/.test(compiled);
        return refused ? compiled.slice(0, RouterOsGuard.QUOTE_CHARS) : undefined;
    }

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

            const accepted = [...(known.numbers ? ["a number"] : []), ...known.names].join(", ") || "no protocol";
            return `${title}: The device has no switch rule protocol with the name ${protocol}. The device accepts ${accepted}`;
        }

        return undefined;
    }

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
                return "The device started again with the backup, and Circuit removed it.";
            } catch {
                continue;
            } finally {
                session.end();
            }
        }

        const minutes = RouterOsGuard.restoredWaitMs / RouterOsGuard.MINUTE_MS;
        return `After ${minutes} minutes, Circuit found no restart of the device with the backup. The rollback loads it in ${rollback} minutes or less. The backup holds all credentials. The next apply removes it. You can also remove ${backup}.backup manually.`;
    }

    private static escapeForString(text: string): string {
        return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$");
    }

    private static async switchRuleProtocols(session: Runner): Promise<{ names: Set<string>; numbers: boolean }> {
        const listed = await session.run(
            `:foreach s in=[/console inspect as-value request=syntax path=interface,ethernet,switch,rule,add,protocol] do={ :put (($s->"symbol") . "|" . ($s->"symbol-type") . "|" . ($s->"text")) }`
        );
        const rows = listed.split("\n").map((line) => line.trim().split("|"));

        const names = new Set(rows.filter(([, kind]) => kind === "explanation").map(([symbol]) => symbol!));
        const numbers = rows.some(([, kind, text]) => kind === "definition" && /^\d+\.\./.test(text ?? ""));
        return { names, numbers };
    }
}
