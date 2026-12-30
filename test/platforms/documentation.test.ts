import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMING_SOON } from "../../docs/.vitepress/theme/home/coming-soon";
import { MODELS } from "../../src/config/models";
import { Platforms } from "../../src/platforms";

const root = join(import.meta.dir, "..", "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

const platforms = read("docs/reference/platforms.md");
const readme = read("README.md");
const homePage = read("docs/.vitepress/theme/home/home-content.ts");
const { default: website } = await import(join(root, "docs/.vitepress/config.ts"));

const rowOf = (name: string) => platforms.split("\n").find((line) => line.startsWith(`| \`${name}\``)) ?? "";

describe.each(Platforms.all().map((platform) => [platform.name, platform] as const))("the documentation of %s", (name, platform) => {
    test("gives its versions and its models in the table of platforms", () => {
        const [, , , versions, devices] = rowOf(name)
            .split("|")
            .map((cell) => cell.trim());

        expect(versions).toBe(platform.os.versions);
        expect(Object.keys(MODELS[name]).filter((model) => !devices!.includes(model))).toEqual([]);
    });

    test("has a page in the menu, a row on the home page, and its name in the README", () => {
        const menu = JSON.stringify(website.themeConfig.sidebar);
        const title = /\[([^\]]+)\]/.exec(rowOf(name))![1]!;

        expect(menu).toContain(`"/reference/${name}"`);
        expect(homePage).toContain(`platform: "${name}"`);
        expect(readme).toContain(title);
    });
});

test("each platform that Circuit does not have at this time has an issue, and has no adapter", () => {
    for (const { name, model, issue } of COMING_SOON) {
        const row = platforms.split("\n").find((line) => line.startsWith(`| ${name} `));

        expect(row).toContain(model);
        expect(row).toContain(`https://github.com/takodotid/circuit/issues/${issue}`);
        expect(readme).toContain(name);
        expect(Platforms.all().map((platform) => platform.os.name)).not.toContain(name);
    }
});
