import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const src = join(import.meta.dir, "..", "src");
const JSON_INDENT = 4;

const readWithLf = (path: string) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");

export function editorFiles(): Record<string, string> {
    const files: Record<string, string> = {};
    for (const file of readdirSync(join(src, "config"))
        .filter((f) => f.endsWith(".ts"))
        .sort())
        files[`config/${file}`] = readWithLf(join(src, "config", file));
    for (const platform of readdirSync(join(src, "platforms"), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort())
        files[`platforms/${platform}/models.ts`] = readWithLf(join(src, "platforms", platform, "models.ts"));
    return files;
}

export function generated(): string {
    return `// scripts/editor-types.ts wrote this file. Do not edit it.\n\nexport const EDITOR_FILES: Record<string, string> = ${JSON.stringify(editorFiles(), null, JSON_INDENT)};\n`;
}

/** A different check can read the file at the same time. */
export function writeIfChanged(path: string, text: string): void {
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
}

if (import.meta.main) writeIfChanged(join(src, "cli", "editor-types.generated.ts"), generated());
