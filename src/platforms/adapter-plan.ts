import type { AdapterPlan as Settings } from "../config/adapter";
import { LineDiff } from "./line-diff";
import type { Dialect, Entry, Group } from "./line-diff";
import type { ApplyOptions, Plan } from "./platform";

/** The commands that make the config of a device agree with the config from an adapter of the project. */
export class AdapterPlan {
    static readonly REDACTED = "<redacted>";

    private static readonly HIDDEN = "<secret>";

    private readonly dialect: Dialect;

    constructor(
        private readonly platform: string,
        private readonly settings: Settings,
        secrets: readonly RegExp[]
    ) {
        this.dialect = {
            block: /$^/,
            indented: true,
            terminator: "!",
            ignore: (line) => (settings.ignore ?? []).some((pattern) => pattern.test(line)),
            undo: (line, path) => settings.undo?.(line, path) ?? AdapterPlan.undo(line),
            leave: "exit",
            canon: (line) => AdapterPlan.withoutSecret(line, secrets, AdapterPlan.HIDDEN),
            head: (line) => this.startOf(line) ?? line,
        };
    }

    private static undo(line: string): string {
        return line.startsWith("no ") ? line.slice("no ".length) : `no ${line}`;
    }

    static withoutSecret(line: string, secrets: readonly RegExp[], shown: string): string {
        for (const pattern of secrets) {
            const found = pattern.exec(line);
            if (!found) continue;
            const end = found.index + found[0].length;
            return line.slice(0, end) + line.slice(end).replace(/^\s*\S+/, shown);
        }
        return line;
    }

    private startOf(line: string): string | undefined {
        for (const pattern of this.settings.replaces ?? []) {
            const found = pattern.exec(line);
            if (found) return found[0];
        }
        return undefined;
    }

    private isKnown(line: string): boolean {
        return this.settings.known.some((pattern) => pattern.test(line)) || this.startOf(line) !== undefined;
    }

    private static key(path: readonly string[]): string {
        return path.join("\u0000");
    }

    of(desired: string, current: string, options: Pick<ApplyOptions, "secrets" | "experimental">): Plan {
        const compared = LineDiff.compare(desired, current, this.dialect);
        const unknown = this.unknownLines(compared, current);
        const held = new Set(
            unknown.flatMap(({ path, line }) =>
                path.map((_, i) => AdapterPlan.key(path.slice(0, i + 1))).concat(AdapterPlan.key([...path, line]))
            )
        );

        const kept = compared
            .map((group) => ({ ...group, remove: group.remove.filter((line) => !held.has(AdapterPlan.key([...group.path, line]))) }))
            .filter((group) => group.add.length || group.remove.length);
        const groups = options.secrets ? LineDiff.withSecrets(kept, desired, this.dialect) : kept;
        const steps = LineDiff.steps(AdapterPlan.inSequence(groups), this.dialect);
        const hidden = this.hiddenCommands(steps);
        if (!unknown.length) return { steps, problems: hidden };

        const lines = unknown.map(({ path, line }) => [...path, line].join(" > "));
        if (options.experimental)
            return { steps: [{ title: "These lines stay on the device", show: lines, send: [] }, ...steps], problems: hidden };

        return {
            steps,
            problems: [
                ...hidden,
                `The adapter ${this.platform} does not know these lines of the device:\n${lines.map((line) => `    ${line}`).join("\n")}\n  Write them in the config. If Circuit can remove them, add them to plan.known. To keep them on the device, add --experimental.`,
            ],
        };
    }

    private static inSequence(groups: readonly Group[]): Group[] {
        const word = (line: string) => line.split(" ")[0]!;
        const written = new Set(groups.flatMap(({ path, add }) => (path.length ? path.slice(0, 1) : add)).map(word));
        const last = groups.filter(({ path }) => !path.length).flatMap(({ remove }) => remove.filter((line) => !written.has(word(line))));
        if (!last.length) return [...groups];

        return [
            ...groups.map((group) =>
                group.path.length ? group : { ...group, remove: group.remove.filter((line) => !last.includes(line)) }
            ),
            { path: [], remove: last, add: [] },
        ].filter((group) => group.add.length || group.remove.length);
    }

    private hiddenCommands(steps: Plan["steps"]): string[] {
        return steps
            .flatMap(({ send }) => send)
            .filter((command) => command.includes(AdapterPlan.REDACTED))
            .map(
                (command) =>
                    `The adapter ${this.platform} cannot send this command, because it has no value for the secret: ${command}. In plan.undo, give a command without the secret.`
            );
    }

    private unknownLines(groups: readonly Group[], current: string): Entry[] {
        const entries = LineDiff.entries(current, this.dialect);

        return groups.flatMap((group) =>
            group.remove.flatMap((line) => {
                const block = AdapterPlan.key([...group.path, line]);
                const inside = entries.filter(({ path }) => AdapterPlan.key(path.slice(0, group.path.length + 1)) === block);
                if (!this.isKnown(line)) return [{ path: group.path, line }];
                return inside.filter((entry) => !this.isKnown(entry.line));
            })
        );
    }
}
