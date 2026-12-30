import MarkdownIt from "markdown-it";
import type { Token } from "markdown-it";
import ts from "typescript-6";
import { parse as parseVue } from "vue/compiler-sfc";

export type Kind = "prose" | "step" | "item" | "heading" | "note" | "caution" | "comment" | "documentation" | "interface";

export type Passage = { line: number; kind: Kind; text: string; inside?: boolean };

type VueNode = {
    type: number;
    content?: unknown;
    tag?: string;
    loc: { start: { line: number }; source: string };
    children?: VueNode[];
    props?: { name: string; type: number; value?: { content: string } }[];
};

const VUE = { text: 2, comment: 3, attribute: 6 } as const;
const READ_ATTRIBUTES = new Set([
    "title",
    "label",
    "placeholder",
    "aria-label",
    "alt",
    "description",
    "hint",
    "text",
    "caption",
    "summary",
]);
const markdown = new MarkdownIt({ html: true });

/** The word that replaces code, a value, or a quotation. */
export const FIXED = "Xcode";

const lineOf = (text: string, at: number) => text.slice(0, at).split("\n").length;
const isFixedComment = (text: string) => /^\s*#(end)?region\b|^\s*v?\d+(\.\d+)*\s*$/.test(text);

const withoutMarks = (comment: string) =>
    comment
        .replace(/^\/\*+|\*\/$/g, "")
        .replace(/^\s*(?:\/\/+|\*|#+) ?/gm, "")
        .replace(/@(?:param|returns?|example|see|deprecated)\b/g, "")
        .replace(/\{@link ([^}]+)\}/g, "`$1`");

const commentPassages = (comment: string, line: number, kind: Kind, inside = false): Passage[] =>
    isFixedComment(withoutMarks(comment))
        ? []
        : markdownPassages(withoutMarks(comment)).map((passage) => ({ ...passage, line: line + passage.line - 1, kind, inside }));

const inlineText = (token: Token) =>
    (token.children ?? [])
        .map((child) => {
            if (child.type === "code_inline") return FIXED;
            if (child.type === "softbreak" || child.type === "hardbreak") return " ";
            return child.type === "text" ? child.content : "";
        })
        .join("");

const CODE = new Set(["ts", "js", "vue", "yaml", "yml", "sh", "bash", "ini", "toml"]);

const NOTES = new Set(["tip", "info", "note"]);
const CAUTIONS = new Set(["warning", "danger", "caution"]);

const markdownPassages = (source: string): Passage[] => {
    const offset = /^---\n[\s\S]*?\n---\n/.exec(source)?.[0] ?? "";
    const body = source
        .slice(offset.length)
        .replace(/^([ \t]*):::+ *(\w*).*$/gm, "$1<!--$2-->")
        .replace(/^[ \t]*(<<< .*|\[\[toc\]\])$|\s*\{#[\w-]+\}[ \t]*$/gm, "");
    const start = offset.split("\n").length - 1;

    const found: Passage[] = [...offset.matchAll(/^\s*-? ?(?:description|tagline|details|text): ["']?(.+?)["']?$/gm)].map((match) => ({
        line: lineOf(offset, match.index),
        kind: "prose",
        text: match[1]!,
    }));
    for (const title of source.matchAll(/^[ \t]*:::+ *\w+ +(?!\{)(.+)$/gm))
        found.push({ line: lineOf(source, title.index), kind: "heading", text: title[1]! });
    const lists: string[] = [];
    let heading = false;
    let note = false;
    let caution = false;
    let row = 0;
    for (const token of markdown.parse(body, {})) {
        if (token.type === "ordered_list_open") lists.push("step");
        if (token.type === "bullet_list_open") lists.push("item");
        if (token.type.endsWith("_list_close")) lists.pop();
        if (token.type === "heading_open") heading = true;
        if (token.type === "heading_close") heading = false;

        const container = /^\s*<!--(\w*)-->/.exec(token.type === "html_block" ? token.content : "");
        if (container) {
            note = NOTES.has(container[1]!);
            caution = CAUTIONS.has(container[1]!);
        }

        row = token.map?.[0] ?? row;
        const line = start + row + 1;
        const language = token.info.split(/[\s{[]/)[0]!;
        if (token.type === "fence" && CODE.has(language)) found.push(...passagesOf(`sample.${language}`, token.content, line + 1));
        if (token.type !== "inline") continue;

        const list = lists.at(-1) as Kind | undefined;
        const block: Kind = caution ? "caution" : note ? "note" : "prose";
        found.push({ line, kind: heading ? "heading" : (list ?? block), text: inlineText(token) });
        caution = false;
    }

    return found;
};

const insideFunction = (node: ts.Node): boolean => {
    for (let at: ts.Node | undefined = node; at; at = at.parent) if (ts.isBlock(at) && ts.isFunctionLike(at.parent)) return true;
    return false;
};

const MOST_WORDS_OF_A_LABEL = 3;
const isDeviceCommand = (text: string) => /^Xcode[a-z]{3,}/.test(text);
const isSvgPath = (text: string) => /^M-?[\d.]+[ ,-]/.test(text);
const isSentence = (text: string) =>
    /^[A-Z]/.test(text.trim()) &&
    !isDeviceCommand(text) &&
    !isSvgPath(text) &&
    (text.match(/[A-Za-z]{2,}/g) ?? []).length > MOST_WORDS_OF_A_LABEL &&
    !/^\s*[A-Z]+ [\w-]+ /.test(text);

const DEVICE_COMMENT = /^(?:comments?|description|[A-Z_]+_COMMENT)$/;
const nameOf = (node: ts.Node): string | undefined => {
    if ((ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && !ts.isComputedPropertyName(node.name)) return node.name.text;
    const [first] = ts.isCallExpression(node) ? node.arguments : [];
    return first && ts.isStringLiteral(first) ? first.text : undefined;
};
const isDeviceComment = (node: ts.Node): boolean => {
    for (let at = node.parent; ts.isExpression(at) || ts.isPropertyAssignment(at) || ts.isPropertyDeclaration(at); at = at.parent)
        if (DEVICE_COMMENT.test(nameOf(at) ?? "")) return true;
    return false;
};

const codePassages = (file: string, source: string, first: number): Passage[] => {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const language = /(^|\/)src\/config\//.test(file);
    const strings = /^(?:src|scripts|docs\/\.vitepress)\//.test(file);
    const platform = file.startsWith("src/platforms/");
    const tests = file.startsWith("test/");
    const seen = new Set<number>();
    const found: Passage[] = [];

    const read = (node: ts.Node) => {
        const ranges = [
            ...(ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []),
            ...(ts.getTrailingCommentRanges(source, node.end) ?? []),
        ];
        for (const { pos, end } of ranges) {
            if (seen.has(pos) || source.startsWith("#!", pos)) continue;
            seen.add(pos);
            const comment = source.slice(pos, end);
            const kind = language && comment.startsWith("/**") ? "documentation" : "comment";
            found.push(...commentPassages(comment, first - 1 + lineOf(source, pos), kind, insideFunction(node)));
        }

        const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
        const text = ts.isTemplateExpression(node)
            ? node.head.text + node.templateSpans.map((span) => FIXED + span.literal.text).join("")
            : literal;
        if (strings && text && !(platform && isDeviceComment(node)) && isSentence(text)) {
            const shown = markdownPassages(text).map((passage) => ({ ...passage, kind: "interface" as const }));
            found.push(...shown.map((passage) => ({ ...passage, line: first - 1 + lineOf(source, node.getStart()) })));
        }

        if (tests && ts.isCallExpression(node) && /^(?:test|describe)\b/.test(node.expression.getText(tree))) {
            const [title] = node.arguments;
            if (title && ts.isStringLiteralLike(title))
                found.push({
                    line: first - 1 + lineOf(source, title.getStart()),
                    kind: "heading",
                    text: title.text.replace(/`[^`]*`/g, FIXED),
                });
        }

        node.getChildren(tree).forEach(read);
    };
    read(tree);

    return found;
};

const textOf = ({ content }: VueNode) => (typeof content === "string" ? content : "");

const vuePassages = (file: string, source: string): Passage[] => {
    const { descriptor } = parseVue(source, { filename: file, templateParseOptions: { comments: true } });
    const found: Passage[] = [];

    const read = (node: VueNode) => {
        const line = node.loc.start.line;
        if (node.type === VUE.comment) found.push(...commentPassages(textOf(node), line, "comment"));
        for (const prop of node.props ?? []) {
            if (prop.type === VUE.attribute && READ_ATTRIBUTES.has(prop.name) && isSentence(prop.value?.content ?? ""))
                found.push({ line, kind: "interface", text: prop.value!.content });
        }

        const inline = (child: VueNode): string => {
            if (child.type === VUE.text) return textOf(child);
            if (["code", "kbd", "pre"].includes(child.tag ?? "")) return ` ${FIXED} `;
            if (!child.tag) return child.type === VUE.comment ? "" : FIXED;
            return ["a", "b", "strong", "em", "i", "span"].includes(child.tag) ? (child.children ?? []).map(inline).join("") : "\n\n";
        };
        const children = node.children ?? [];
        if (children.some((child) => child.type === VUE.text && textOf(child).trim())) {
            for (const text of children.map(inline).join("").split("\n\n"))
                if (isSentence(text)) found.push({ line, kind: "interface", text });
        }
        children.forEach(read);
    };
    if (descriptor.template?.ast) read(descriptor.template.ast as unknown as VueNode);

    for (const script of [descriptor.script, descriptor.scriptSetup]) {
        if (script) found.push(...codePassages(file.replace(/\.vue$/, ".ts"), script.content, script.loc.start.line));
    }
    for (const style of descriptor.styles) found.push(...stylePassages(style.content, style.loc.start.line));

    return found;
};

const stylePassages = (source: string, first: number): Passage[] =>
    [...source.matchAll(/\/\*[\s\S]*?\*\//g)].flatMap((match) =>
        commentPassages(match[0], first - 1 + lineOf(source, match.index), "comment")
    );

const htmlPassages = (source: string): Passage[] =>
    [...source.matchAll(/<!--([\s\S]*?)-->/g)].flatMap((match) => commentPassages(match[1]!, lineOf(source, match.index), "comment"));

const hashPassages = (source: string, first: number): Passage[] =>
    [...source.matchAll(/(?:^[ \t]*#(?!!).*(?:\n|$))+|(?<=\S[ \t]+)#(?=\s).*$/gm)].flatMap((match) =>
        commentPassages(match[0].trimEnd(), first - 1 + lineOf(source, match.index), "comment")
    );

const INSTALLER = /(?:^|\/)install(?:\.ps1)?$/;

/** The messages that a user reads in the terminal. */
const installerPassages = (source: string): Passage[] =>
    [...source.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)].flatMap((match) => {
        const text = (match[1] ?? match[2]!).replace(/\\n/g, "").replace(/\$\([^)]*\)|\$\w+|%s/g, FIXED);
        return isSentence(text) ? [{ line: lineOf(source, match.index), kind: "interface" as const, text }] : [];
    });

/** GitHub shows the name of each step in the log of a workflow. */
const stepPassages = (source: string): Passage[] =>
    [...source.matchAll(/^ *- name: (.+)$/gm)].map((match) => ({
        line: lineOf(source, match.index),
        kind: "heading",
        text: match[1]!.replace(/`[^`]*`/g, FIXED),
    }));

const packagePassages = (source: string): Passage[] =>
    [...source.matchAll(/^ {4}"description": "(.+)",?$/gm)].map((match) => ({
        line: lineOf(source, match.index),
        kind: "prose",
        text: match[1]!,
    }));

export const passagesOf = (file: string, source: string, first = 1): Passage[] => {
    if (file === "package.json") return packagePassages(source);
    if (file.endsWith(".md")) return [...markdownPassages(source), ...htmlPassages(source)];
    if (file.endsWith(".vue")) return first === 1 ? vuePassages(file, source) : [];
    if (/\.(ts|js|mjs|json)$/.test(file)) return codePassages(file, source, first);
    if (file.endsWith(".css")) return stylePassages(source, first);
    if (file.endsWith(".html")) return htmlPassages(source);
    if (/\.github\/workflows\/.*\.yml$/.test(file)) return [...hashPassages(source, first), ...stepPassages(source)];
    if (INSTALLER.test(file)) return [...hashPassages(source, first), ...installerPassages(source)];
    return hashPassages(source, first);
};
