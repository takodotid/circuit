import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Passage } from "./passages";
import { FIXED } from "./passages";

export type Finding = { line: number; rule: string; message: string; sentence: string };
export type Report = { sentences: number; wrong: number; findings: Finding[] };

const LIMIT = { instruction: 20, description: 25, paragraph: 6, parentheses: 12 } as const;
const SHORTEST_COUNTED_SENTENCE = 4;
const EXCERPT_LENGTH = 60;

const folder = join(import.meta.dirname, "words");
const readWords = (name: string) =>
    readFileSync(join(folder, name), "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

const instead = JSON.parse(readFileSync(join(folder, "instead.json"), "utf8")) as Record<string, string>;
const nouns = readWords("nouns.txt");
const verbs = readWords("verbs.txt");
const general = readWords("general.txt");
const nounOnly = readWords("noun-only.txt").filter((word) => !verbs.includes(word));
const imperatives = new Set([...verbs, ...readWords("imperatives.txt")]);

const IRREGULAR =
    "written|sent|set|made|done|given|kept|held|read|run|built|put|shown|known|taken|found|lost|left|told|seen|gone|drawn|hidden|bound|rewritten|withdrawn|come|become|got|cut|begun";
const PARTICIPLE = `(?:[a-z]{2,}ed|${IRREGULAR})`;
const ADVERB = "(?:(?:not|also|only|then|always|[a-z]+ly) )?";
const NOT_AN_ADJECTIVE =
    "(?!(?:need|permitt|damag|approv|dedicat|specifi|relat|complet|block|clos|expir|limit|connect|instal|interest|animat|dott|dash)ed\\b)";

const NOT_A_NOUN =
    "(?!(?:routing|switching|peering|string|during|nothing|something|missing|remaining|forwarding|marking|debugging|warning|bring|ping|ring|setting|meaning|spelling|heading|string)\\b)";

const inflect = (verb: string) => {
    const stem = verb.replace(/e$/, "");
    const soft = verb.replace(/([^aeiou])y$/, "$1i");
    const double = /[^aeiou][aeiou][bdgklmnprt]$/.test(verb) ? [`${verb}${verb.at(-1)}ed`] : [];
    return [verb, `${verb}s`, `${soft}es`, `${stem}ed`, `${soft}ed`, ...double];
};
const plural = (noun: string) => [noun, `${noun}s`, `${noun}es`, noun.replace(/y$/, "ies")];
const allowed = new Set([...general, ...nouns.flatMap(plural), ...verbs.flatMap(inflect)]);

const escape = (text: string) => text.replace(/[.]/g, "\\.");
const swaps = Object.entries(instead).map(([word, use]) => ({
    word,
    use,
    pattern: new RegExp(`(?<![\\w-])${escape(word)}(?![\\w'’-])`, "gi"),
}));
const bySingle = new Map(swaps.filter(({ word }) => /^[a-z]+$/.test(word)).map((swap) => [swap.word, swap]));
const phrases = swaps.filter(({ word }) => !/^[a-z]+$/.test(word));

const FORMS: { rule: string; pattern: RegExp; message: string }[] = [
    {
        rule: "4.2",
        pattern: /\b\w+n['’]t\b|\b(?:it|that|there|here|what|who|where|let|you|we|they|I)['’](?:s|re|ve|ll|d|m)\b/gi,
        message: "write the contraction in full",
    },
    { rule: "8.1", pattern: /;/g, message: "write two sentences, not a semicolon" },
    {
        rule: "3.4",
        pattern: new RegExp(`\\b(?:has|have|had) ${ADVERB}(?:been|(?!un|targeted)${PARTICIPLE})\\b`, "gi"),
        message: "use the simple past or the simple present",
    },
    {
        rule: "3.4",
        pattern: new RegExp(`\\b(?:can|cannot|could|must|will|to) ${ADVERB}be ${ADVERB}${NOT_AN_ADJECTIVE}${PARTICIPLE}\\b`, "gi"),
        message: "use the active voice",
    },
    {
        rule: "3.6",
        pattern: new RegExp(`\\b(?:is|are|was|were) ${ADVERB}${PARTICIPLE} by\\b`, "gi"),
        message: "use the active voice: the agent comes first",
    },
    {
        rule: "3.2",
        pattern:
            /(?<!\bwhile\b[^,.]*)\b(?:is|are|was|were|be) (?:not |also |only )?(?!missing|remaining|mating|something|nothing|debugging|during|string|routing|switching|peering|opening|lighting|servicing)[a-z]{2,}ing\b/gi,
        message: "use the simple present",
    },
    {
        rule: "3.2",
        pattern: new RegExp(
            `(?:^|\\b(?:before|after|when|while) )${NOT_A_NOUN}[a-z]{2,}ing (?:the|a|an|this|that|these|your|its|each|all|${FIXED})\\b`,
            "gi"
        ),
        message: "write the subject and the verb: when you start the service",
    },
    {
        rule: "3.7",
        pattern:
            /\b(?:do|does|did) (?:an?|the|this|that|each|one|no) (?:check|test|search|scan|copy|comparison|query|restart|commit|sync|apply|diff|read|lookup)\b/gi,
        message: "use the verb: checks, tests",
    },
    {
        rule: "3.7",
        pattern:
            /\b(?:perform|make|conduct|execute)s? (?:an?|the) (?!configuration|connection|application|information)[a-z]+(?:ation|ction|ison) of\b/gi,
        message: "use the verb: install, select, compare",
    },
    { rule: "1.3", pattern: /\b(?:new|familiar|unfamiliar) to you\b/gi, message: "this is an idiom. Write: if you do not know" },
    {
        rule: "1.3",
        pattern: /^(?:Also |Then )?see\b|^(?:For|If|To)\b.*?, (?:also )?see\b/gi,
        message: "use refer to for a page or a section",
    },
    { rule: "1.3", pattern: /\b(?:about|around|roughly) \d/gi, message: "use approximately with a number" },
    { rule: "8.1", pattern: /\u2014/g, message: "write two sentences, not a dash" },
];

const LATE_CONDITION =
    /(?<!,.*)(?<!^\w+|\bonly) (?:(?:if|when|unless) (?:the|an?|you|it|its|your|no|this|that|these|each|all|there|Xcode)|(?:before|after) (?:you|it|they))\b/i;
const STEP_PASSIVE = new RegExp(`^(?:The|An?|Each|All) [^,]*?\\b(?:is|are) ${ADVERB}${NOT_AN_ADJECTIVE}${PARTICIPLE}\\b`);

const asVerb = new RegExp(
    `(?:\\b(?:to|must|can|cannot|will|not|you|we|they)|^) (?:${nounOnly.join("|")}) (?:the|a|an|it|them|this|that|these|each|all|if|your|its|${FIXED})\\b`,
    "gi"
);

const wordsOf = (text: string) => text.match(/[\p{L}\d][\p{L}\d'’./:%-]*/gu) ?? [];

/** Text in quotation marks or in parentheses counts as one word (rules 8.5 and 8.6 of ASD-STE100 Issue 9). */
const splitSentences = (text: string): string[] => {
    const flat = text
        .replace(/\s+/g, " ")
        .replace(/[“"][^”"]*[”"]/g, FIXED)
        .replace(/https?:\/\/\S+|\b[\w-]+(?:_[\w-]+)+|[\w.-]+@[\w-]+\.[\w.-]*\w/g, FIXED);
    const inner = [...flat.matchAll(/\(([^()]+)\)/g)].map((match) => match[1]!);
    const outer = flat.replace(/\([^()]+\)/g, FIXED);
    const cut = (part: string) => part.split(/(?<=[.!?])\s+(?=[\p{Lu}\d])/u);
    return [...cut(outer), ...inner.flatMap(cut)].map((sentence) => sentence.trim()).filter(Boolean);
};

const isInstruction = (sentence: string) => {
    const command = sentence.replace(/^(?:If|When|Before|After|To|While|For|On|In|Then)\b[^,]*, (?:then )?/, "");
    const first = /^(?:Do not |Always |Immediately |Then, )?([A-Za-z]+)/.exec(command)?.[1]?.toLowerCase();
    return first !== undefined && imperatives.has(first) && !/^\w+ (?:is|are|was|has|have|can|must|does)\b/.test(command);
};

const used = new Set<string>();

const isKnown = (word: string) => {
    const plain = word.replace(/['’]s?$/, "");
    for (const part of [plain, ...plain.split("-")]) used.add(part);
    if (allowed.has(plain)) return true;
    return plain.includes("-") && plain.split("-").every((part) => part.length < 2 || allowed.has(part) || /\d/.test(part));
};

const checkWords = (sentence: string) => {
    const found: Omit<Finding, "line" | "sentence">[] = [];
    let start = true;
    const read = sentence.replace(/(\bwhile\b[^,.]*?\b(?:is|are) )[a-z]+ing\b/gi, `$1${FIXED}`);
    for (const [word] of read.matchAll(/[\p{L}\d][\p{L}\d'’-]*(?:\.[a-z]{2,4}\b)?/gu)) {
        const name = /[\d.]|\p{L}\p{Lu}/u.test(word) || word.includes(FIXED) || (/^\p{Lu}/u.test(word) && !start);
        const first = start;
        start = false;
        if (name) continue;

        const lower = word.toLowerCase();
        const swap = bySingle.get(lower);
        if (swap) found.push({ rule: "1.1", message: `"${word}" is not approved. Use: ${swap.use}` });
        else if (lower.length > 1 && !isKnown(lower) && !(first && names.has(word)))
            found.push({ rule: "1.1", message: `"${word}" is not in scripts/text/words` });
    }
    return found;
};

const names = new Set(readWords("names.txt"));

const checkSentence = (sentence: string, kind: Passage["kind"]) => {
    const found: Omit<Finding, "line" | "sentence">[] = [];

    const count = wordsOf(sentence).length;
    const instruction = kind !== "heading" && (kind === "step" || isInstruction(sentence));
    const most = instruction ? LIMIT.instruction : LIMIT.description;
    if (count > most) found.push({ rule: instruction ? "5.1" : "6.3", message: `${count} words, and the limit is ${most}` });

    if (
        isInstruction(sentence) &&
        kind !== "heading" &&
        !/^(?:Do not|If|When|Before|After|While|Wait|To)\b/.test(sentence) &&
        LATE_CONDITION.test(sentence)
    )
        found.push({ rule: "5.4", message: "write the condition first" });
    if (kind === "step" && STEP_PASSIVE.test(sentence)) found.push({ rule: "3.6", message: "use the active voice in a step" });
    if (kind === "note" && isInstruction(sentence)) found.push({ rule: "7.5", message: "a note has no instruction: write a step" });

    for (const { rule, pattern, message } of FORMS)
        for (const [text] of sentence.matchAll(pattern)) found.push({ rule, message: `"${text.trim()}": ${message}` });
    for (const [text] of ` ${sentence}`.matchAll(asVerb))
        found.push({ rule: "1.2", message: `"${text.trim()}": this word is a noun, not a verb` });
    for (const { word, use, pattern } of phrases)
        if (sentence.search(pattern) !== -1) found.push({ rule: "9.3", message: `"${word}" is not approved. Use: ${use}` });

    return [...found, ...checkWords(sentence)];
};

export const check = (passages: Passage[]): Report => {
    const report: Report = { sentences: 0, wrong: 0, findings: [] };

    for (const { line, kind, text } of passages) {
        const sentences = splitSentences(text);
        const main = splitSentences(text.replace(/\([^()]*\)/g, ""));
        if (main.length > LIMIT.paragraph)
            report.findings.push({
                line,
                rule: "6.6",
                message: `${main.length} sentences, and the limit is ${LIMIT.paragraph}`,
                sentence: text.slice(0, EXCERPT_LENGTH),
            });

        if (kind === "caution" && !(main.length > 1 && isInstruction(main[0]!)))
            report.findings.push({
                line,
                rule: "7.3",
                message: "a caution starts with the command, and its second sentence is the result of an error",
                sentence: text.slice(0, EXCERPT_LENGTH),
            });

        for (const [inner] of text.matchAll(/\([^()]+\)/g))
            if (wordsOf(inner).length > LIMIT.parentheses)
                report.findings.push({ line, rule: "8.5", message: "write the text in parentheses as a sentence", sentence: inner });

        for (const sentence of sentences) {
            const found = checkSentence(sentence, kind);
            const counted = wordsOf(sentence).length >= SHORTEST_COUNTED_SENTENCE;
            if (counted || found.length) report.sentences++;
            if (found.length) report.wrong++;
            report.findings.push(...found.map((finding) => ({ ...finding, line, sentence })));
        }
    }

    return report;
};

/** The words of the lists that no text has, after `check` reads all the text. */
export const unusedWords = (): string[] => [
    ...general.filter((word) => !used.has(word)),
    ...nouns.filter((noun) => !plural(noun).some((form) => used.has(form))),
    ...verbs.filter((verb) => !inflect(verb).some((form) => used.has(form))),
];
