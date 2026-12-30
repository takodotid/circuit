/**
 * Whether a RouterOS line only reads. RouterOS runs every command on a line: after a `;`, inside `[ ]`, in a `do={ }` block, and in a `$[ ]` inside quotes. It also takes a command's name cut short, such as `rem` for `remove`. So each command on the line must start as one that only reads, and what this can't follow is refused.
 */
export class RouterOsReads {
    /** Words that change something, or print secrets. A line with any of them is refused, whatever else it holds. */
    private static readonly WRITES = [
        "set",
        "add",
        "remove",
        "reset",
        "reset-counters",
        "enable",
        "disable",
        "unset",
        "move",
        "edit",
        "import",
        "reboot",
        "shutdown",
        "clear",
        "run",
        "upgrade",
        "fetch",
        "save",
        "show-sensitive",
    ];
    private static readonly WRITTEN = new RegExp(String.raw`\b(?:${RouterOsReads.WRITES.join("|")})\b`);

    /** `file=`, which writes one, `show-sensitive`, which prints secrets, and `do=` with text or a variable, which runs it. Each cut short too. */
    private static readonly ARGUMENTS = /\bf(?:i(?:le?)?)?=|\bexport\b.* s(?:h(?:o(?:w(?:-[a-z]*)?)?)?)?(?![\w=-])|\bdo?=(?!\{)/;

    /** A menu's path, then a command that only reads: `/ip route print`, `/ip/route/print`, `find`. */
    private static readonly MENU =
        /^\/?((?:[a-z\d][a-z\d-]*[ /]+)*?)(print|monitor|monitor-traffic|ping|traceroute|torch|profile|test-as-path-regexp|snmp-get|export|get|find|(?<=sniffer[ /]+)quick)(?![\w-])/;

    /** The scripting commands that only read, compute, or print. Not `:parse`, whose result can be run. */
    private static readonly SCRIPT = /^:(?:put|delay|local|len|pick|find|typeof|tostr|tonum|toarray|ping)(?![\w-])/;

    /** Loops and conditions, which also run a text they are given in place of a block. */
    private static readonly FLOW = /^:(?:foreach|for|if|while|do)(?![\w-])/;

    /** One part of a loop or a condition: its variables, a value, or the name before a value in brackets or a block. */
    private static readonly FLOW_PART =
        /^ *(?:[a-z][\w,]*(?= +(?:in|from)=)|(?:in|from|to|step)=(?:\$?\w+(?![\w"])|(?=[[(]))|(?:do|else|on-error)=(?=\{)|while=(?=\()|(?=[[({]))/;

    /** What may follow a block's `}` in the same command. */
    private static readonly AFTER_BLOCK = /^ *(?:$|[;\]})]|(?:do|else|while|on-error)=)/;

    /** A new command in the middle of another, with no `;` before it. */
    private static readonly INNER_COMMAND = /^ [/:][a-z]/;

    private static readonly CLOSES: Readonly<Record<string, string>> = { "[": "]", "{": "}", "(": ")" };

    private at = 0;

    private constructor(private readonly line: string) {}

    static only(line: string): boolean {
        if (RouterOsReads.WRITTEN.test(line) || RouterOsReads.ARGUMENTS.test(line)) return false;

        const reads = new RouterOsReads(line.trim());
        return reads.commands("") && reads.at === reads.line.length;
    }

    private get rest(): string {
        return this.line.slice(this.at);
    }

    /** The commands up to `end`, or up to the end of the line. At least one, as an empty `[ ]` reads nothing. */
    private commands(end: string): boolean {
        let count = 0;

        for (;;) {
            while (this.line[this.at] === " " || this.line[this.at] === ";") this.at++;
            if (this.at >= this.line.length || this.line[this.at] === end) return count > 0;
            if (!this.command(end)) return false;
            count++;
        }
    }

    private command(end: string): boolean {
        const flow = RouterOsReads.FLOW.exec(this.rest);
        if (flow) {
            this.at += flow[0].length;
            return this.flow(end);
        }

        const script = RouterOsReads.SCRIPT.exec(this.rest);
        const menu = RouterOsReads.MENU.exec(this.rest);
        if (!script && (!menu || RouterOsReads.cutShort(menu[1]!))) return false;

        this.at += (script ?? menu)![0].length;
        return this.values([";", end]);
    }

    private flow(end: string): boolean {
        for (;;) {
            while (this.line[this.at] === " ") this.at++;
            const char = this.line[this.at];
            if (char === undefined || char === ";" || char === end) return true;

            const part = RouterOsReads.FLOW_PART.exec(this.rest);
            if (!part) return false;
            this.at += part[0].length;

            const open = this.line[this.at];
            if (open !== undefined && open in RouterOsReads.CLOSES && !this.enclosed(open)) return false;
        }
    }

    /** Whether a word of the path is a changing command cut short, such as `rem`. */
    private static cutShort(path: string): boolean {
        return path.split(/[ /]+/).some((word) => word && RouterOsReads.WRITES.some((write) => write.startsWith(word)));
    }

    /** What a command is given, up to one of `ends`, with every command inside it. */
    private values(ends: readonly string[]): boolean {
        while (this.at < this.line.length) {
            const char = this.line[this.at]!;
            if (ends.includes(char)) return true;

            if (char === '"') {
                if (!this.quoted()) return false;
            } else if (char in RouterOsReads.CLOSES) {
                if (!this.enclosed(char)) return false;
            } else {
                if ("]})\\".includes(char) || RouterOsReads.INNER_COMMAND.test(this.rest)) return false;
                this.at++;
            }
        }
        return true;
    }

    private enclosed(open: string): boolean {
        const close = RouterOsReads.CLOSES[open]!;
        this.at++;
        if (!(open === "(" ? this.values([close]) : this.commands(close)) || this.line[this.at] !== close) return false;

        this.at++;
        return open !== "{" || RouterOsReads.AFTER_BLOCK.test(this.rest);
    }

    /** Text in quotes. `$[ ]` and `$( )` in it would run, so a text with one is refused. */
    private quoted(): boolean {
        const text = /^"(?:[^"\\$]|\\.|\$(?![[(]))*"/.exec(this.rest);
        this.at += text?.[0].length ?? 0;
        return text !== null;
    }
}
