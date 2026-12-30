import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checks } from "../../src/checks";
import { EditorTypes } from "../../src/cli/editor-types";
import { Project } from "../../src/project";
import { COMPILER_TIMEOUT_MS, COMPILERS, compilerErrors } from "../compiler";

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

    test("no file has the name of the tenant", () => expect(withoutTerramix).not.toContain("terramix"));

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

    test("no file has the names of the members", () => {
        expect(withoutMembers).not.toContain("cloudflare");
        expect(withoutMembers).not.toContain("google");
    });

    test("circuit validate finds no problems", async () => {
        const read = await Project.read(folder);
        const findings = read.networks.flatMap((network) => Checks.run(Object.values(network.devices), network.settings.checks));

        expect(findings).toEqual([]);
        expect(JSON.stringify(read.networks[0]!.devices)).not.toContain("Cloudflare, AS13335");
        expect(JSON.stringify(read.networks[0]!.devices)).not.toContain("Google, AS15169");
    });
});

for (const compiler of Object.keys(COMPILERS) as (keyof typeof COMPILERS)[]) {
    test(
        `all projects agree with the types of the editor, in ${compiler}`,
        () => {
            const projects = readdirSync(scratch).map((name) => join(scratch, name));
            expect(projects).toHaveLength(readdirSync(examples).length + 2);
            expect(compilerErrors(compiler, projects)).toBe("");
        },
        COMPILER_TIMEOUT_MS
    );
}
