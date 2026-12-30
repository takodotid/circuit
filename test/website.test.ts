import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { BrowserCode } from "./browser-code";

const root = join(import.meta.dir, "..");
const site = join(root, "docs/.vitepress");
const scratch = mkdtempSync(join(tmpdir(), "circuit-website-"));
const read = (file: string) => readFileSync(join(root, file), "utf8");

const { default: config } = await import(join(site, "config.ts"));
const { Seo } = await import(join(site, "seo.ts"));
const { Fields } = await import(join(site, "fields.ts"));
const { Install } = await import(join(site, "theme/install.ts"));
const { Progress } = await import(join(site, "theme/academy/progress.ts"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test("the menu in the documents has the entries of the circuit command", async () => {
    const page = await BrowserCode.render("docs/.vitepress/theme/diagrams/MenuDiagram.vue");
    const shown = page
        .all("text")
        .map((line) => line.content.replace(/^│ [●○] /, ""))
        .slice(2);

    const command = read("src/cli/index.ts");
    const menu = command.slice(command.indexOf('heading("Core")'));
    const entries = [...menu.slice(0, menu.indexOf("]);")).matchAll(/heading\("([^"]+)"\)|label: "([^"]+)"(?:, hint: "([^"]+)")?/g)];
    const expected = entries.flatMap(([, heading, label, hint]) => (heading ? [`│ ── ${heading} ──`] : [label!, ...(hint ? [hint] : [])]));

    expect(expected.length).toBeGreaterThan(20);
    expect(shown).toEqual(expected);
});

test("each page that moved sends the reader to a page that the website has", () => {
    config.buildEnd({ outDir: scratch });
    const moved = [...new Bun.Glob("**/*.html").scanSync(scratch)];
    expect(moved.length).toBeGreaterThan(5);

    for (const file of moved) {
        const target = /rel="canonical" href="([^"#]+)/.exec(readFileSync(join(scratch, file), "utf8"))![1]!;
        const page = target.endsWith("/") ? `${target}index.md` : `${target}.md`;
        expect(existsSync(join(root, "docs", page)), `${file} -> ${target}`).toBe(true);
    }
});

test("a code sample does not show the region comments", () => {
    const md = { renderer: { rules: { fence: (tokens: { content: string }[], index: number) => tokens[index]!.content } } };
    config.markdown.preConfig(md);

    const token = { content: "// #region vlans\nvlans: {},\n    // #endregion vlans\n// a comment\n" };
    expect(md.renderer.rules.fence([token], 0)).toBe("vlans: {},\n// a comment\n");
});

test("the containers have the titles NOTE and CAUTION", () => {
    expect(config.markdown.container).toEqual({ infoLabel: "NOTE", tipLabel: "NOTE", warningLabel: "CAUTION" });
});

test("the description of a page is the start of its first paragraph", () => {
    const describe = (text: string) => {
        const file = join(scratch, "page.md");
        writeFileSync(file, text);
        return Seo.describe(file);
    };

    expect(
        describe("---\nname: x\n---\n\n# Title\n\n::: info\nThis is a note.\n:::\n\nWrite `a.b. c` in the [file](/x). Then stop.\n")
    ).toBe("Write a.b. c in the file. Then stop.");
    expect(describe("Circuit reads it. It has these parts:\n")).toBe("Circuit reads it.");
    expect(describe(`Short sentence. ${"word ".repeat(40)}end.\n`)).toBe("Short sentence.");

    const cut = describe(`${"word ".repeat(40)}end.\n`)!;
    expect(cut.length).toBeLessThanOrEqual(160);
    expect(cut).toEndWith("word...");
});

test("a page of fields has no edit link, because its text comes from src/config/", () => {
    const template = read("docs/reference/fields/[group].md");
    expect(template).toStartWith("---\neditLink: false\n---\n");
});

test("each group of fields has a page, and no table has the same row two times", () => {
    const pages: { params: { group: string }; content: string }[] = Fields.pages();
    expect(Fields.SIDEBAR.map(({ link }: { link: string }) => link)).toEqual(
        pages.map(({ params }) => `/reference/fields/${params.group}`)
    );

    for (const { params, content } of pages) {
        const tables = content.split(/^## /m).map((section) => section.split("\n").filter((line) => line.startsWith("| `")));
        expect(tables.flat().length, params.group).toBeGreaterThan(0);
        for (const rows of tables) expect(rows).toEqual([...new Set(rows)]);
    }
});

test("the image for a shared link has the size and the title that the website gives for it", async () => {
    const page = { relativePath: "index.md", title: "Circuit", description: "", frontmatter: {} };
    const site = { hostname: "https://circuit.example", name: "Circuit", description: "", sidebar: [] };
    const tags: [string, { property?: string; content?: string }][] = Seo.head(page, site);
    const valueOf = (property: string) => tags.find(([, tag]) => tag.property === property)?.[1].content;

    const image = readFileSync(join(root, "docs/public/og.png"));
    const PNG_WIDTH_AT = 16;
    const PNG_HEIGHT_AT = 20;
    expect([image.readUInt32BE(PNG_WIDTH_AT), image.readUInt32BE(PNG_HEIGHT_AT)].map(String)).toEqual([
        valueOf("og:image:width")!,
        valueOf("og:image:height")!,
    ]);

    const home = await BrowserCode.render("docs/.vitepress/theme/home/HomeOpening.vue");
    const title = home.all("h1")[0]!.all("span");
    expect(valueOf("og:image:alt")).toContain(title.map((line) => line.content).join(" "));
});

test("the install tabs have the commands of the documents", () => {
    const documents = read("README.md") + read("docs/guide/install.md");
    for (const { command } of Install.SYSTEMS) expect(documents).toContain(`\`${command}\``);
});

test("the script that locks a lesson gives the same result as the page", () => {
    const [level] = Progress.GATED;
    const passes = [{}, ...Progress.GATED.map((passed: string) => ({ [passed]: 1 }))];

    for (const slug of ["beginner", ...Progress.GATED]) {
        for (const passed of passes) {
            const classes: string[] = [];
            runInNewContext(Progress.LOCK_SCRIPT, {
                location: { pathname: `/academy/${slug}/lesson` },
                localStorage: { getItem: () => JSON.stringify(passed) },
                document: { documentElement: { classList: { add: (name: string) => classes.push(name) } } },
            });
            expect(classes.length === 0, `${slug} ${JSON.stringify(passed)}`).toBe(Progress.isOpen(slug, passed));
        }
    }
    expect(Progress.isOpen(level, {})).toBe(false);
    expect(Progress.normalize("/academy/index.html")).toBe("/academy/");
});
