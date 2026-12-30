import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditorTypes } from "../../src/cli/editor-types";
import { Project } from "../../src/project";
import type { ProjectRead } from "../../src/project";
import { Fixtures } from "../fixtures";

const COMPILER_TIMEOUT_MS = 30_000;
const folder = mkdtempSync(join(tmpdir(), "circuit-examples-"));
let read: ProjectRead;

beforeAll(async () => {
    const names = Fixtures.names();
    const sites = [...new Set(names.map((name) => name.split("--")[0]!))];

    const network = (site: string) => site.replaceAll("-", "_");
    writeFileSync(
        join(folder, "circuit.ts"),
        sites
            .map((site) => `export const ${network(site)} = circuit({ asn: 64500, sites: { "${site}": { description: "${site}" } } });\n`)
            .join("")
    );

    for (const name of names) {
        const [site, device] = name.split("--") as [string, string];
        mkdirSync(join(folder, "sites", site), { recursive: true });
        writeFileSync(
            join(folder, "sites", site, `${device}.ts`),
            `import { ${network(site)} } from "../../circuit";\n\nexport default ${network(site)}.device(${JSON.stringify(Fixtures.device(name), null, 4)});\n`
        );
    }

    cpSync(Fixtures.FOLDER, folder, { recursive: true, filter: (source) => !/\.(json|txt)$/.test(source) });

    EditorTypes.write(folder);
    writeFileSync(join(folder, "tsconfig.json"), EditorTypes.TSCONFIG);
    read = await Project.read(folder);
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

for (const [version, tsc] of [
    ["7", join(import.meta.dir, "..", "..", "node_modules", "typescript", "bin", "tsc")],
    ["6", join(import.meta.dir, "..", "..", "node_modules", "typescript-6", "bin", "tsc")],
] as const) {
    test(
        `all devices agree with the types of the editor, in TypeScript ${version}`,
        () => {
            const run = spawnSync("bun", [tsc, "--noEmit", "-p", folder], { encoding: "utf8" });
            expect(run.stdout + run.stderr).toBe("");
        },
        COMPILER_TIMEOUT_MS
    );
}

describe("each device in the model is the same as in its file", () => {
    for (const name of Fixtures.names()) {
        test(name, () => {
            const device = Fixtures.device(name);
            const network = read.networks.find((n) => n.name === name.split("--")[0]!.replaceAll("-", "_"))!;
            expect(network.devices[device.name]).toEqual(device);
        });
    }
});
