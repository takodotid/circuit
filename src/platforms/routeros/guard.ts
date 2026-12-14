// RouterOS applies each command as it arrives, with no candidate configuration. So before anything is sent, every command is checked on the device without running it.

import { RouterOsExport } from "./export";
import { RouterOsFirewall } from "./firewall";

/** A session that runs one command at a time and returns what it printed. */
type Runner = { run(command: string, timeout?: number): Promise<string> };

/** A command of a plan, under the title of its step. */
type Titled = { title: string; command: string };

export class RouterOsGuard {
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
