import ts from "typescript-6";

export type Comment = { line: number; text: string; inside: boolean; onDeclaration: boolean; pos: number; end: number };

const LIMIT = { words: 20, sentences: 1, linesForEach: 50 } as const;

const EXCERPT_OR_VERSION = /^#(?:end)?region [\w-]+$|^v?\d+(?:\.\d+)*$/;
const DIRECTIVE =
    /\b(?:oxlint|eslint|biome|prettier|vale|shellcheck|knip|c8|v8|istanbul)[- ](?:disable|enable|ignore|off|on)\b|@ts-|\bvale \w+\.\w+ =|\bnoqa\b/;
const DISABLED_CODE = /[;{}]$|^(?:const|let|import|export|return|await|if \()|=>|^<\w+[ >]/;

const lineOf = (text: string, at: number) => text.slice(0, at).split("\n").length;
const wordsOf = (comment: string) =>
    comment
        .replace(/^\/\*+|\*\/$|^<!--|-->$/g, "")
        .replace(/^\s*(?:\/\/+|\*|#(?!(?:end)?region)) ?/gm, "")
        .replace(/\s+/g, " ")
        .trim();

/** Joins the `//` lines that follow each other into one comment. */
const joinLines = (source: string, comments: Comment[]) =>
    comments.reduce<Comment[]>((joined, comment) => {
        const last = joined.at(-1);
        const follows =
            last && comment.text.startsWith("//") && last.text.startsWith("//") && /^\n[ \t]*$/.test(source.slice(last.end, comment.pos));
        if (!follows || EXCERPT_OR_VERSION.test(wordsOf(last.text)) || EXCERPT_OR_VERSION.test(wordsOf(comment.text)))
            return [...joined, comment];
        return [...joined.slice(0, -1), { ...last, text: `${last.text}\n${comment.text}`, end: comment.end }];
    }, []);

const codeComments = (file: string, source: string): Comment[] => {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const found = new Map<number, Comment>();

    const read = (node: ts.Node, inFunction: boolean) => {
        const leading = ts.getLeadingCommentRanges(source, node.getFullStart()) ?? [];
        for (const { pos, end } of [...leading, ...(ts.getTrailingCommentRanges(source, node.end) ?? [])]) {
            if (source.startsWith("#!", pos)) continue;
            const above = ts.isSourceFile(node) || ts.isSourceFile(node.parent) || ts.isClassElement(node) || ts.isTypeElement(node);
            const known = found.get(pos);
            if (known) known.onDeclaration ||= above;
            else
                found.set(pos, {
                    line: lineOf(source, pos),
                    text: source.slice(pos, end),
                    inside: inFunction,
                    onDeclaration: above,
                    pos,
                    end,
                });
        }
        const body = ts.isBlock(node) && ts.isFunctionLike(node.parent);
        node.getChildren(tree).forEach((child) => read(child, inFunction || body));
    };
    read(tree, false);

    return joinLines(
        source,
        [...found.values()].toSorted((a, b) => a.pos - b.pos)
    );
};

const matchComments = (source: string, pattern: RegExp): Comment[] =>
    [...source.matchAll(pattern)].map((match) => ({
        line: lineOf(source, match.index),
        text: match[0].trimEnd(),
        inside: false,
        onDeclaration: true,
        pos: match.index,
        end: match.index + match[0].trimEnd().length,
    }));

export const commentsOf = (file: string, source: string): Comment[] => {
    if (/\.(ts|js|mjs|json)$/.test(file)) return codeComments(file, source);
    if (file.endsWith(".css")) return matchComments(source, /\/\*[\s\S]*?\*\//g);
    if (/\.(html|md)$/.test(file)) return matchComments(source, /<!--[\s\S]*?-->/g);
    if (file.endsWith(".vue")) {
        const scripts = [...source.matchAll(/(<script[^>]*>)([\s\S]*?)<\/script>/g)].flatMap((match) => {
            const start = match.index + match[1]!.length;
            const shift = { line: lineOf(source, start) - 1, at: start };
            return codeComments(`${file}.ts`, match[2]!).map((comment) => ({
                ...comment,
                line: comment.line + shift.line,
                pos: comment.pos + shift.at,
                end: comment.end + shift.at,
            }));
        });
        return [...scripts, ...matchComments(source, /<!--[\s\S]*?-->|(?<=^\s*)\/\*(?!\*)[\s\S]*?\*\//gm)];
    }
    return matchComments(source, /(?:^[ \t]*#(?!!).*(?:\n|$))+|(?<=\S[ \t]+)#(?=\s).*$/gm);
};

const isDocumentation = (file: string, { text }: Comment) => file.startsWith("src/config/") && text.startsWith("/**");
const isForTool = ({ text }: Comment) => EXCERPT_OR_VERSION.test(wordsOf(text));

export const checkComments = (file: string, source: string): string[] => {
    const comments = commentsOf(file, source).filter((comment) => !isForTool(comment) && !isDocumentation(file, comment));

    const wrong = comments.flatMap(({ line, text, inside, onDeclaration }) => {
        const words = wordsOf(text);
        const count = words.split(" ").length;
        const sentences = words.split(/(?<=[.!?])\s+(?=[A-Z`])/).length;
        return [
            DIRECTIVE.test(words) && "a comment must not change what a tool checks. Correct the code",
            DISABLED_CODE.test(words) && "remove the code that is in a comment",
            inside && "no comment in the body of a function. Give the code a clear name",
            !inside && !onDeclaration && "put the comment above a declaration, or remove it",
            sentences > LIMIT.sentences && `${sentences} sentences. Write one`,
            count > LIMIT.words && `${count} words. Write a maximum of ${LIMIT.words}`,
        ]
            .filter((message) => message !== false)
            .map((message) => `${file}:${line}: ${message}.`);
    });

    const most = Math.max(1, Math.floor(source.split("\n").length / LIMIT.linesForEach));
    if (comments.length > most) wrong.push(`${file}: ${comments.length} comments. The maximum for a file of this length is ${most}.`);

    return wrong;
};
