import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Format } from "../../src/cli/format";
import { circuit, newFolder } from "./terminal";

let root = "";
afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
});

const messy = "export const as64500 = circuit({asn:64500,sites:{\"site-a\":{description:'Jakarta'}}})\n";

test("a file gets the style of the `.editorconfig` that Circuit writes in a new project", async () => {
    root = mkdtempSync(join(tmpdir(), "circuit-fmt-"));
    writeFileSync(join(root, ".editorconfig"), Format.EDITORCONFIG);

    expect(Format.style(root)).toEqual({ useTabs: false, tabWidth: 4, printWidth: 140, endOfLine: "lf" });
    const out = await Format.text(messy, "circuit.ts", Format.style(root));
    expect(out).toBe('export const as64500 = circuit({ asn: 64500, sites: { "site-a": { description: "Jakarta" } } });\n');
});

test("Circuit reads only the sections that apply to a TypeScript file", () => {
    const settings = Format.editorconfig(
        "root = true\n[*]\nindent_size = 2\n[*.md]\nindent_size = 8\n[*.{ts,json}]\nmax_line_length = 100 # comment\n"
    );
    expect(settings).toEqual({ indent_size: "2", max_line_length: "100" });
});

test("the settings of `.editorconfig` become the same Prettier settings as in Prettier", () => {
    root = mkdtempSync(join(tmpdir(), "circuit-fmt-"));
    writeFileSync(
        join(root, ".editorconfig"),
        "[*]\nindent_style = tab\nindent_size = 4\ntab_width = 8\nmax_line_length = off\nquote_type = single\n"
    );
    expect(Format.style(root)).toEqual({ useTabs: true, tabWidth: 8, printWidth: Number.POSITIVE_INFINITY, singleQuote: true });

    writeFileSync(join(root, ".editorconfig"), "[*]\nindent_size = 2\n");
    expect(Format.style(root)).toEqual({ tabWidth: 2 });
});

test("the settings of `.prettierrc.json` replace those of `.editorconfig`", async () => {
    root = mkdtempSync(join(tmpdir(), "circuit-fmt-"));
    writeFileSync(join(root, ".prettierrc.json"), JSON.stringify({ singleQuote: true }));

    const out = await Format.text(messy, "circuit.ts", Format.style(root));
    expect(out).toContain("'site-a'");
});

test("`fmt` writes all TypeScript files of the project, but not those in `.circuit`", async () => {
    root = mkdtempSync(join(tmpdir(), "circuit-fmt-"));
    mkdirSync(join(root, "sites", "site-a"), { recursive: true });
    mkdirSync(join(root, ".circuit", "types"), { recursive: true });
    writeFileSync(join(root, ".editorconfig"), Format.EDITORCONFIG);
    writeFileSync(join(root, "circuit.ts"), messy);
    writeFileSync(join(root, ".circuit", "types", "x.ts"), messy);

    expect(Format.files(root).map((file) => file.replaceAll("\\", "/"))).toEqual(["circuit.ts"]);

    await Format.run(root, [], false);
    expect(readFileSync(join(root, "circuit.ts"), "utf8")).toContain('{ asn: 64500, sites: { "site-a": { description: "Jakarta" } } }');
    expect(readFileSync(join(root, ".circuit", "types", "x.ts"), "utf8")).toBe(messy);
});

test("the nearest `.editorconfig` has priority, and `root = true` stops the search", () => {
    root = mkdtempSync(join(tmpdir(), "circuit-fmt-"));
    const inner = join(root, "inner");
    mkdirSync(inner);
    writeFileSync(join(root, ".editorconfig"), "root = true\n[*]\nindent_size = 2\nmax_line_length = 100\n");

    writeFileSync(join(inner, ".editorconfig"), "[*]\nindent_size = 8\n");
    expect(Format.style(inner)).toEqual({ tabWidth: 8, printWidth: 100 });

    writeFileSync(join(inner, ".editorconfig"), "root = true\n[*]\nindent_size = 8\n");
    expect(Format.style(inner)).toEqual({ tabWidth: 8 });
});

describe("`circuit fmt`", () => {
    const project = () => {
        const folder = newFolder({
            ".editorconfig": Format.EDITORCONFIG,
            "circuit.ts": messy,
            "sites/lab/site.ts": "export const x = 1;\n",
        });
        root = folder;
        return folder;
    };

    test("shows the number of files that it formatted, and then finds no incorrect file", async () => {
        const folder = project();
        const first = await circuit(folder, ["fmt"]);
        expect(first.output).toContain("✔ Circuit formatted 1 of 2 file(s).");
        expect((await circuit(folder, ["fmt"])).output).toContain("✔ 2 file(s), all with the correct format.");
        expect((await circuit(folder, ["fmt", "--check"])).output).toContain("✔ 2 file(s), all with the correct format.");
    });

    test("with `--check`, shows each incorrect file, does not change it, and stops", async () => {
        const folder = project();
        const { output, exitCode } = await circuit(folder, ["fmt", "--check"]);
        expect(output).toContain("circuit.ts has an incorrect format");
        expect(output).toContain("The format of 1 file(s) is incorrect. Run `circuit fmt`.");
        expect(exitCode).toBe(1);
        expect(readFileSync(join(folder, "circuit.ts"), "utf8")).toBe(messy);
    });

    test("shows the file and the cause if the file is not correct TypeScript", async () => {
        const folder = project();
        writeFileSync(join(folder, "circuit.ts"), "export const = 1;\n");
        const { output, exitCode } = await circuit(folder, ["fmt", "circuit.ts"]);
        expect(output).toContain("circuit.ts: ");
        expect(output).toContain("(1:14)");
        expect(exitCode).toBe(1);
    });
});

test("Circuit reads `root = true` only before the first section", () => {
    expect(Format.isRoot("# root = true\n[*]\nroot = true\n")).toBe(false);
    expect(Format.isRoot("\n; text\n")).toBe(false);
});
