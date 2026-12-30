/** Circuit runs only a command that this class identifies as a read. */
export class RouterOsReads {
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

    private static readonly ARGUMENTS = /\bf(?:i(?:le?)?)?=|\bexport\b.* s(?:h(?:o(?:w(?:-[a-z]*)?)?)?)?(?![\w=-])|\bdo?=(?!\{)/;

    private static readonly MENU =
        /^\/?((?:[a-z\d][a-z\d-]*[ /]+)*?)(print|monitor|monitor-traffic|ping|traceroute|torch|profile|test-as-path-regexp|snmp-get|export|get|find|(?<=sniffer[ /]+)quick)(?![\w-])/;

    private static readonly SCRIPT = /^:(?:put|delay|local|len|pick|find|typeof|tostr|tonum|toarray|ping)(?![\w-])/;

    private static readonly FLOW = /^:(?:foreach|for|if|while|do)(?![\w-])/;

    private static readonly FLOW_PART =
        /^ *(?:[a-z][\w,]*(?= +(?:in|from)=)|(?:in|from|to|step)=(?:\$?\w+(?![\w"])|(?=[[(]))|(?:do|else|on-error)=(?=\{)|while=(?=\()|(?=[[({]))/;

    private static readonly AFTER_BLOCK = /^ *(?:$|[;\]})]|(?:do|else|while|on-error)=)/;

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

    private static cutShort(path: string): boolean {
        return path.split(/[ /]+/).some((word) => word && RouterOsReads.WRITES.some((write) => write.startsWith(word)));
    }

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

    private quoted(): boolean {
        const text = /^"(?:[^"\\$]|\\.|\$(?![[(]))*"/.exec(this.rest);
        this.at += text?.[0].length ?? 0;
        return text !== null;
    }
}
