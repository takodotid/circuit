import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import ts from "typescript-6";
import { Platforms } from "../../src/platforms";

const ROOT = join(import.meta.dir, "../..");
const VALUE = "<value>";
const STARTS_SENTENCE = /^([A-Z0-9`"]|<value>|sFlow |[a-z]\w*[._]\w)/;

function texts(node: ts.Expression): string[] {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map((span) => VALUE + span.literal.text).join("")];
    if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
    if (ts.isParenthesizedExpression(node)) return texts(node.expression);
    return [];
}

function rejections(platform: string): { place: string; text: string }[] {
    return [...new Glob(`src/platforms/${platform}/**/*.ts`).scanSync(ROOT)].flatMap((file) => {
        const source = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
        const found: { place: string; text: string }[] = [];

        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && node.expression.getText(source) === "found.push") {
                const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
                for (const text of node.arguments.flatMap(texts)) found.push({ place: `${file}:${line}`, text });
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
        return found;
    });
}

const isKey = (text: string) => !/[,:;]|\.$|\.\s/.test(text);
const isKeyWithCondition = (text: string) => !/[:;]|\.$|\.\s/.test(text);

const isKeyWithSentences = (text: string) => {
    const [key, ...rest] = text.split(": ");
    const sentences = rest.join(": ");
    return isKeyWithCondition(key!) && STARTS_SENTENCE.test(sentences) && /([.]|<value>)$/.test(sentences);
};

describe("a message that rejects a config is a key, or a key and full sentences", () => {
    for (const platform of Platforms.names()) {
        test(platform, () => {
            const all = rejections(platform);
            expect(all.length).toBeGreaterThan(0);
            expect(
                all.filter(({ text }) => !isKey(text) && !isKeyWithSentences(text)).map(({ place, text }) => `${place} ${text}`)
            ).toEqual([]);
        });
    }
});
