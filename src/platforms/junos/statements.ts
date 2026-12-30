import type { Bfd } from "../../model";

export class JunosStatements {
    static readonly BFD_INTERVAL_MS = 300;

    private static readonly AMOUNT_UNITS: readonly (readonly [string, number])[] = [
        ["g", 1e9],
        ["m", 1e6],
        ["k", 1e3],
    ];
    private static readonly AMOUNT_UNIT_BELOW = 1000;

    private readonly lines: string[] = [];
    private readonly notes: string[] = [];

    static quote(value: string): string {
        if (/^[\w.:/@-]+$/.test(value)) return value;

        const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
        return `"${escaped}"`;
    }

    static amount(value: number): string {
        const [unit, scale] = JunosStatements.AMOUNT_UNITS.find(([, each]) => value % each === 0) ?? ["", 1];
        return value / scale < JunosStatements.AMOUNT_UNIT_BELOW ? `${value / scale}${unit}` : String(value);
    }

    set(...words: (string | number)[]): void {
        this.lines.push(`set ${words.join(" ")}`);
    }

    bfd(statement: string, timers: Bfd | undefined): void {
        this.set(statement, "bfd-liveness-detection minimum-interval", timers?.interval ?? JunosStatements.BFD_INTERVAL_MS);
        if (timers) this.set(statement, "bfd-liveness-detection multiplier", timers.multiplier);
    }

    note(comment: string): void {
        this.notes.push(comment);
    }

    text(): string {
        const unique = [...new Set(this.lines)];
        const extended = new Set<string>();

        for (const line of unique) {
            const words = line.split(" ");
            for (let length = 2; length < words.length; length++) extended.add(words.slice(0, length).join(" "));
        }

        return `${[...unique.filter((line) => !extended.has(line)), ...this.notes].join("\n")}\n`;
    }
}
