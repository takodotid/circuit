import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Adapter } from "../config/adapter";

export class AdapterIssue {
    private static readonly NEW_ISSUE = "https://github.com/takodotid/circuit/issues/new";
    private static readonly JSON_INDENT = 4;
    /** GitHub does not accept a longer issue. */
    private static readonly MAXIMUM_CHARS = 65_536;

    constructor(
        private readonly root: string,
        private readonly adapter: Adapter
    ) {}

    get file(): string {
        return `.circuit/cache/share/${this.adapter.name}.md`;
    }

    get link(): string {
        return `${AdapterIssue.NEW_ISSUE}?title=${encodeURIComponent(`Add ${this.adapter.os}`)}`;
    }

    write(): { tooLong: boolean } {
        const text = this.text();
        mkdirSync(dirname(join(this.root, this.file)), { recursive: true });
        writeFileSync(join(this.root, this.file), text);
        return { tooLong: text.length > AdapterIssue.MAXIMUM_CHARS };
    }

    private sources(): string[] {
        const folder = join("adapters", this.adapter.name);
        return readdirSync(join(this.root, folder), { recursive: true, encoding: "utf8" })
            .filter((file) => file.endsWith(".ts"))
            .toSorted()
            .map((file) => join(folder, file).replaceAll("\\", "/"));
    }

    private text(): string {
        const { os, models, keys } = this.adapter;
        const code = (type: string, text: string) => `\`\`\`${type}\n${text.trimEnd()}\n\`\`\``;
        return `${[
            `This is an adapter for ${os}, from a project that uses it.`,
            `## Models\n\n${Object.keys(models)
                .map((model) => `- ${model}`)
                .join("\n")}`,
            ...(keys === undefined
                ? []
                : [
                      `## Functions that the language does not have\n\nThe adapter adds these keys:\n\n${code("json", JSON.stringify(keys, null, AdapterIssue.JSON_INDENT))}`,
                  ]),
            "## Tests\n\nWrite which of these commands you used on a real device, and the result: `circuit diff`, `circuit apply`, and the rollback.",
            `## Files\n\n${this.sources()
                .map((file) => `### ${file}\n\n${code("ts", readFileSync(join(this.root, file), "utf8"))}`)
                .join("\n\n")}`,
        ].join("\n\n")}\n`;
    }
}
