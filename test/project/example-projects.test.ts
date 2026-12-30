import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checks } from "../../src/checks";
import { EditorTypes } from "../../src/cli/editor-types";
import { Project } from "../../src/project";

const COMPILER_TIMEOUT_MS = 30_000;
const root = join(import.meta.dir, "..", "..");
const examples = join(root, "examples");
const scratch = mkdtempSync(join(tmpdir(), "circuit-example-projects-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

for (const name of readdirSync(examples)) {
    describe(name, () => {
        const folder = join(scratch, name);
        cpSync(join(examples, name), folder, { recursive: true });
        EditorTypes.write(folder);
        writeFileSync(join(folder, "tsconfig.json"), EditorTypes.TSCONFIG);

        for (const [version, tsc] of [
            ["7", join(root, "node_modules", "typescript", "bin", "tsc")],
            ["6", join(root, "node_modules", "typescript-6", "bin", "tsc")],
        ] as const) {
            test(
                `the project agrees with the types of the editor, in TypeScript ${version}`,
                () => {
                    const run = spawnSync("bun", [tsc, "--noEmit", "-p", folder], { encoding: "utf8" });
                    expect(run.stdout + run.stderr).toBe("");
                },
                COMPILER_TIMEOUT_MS
            );
        }

        test("circuit validate finds no problems", async () => {
            const read = await Project.read(folder);
            const findings = read.networks.flatMap((network) => Checks.run(Object.values(network.devices), network.settings.checks));

            expect(read.warnings).toEqual([]);
            expect(findings).toEqual([]);
        });
    });
}

describe("colocation with no tenant", () => {
    const folder = join(scratch, "colocation-no-tenant");
    cpSync(join(examples, "colocation"), folder, { recursive: true });
    const index = join(folder, "tenants", "index.ts");
    const withTerramix = readFileSync(index, "utf8");
    const withoutTerramix = withTerramix
        .replace('import { terramix } from "./terramix";\n\n', "")
        .replace("merge([empty, terramix])", "merge([empty])");
    writeFileSync(index, withoutTerramix);
    EditorTypes.write(folder);
    writeFileSync(join(folder, "tsconfig.json"), EditorTypes.TSCONFIG);

    test(
        "the project agrees with the types of the editor",
        () => {
            expect(withoutTerramix).not.toContain("terramix");

            const run = spawnSync("bun", [join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", folder], {
                encoding: "utf8",
            });
            expect(run.stdout + run.stderr).toBe("");
        },
        COMPILER_TIMEOUT_MS
    );

    test("circuit validate finds no problems", async () => {
        const read = await Project.read(folder);
        const findings = read.networks.flatMap((network) => Checks.run(Object.values(network.devices), network.settings.checks));

        expect(findings).toEqual([]);
        expect(JSON.stringify(read.networks[0]!.devices)).not.toContain("terramix");
    });
});

describe("internet exchange with no member", () => {
    const folder = join(scratch, "internet-exchange-no-member");
    cpSync(join(examples, "internet-exchange"), folder, { recursive: true });
    const index = join(folder, "members", "index.ts");
    const withMembers = readFileSync(index, "utf8");
    const withoutMembers = withMembers
        .replace('import { cloudflare } from "./cloudflare";\nimport { google } from "./google";\n\n', "")
        .replace("merge([empty, cloudflare, google])", "merge([empty])");
    writeFileSync(index, withoutMembers);
    EditorTypes.write(folder);
    writeFileSync(join(folder, "tsconfig.json"), EditorTypes.TSCONFIG);

    test(
        "the project agrees with the types of the editor",
        () => {
            expect(withoutMembers).not.toContain("cloudflare");
            expect(withoutMembers).not.toContain("google");

            const run = spawnSync("bun", [join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", folder], {
                encoding: "utf8",
            });
            expect(run.stdout + run.stderr).toBe("");
        },
        COMPILER_TIMEOUT_MS
    );

    test("circuit validate finds no problems", async () => {
        const read = await Project.read(folder);
        const findings = read.networks.flatMap((network) => Checks.run(Object.values(network.devices), network.settings.checks));

        expect(findings).toEqual([]);
        expect(JSON.stringify(read.networks[0]!.devices)).not.toContain("Cloudflare, AS13335");
        expect(JSON.stringify(read.networks[0]!.devices)).not.toContain("Google, AS15169");
    });
});
