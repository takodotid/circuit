import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Migrate } from "../src/cli/migrate";

// Changes each `<name>.v0.json` of the folder into `<name>.v1.json` for the tests.
if (import.meta.main) {
    const folder = process.argv[2]!;
    for (const file of readdirSync(folder).filter((f) => f.endsWith(".v0.json"))) {
        const id = file.replace(/\.v0\.json$/, "");
        const device = JSON.parse(readFileSync(join(folder, file), "utf8"));
        const v1 = Migrate.device(device, id.split("--")[0]!, (name, pem) => {
            const path = `${id}.${name}.pem`;
            writeFileSync(join(folder, path), pem);
            return path;
        });
        writeFileSync(join(folder, `${id}.v1.json`), `${JSON.stringify(v1, null, 2)}\n`);
    }
}
