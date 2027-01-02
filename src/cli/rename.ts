import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";

export type LineChange = { file: string; line: number; before: string; after: string };

export type RenamePlan = {
    changes: LineChange[];
    moves: { from: string; to: string }[];
    mentions: { file: string; line: number; text: string }[];
};

export class Rename {
    private static readonly FOLDERS_WITHOUT_SOURCES = new Set(["node_modules", ".git", ".circuit", "dist"]);

    static readonly HOSTNAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

    private static escape(text: string): string {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    private static isProject(folder: string): boolean {
        return existsSync(join(folder, "circuit.ts")) || existsSync(join(folder, ".circuit", "version"));
    }

    /** The source files of a project, without the files of the projects in its folders. */
    static sources(root: string, directory = root): string[] {
        const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

        return entries.flatMap((entry) => {
            if (entry.isDirectory()) {
                const folder = join(directory, entry.name);
                return Rename.FOLDERS_WITHOUT_SOURCES.has(entry.name) || Rename.isProject(folder) ? [] : Rename.sources(root, folder);
            }
            return /\.(ts|mts|cts)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [relative(root, join(directory, entry.name))] : [];
        });
    }

    static plan(root: string, from: string, to: string, options: { declaring: string; file: boolean }): RenamePlan {
        const changes: LineChange[] = [];
        const moves: RenamePlan["moves"] = [];

        const quotedName = new RegExp(`(["'\`])${Rename.escape(from)}\\1`, "g");
        const nameInText = new RegExp(`(^|[^A-Za-z0-9_.-])${Rename.escape(from)}(?![A-Za-z0-9_-])`);
        const sources = Rename.sources(root);

        for (const file of sources) {
            const lines = readFileSync(join(root, file), "utf8").split("\n");

            for (const [index, before] of lines.entries()) {
                const after = before.replace(quotedName, (_match, quote: string) => `${quote}${to}${quote}`);
                if (after !== before) changes.push({ file, line: index + 1, before, after });
            }
        }

        if (options.file) {
            const target = join(dirname(options.declaring), `${to}${extname(options.declaring)}`);
            if (existsSync(join(root, target)))
                throw new Error(`The project has a file ${target}. Rename that file, or give a different name.`);

            moves.push({ from: options.declaring, to: target });
            changes.push(...Rename.importChanges(root, sources, options.declaring, target, changes));
        }

        const mentions = sources.flatMap((file) =>
            readFileSync(join(root, file), "utf8")
                .split("\n")
                .flatMap((original, index) => {
                    const text = changes.find((change) => change.file === file && change.line === index + 1)?.after ?? original;
                    return nameInText.test(text) ? [{ file, line: index + 1, text: text.trim() }] : [];
                })
        );

        return { changes, moves, mentions };
    }

    private static importChanges(root: string, sources: string[], file: string, target: string, earlier: LineChange[]): LineChange[] {
        const result: LineChange[] = [];
        const withoutExtension = (path: string) => path.replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
        const moved = withoutExtension(resolve(root, file));

        for (const source of sources) {
            const lines = readFileSync(join(root, source), "utf8").split("\n");

            for (const [index, original] of lines.entries()) {
                const line = index + 1;
                const changed = earlier.find((change) => change.file === source && change.line === line);
                const before = changed?.after ?? original;

                const after = before.replace(
                    /(\bfrom\s+|\bimport\s*\(\s*)(["'])(\.{1,2}\/[^"']+)\2/g,
                    (match, lead: string, quote: string, specifier: string) => {
                        if (withoutExtension(resolve(root, dirname(source), specifier)) !== moved) return match;

                        const extension = specifier.match(/\.(ts|mts|cts|js|mjs|cjs)$/)?.[0] ?? "";
                        const renamed = `${dirname(specifier)}/${basename(withoutExtension(target))}${extension}`;
                        return `${lead}${quote}${renamed}${quote}`;
                    }
                );

                if (after === before) continue;

                if (changed) changed.after = after;
                else result.push({ file: source, line, before: original, after });
            }
        }

        return result;
    }

    static apply(root: string, plan: RenamePlan): void {
        const files = new Set(plan.changes.map((change) => change.file));

        for (const file of files) {
            const lines = readFileSync(join(root, file), "utf8").split("\n");
            for (const change of plan.changes.filter((each) => each.file === file)) lines[change.line - 1] = change.after;
            writeFileSync(join(root, file), lines.join("\n"));
        }

        for (const move of plan.moves) renameSync(join(root, move.from), join(root, move.to));
    }
}
