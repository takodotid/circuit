import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EDITOR_FILES } from "./editor-types.generated";

export class EditorTypes {
    static readonly FOLDER = join(".circuit", "types");

    private static readonly JSON_INDENT = 4;

    static readonly TSCONFIG = `${JSON.stringify(
        {
            compilerOptions: {
                strict: true,
                noEmit: true,
                target: "ES2022",
                module: "ESNext",
                moduleResolution: "bundler",
                skipLibCheck: true,
                types: [],
                paths: { circuit: ["./.circuit/types/config/index.ts"] },
            },
            include: ["**/*.ts", ".circuit/types/config/circuit.d.ts"],
        },
        null,
        EditorTypes.JSON_INDENT
    )}\n`;

    static readonly TSCONFIG_FULL = `${JSON.stringify(
        {
            compilerOptions: {
                strict: true,
                noEmit: true,
                target: "ES2022",
                module: "ESNext",
                moduleResolution: "bundler",
                skipLibCheck: true,
                types: [],
                paths: { circuit: ["./node_modules/@takodotid/circuit/src/config/index.ts"] },
            },
            include: ["**/*.ts", "node_modules/@takodotid/circuit/src/config/circuit.d.ts"],
            exclude: ["node_modules/@takodotid/circuit/src/cli", "node_modules/@takodotid/circuit/src/studio"],
        },
        null,
        EditorTypes.JSON_INDENT
    )}\n`;

    static write(root: string): void {
        const folder = join(root, EditorTypes.FOLDER);
        rmSync(folder, { recursive: true, force: true });

        for (const [path, text] of Object.entries(EDITOR_FILES)) {
            mkdirSync(dirname(join(folder, path)), { recursive: true });
            writeFileSync(join(folder, path), text);
        }
    }

    static current(root: string): boolean {
        const folder = join(root, EditorTypes.FOLDER);
        return Object.entries(EDITOR_FILES).every(([path, text]) => {
            const file = join(folder, path);
            return existsSync(file) && readFileSync(file, "utf8") === text;
        });
    }
}
