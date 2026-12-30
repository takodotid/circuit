import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { build } from "vite";
import { writeIfChanged } from "./editor-types";

const root = join(import.meta.dir, "..");
const out = join(root, "dist", "studio");

const TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
};

await build({ configFile: join(root, "src", "studio", "app", "vite.config.ts") });

const assets: Record<string, { type: string; body: string }> = {};
for (const file of (readdirSync(out, { recursive: true }) as string[]).sort()) {
    const path = join(out, file);
    const type = TYPES[extname(file)];
    if (!type) continue;

    assets[relative(out, path).replaceAll("\\", "/")] = { type, body: readFileSync(path).toString("base64") };
}

writeIfChanged(
    join(root, "src", "studio", "assets.generated.ts"),
    `// scripts/studio.ts wrote this file. Do not edit it.\n\nexport const STUDIO_ASSETS: Record<string, { type: string; body: string }> = ${JSON.stringify(assets)};\n`
);
console.log(`The page of Studio has ${Object.keys(assets).length} files.`);
