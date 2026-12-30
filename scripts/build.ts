import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generated } from "./editor-types";

const root = join(import.meta.dir, "..");

const TARGET_OF_RELEASE_FILE: Record<string, string> = {
    "circuit-linux-x64": "bun-linux-x64-baseline",
    "circuit-linux-arm64": "bun-linux-arm64",
    "circuit-darwin-x64": "bun-darwin-x64-baseline",
    "circuit-darwin-arm64": "bun-darwin-arm64",
    "circuit-windows-x64.exe": "bun-windows-x64-baseline",
};

writeFileSync(join(root, "src", "cli", "editor-types.generated.ts"), generated());

const studio = spawnSync("bun", ["scripts/studio.ts"], { cwd: root, stdio: "inherit" });
if (studio.status !== 0) process.exit(studio.status ?? 1);

function compile(outfile: string, target?: string): void {
    const build = spawnSync(
        "bun",
        [
            "build",
            "src/cli/index.ts",
            "--compile",
            "--minify",
            "--sourcemap",
            "--no-compile-autoload-dotenv",
            "--no-compile-autoload-bunfig",
            ...(target ? [`--target=${target}`] : []),
            "--outfile",
            outfile,
        ],
        { cwd: root, stdio: "inherit" }
    );
    if (build.status !== 0) process.exit(build.status ?? 1);
}

if (process.argv.includes("--release")) {
    const folder = join(root, "dist", "release");
    mkdirSync(folder, { recursive: true });

    const sums: string[] = [];
    for (const [file, target] of Object.entries(TARGET_OF_RELEASE_FILE)) {
        compile(join(folder, file), target);
        sums.push(
            `${createHash("sha256")
                .update(readFileSync(join(folder, file)))
                .digest("hex")}  ${file}`
        );
    }

    writeFileSync(join(folder, "SHA256SUMS"), `${sums.join("\n")}\n`);
} else {
    compile(join(root, "dist", process.platform === "win32" ? "circuit.exe" : "circuit"));
}
