import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const examples = fileURLToPath(new URL("../../../examples/", import.meta.url));

function filesOf(folder: string, prefix = ""): string[] {
    const entries = readdirSync(join(examples, folder, prefix), { withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => `${prefix}${entry.name}`);
    const folders = entries.filter((entry) => entry.isDirectory()).flatMap((entry) => filesOf(folder, `${prefix}${entry.name}/`));

    return [...files.sort(), ...folders];
}

export default {
    watch: ["../../../examples/**"],
    load: () => Object.fromEntries(readdirSync(examples).map((name) => [name, filesOf(name)])),
};

declare const data: Record<string, string[]>;
export { data };
