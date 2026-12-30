import { describe, expect, test } from "bun:test";
import { checkComments, commentsOf } from "../scripts/text/comments";
import { passagesOf } from "../scripts/text/passages";
import { check } from "../scripts/text/rules";
import { isAcademy } from "../scripts/text/files";

const rulesOf = (file: string, source: string) => check(passagesOf(file, source)).findings.map(({ rule }) => rule);
const words = (count: number) => `${Array.from({ length: count - 1 }, () => "router").join(" ")} router.`;

describe("Simplified Technical English", () => {
    test.each([
        ["1.1", "The router requires a password.", "A password is necessary for the router."],
        ["1.1", "The router frobnicates the packet.", "The router sends the packet."],
        ["1.2", "To time the router, connect a cable.", "To measure the time of the router, connect a cable."],
        ["1.3", "If a word is new to you, refer to the glossary.", "If you do not know a word, refer to the glossary."],
        ["1.3", "If you do not know a word, see the glossary.", "If you do not know a word, refer to the glossary."],
        ["1.3", "The timeout is about 30 seconds.", "The timeout is approximately 30 seconds."],
        ["3.2", "The router is sending a packet.", "The router sends a packet."],
        ["3.2", "Starting the router, you see a message.", "When you start the router, you see a message."],
        ["3.2", "Before starting the router, connect a cable.", "Before you start the router, connect a cable."],
        ["3.4", "The router has rejected the packet.", "The router rejected the packet."],
        ["3.4", "The packet must be sent again.", "Send the packet again."],
        ["3.6", "The packet is sent by the router.", "The router sends the packet."],
        ["3.7", "Circuit does a check of the project.", "Circuit checks the project."],
        ["3.7", "Perform an installation of the package.", "Install the package."],
        ["4.2", "The router doesn't send the packet.", "The router does not send the packet."],
        ["5.1", `Connect ${words(20)}`, `Connect ${words(19)}`],
        ["5.4", "Restart the router if the test passes.", "If the test passes, restart the router."],
        ["6.3", `The ${words(25)}`, `The ${words(24)}`],
        ["6.6", "The router stops. ".repeat(7), "The router stops. ".repeat(6)],
        ["8.1", "The router stops; the switch starts.", "The router stops. The switch starts."],
        ["8.1", "The router stops \u2014 the switch starts.", "The router stops. The switch starts."],
        ["1.1", "The router simply sends the packet.", "The router sends the packet."],
        ["1.1", "The memory is sufficient.", "The memory is enough."],
        ["9.3", "Turn off the router.", "Disable the router."],
    ])("rule %s finds an error and accepts the correction", (rule, wrong, correct) => {
        expect(rulesOf("page.md", wrong)).toContain(rule);
        expect(rulesOf("page.md", correct)).toEqual([]);
    });

    test("a verb that engineers use is correct", () => {
        for (const verb of ["Check", "Test", "Verify", "Debug", "Deploy", "Query", "Parse", "Run", "Fix", "Validate"])
            expect(rulesOf("page.md", `${verb} the config of the router.`)).toEqual([]);
        expect(rulesOf("page.md", "While the router is restarting, the switch sends the packets.")).toEqual([]);
    });

    test("a negative instruction can have its time at the end", () => {
        expect(rulesOf("page.md", "Do not restart the router before you validate the config.")).toEqual([]);
        expect(rulesOf("page.md", "Find if the router is on.")).toEqual([]);
    });

    test("a step does not have the passive voice", () => {
        expect(rulesOf("page.md", "1. The packet is sent to the router.")).toEqual(["3.6"]);
        expect(rulesOf("page.md", "The packet is sent to the router.")).toEqual([]);
    });

    test("a note does not have an instruction", () => {
        expect(rulesOf("page.md", "::: tip\nRestart the router.\n:::")).toEqual(["7.5"]);
        expect(rulesOf("page.md", "::: warning\nRestart the router. The router loses its sessions.\n:::")).toEqual([]);
        expect(rulesOf("page.md", "::: tip\nThe router restarts.\n:::")).toEqual([]);
    });

    test("a caution starts with its command, and then gives the result of an error", () => {
        const cautions = (text: string) => rulesOf("page.md", `::: warning CAUTION\n${text}\n:::\n`).includes("7.3");
        expect(cautions("Do not remove the file. Without the file, the device does not start.")).toBe(false);
        expect(cautions("Before you continue, read the plan. The device loses each line that the plan removes.")).toBe(false);
        expect(cautions("The device loses each line. Read the plan.")).toBe(true);
        expect(cautions("Read the plan.")).toBe(true);
    });

    test("a step of a procedure has the limit of an instruction", () => {
        expect(rulesOf("page.md", `1. The ${words(20)}`)).toEqual(["5.1"]);
    });

    test("text in parentheses, in quotation marks, or in code counts as one word", () => {
        expect(rulesOf("page.md", `The ${words(21)} (${words(12)})`)).toEqual([]);
        expect(rulesOf("page.md", `The \`${words(30)}\` "${words(30)}" router stops.`)).toEqual([]);
    });

    test("long text in parentheses is an error, and an email address is one word", () => {
        expect(rulesOf("page.md", `The router stops (the ${words(12)})`)).toEqual(["8.5"]);
        expect(rulesOf("page.md", "Send the config to noc@tako.id.")).toEqual([]);
    });

    test("the name of a field is not a word", () => {
        expect(rulesOf("page.md", "Remove port_sets_per_subscriber.")).toEqual([]);
    });

    test("the score is the part of the sentences without an error", () => {
        const { sentences, wrong } = check(passagesOf("page.md", "The router sends a packet. The router requires a password."));

        expect({ sentences, wrong }).toEqual({ sentences: 2, wrong: 1 });
    });
});

describe("files", () => {
    test("only the lessons and their list are text of the Academy", () => {
        expect(["docs/academy/index.md", "docs/.vitepress/academy.ts"].every(isAcademy)).toBe(true);
        expect(["docs/index.md", "docs/guide/install.md", "docs/.vitepress/theme/home/HomeLearn.vue"].some(isAcademy)).toBe(false);
    });
});

describe("passages", () => {
    const textsOf = (file: string, source: string) => passagesOf(file, source).map(({ kind, line, text }) => [kind, line, text]);

    test("Markdown gives its headings, paragraphs, lists, tables, and the comments of its samples", () => {
        const page =
            "---\ndescription: The ports.\n---\n\n# Ports\n\nA port.\n\n- An item\n\n1. A step\n\n| A cell |\n| --- |\n\n```ts\n// A sample.\nconst a = 1;\n```\n";

        expect(textsOf("page.md", page)).toEqual([
            ["prose", 2, "The ports."],
            ["heading", 5, "Ports"],
            ["prose", 7, "A port."],
            ["item", 9, "An item"],
            ["step", 11, "A step"],
            ["prose", 13, "A cell"],
            ["comment", 17, "A sample."],
        ]);
    });

    test("the anchor of a heading is not text", () => {
        expect(textsOf("page.md", "## The plan {#making-the-plan}\n")).toEqual([["heading", 1, "The plan"]]);
    });

    test("a container of the website does not change the line of the text below it", () => {
        const source = "A router.\n\n\n::: tip\nA switch.\n:::\n";
        expect(passagesOf("page.md", source).map(({ line }) => line)).toEqual([1, 5]);
    });

    test("code gives its comments and the sentences that a user reads", () => {
        const code = '// A comment.\nthrow new Error("The router has no address.");\nconst command = "set interfaces ge-0/0/0 unit 0";\n';

        expect(textsOf("src/core/x.ts", code)).toEqual([
            ["comment", 1, "A comment."],
            ["interface", 2, "The router has no address."],
        ]);
    });

    test("a doc comment of the language is documentation", () => {
        expect(textsOf("src/config/x.ts", "export type A = {\n    /** The address. */\n    a: string;\n};\n")).toEqual([
            ["documentation", 2, "The address."],
        ]);
    });

    test("a command for a device is not text", () => {
        expect(textsOf("src/platforms/x.ts", "const a = `${prefix}protocols bgp group ${name}`;\n")).toEqual([]);
    });

    test("the path of an SVG is not text", () => {
        expect(textsOf("src/platforms/x.ts", 'const a = "M20.17 37.66L0 115.08zM1 1aB2 2bC3 3cD4 4dE";\n')).toEqual([]);
    });

    test.each([
        'const a = { comment: "Rules written outside the project" };\n',
        'entry.set("comments", quote("Rules written outside the project"));\n',
        'class A {\n    static readonly EXTERNAL_COMMENT = "Rules written outside the project";\n}\n',
    ])("a comment that Circuit writes to a device is data: %s", (code) => {
        expect(textsOf("src/platforms/x.ts", code)).toEqual([]);
    });

    test("an error of a platform is text", () => {
        const code = 'found.push("The switch has no rate for this port");\n';
        expect(textsOf("src/platforms/x.ts", code)).toEqual([["interface", 1, "The switch has no rate for this port"]]);
    });

    test("a test gives its title", () => {
        expect(textsOf("test/x.test.ts", 'test("a router has an address", () => {});\n')).toEqual([
            ["heading", 1, "a router has an address"],
        ]);
    });

    test("a Vue component gives its text, its labels, and its comments", () => {
        const component =
            '<script setup lang="ts">\n// The ports.\nconst a = 1;\n</script>\n\n<template>\n    <p title="The ports of a router">The router has <b>two</b> ports.</p>\n</template>\n\n<style>\n/* The frame. */\n</style>\n';

        expect(textsOf("docs/.vitepress/x.vue", component).map(([kind, , text]) => [kind, String(text).trim()])).toEqual([
            ["interface", "The ports of a router"],
            ["interface", "The router has two ports."],
            ["comment", "The ports."],
            ["comment", "The frame."],
        ]);
    });

    test("the installers, the steps of a workflow, and the package give the text that a user reads", () => {
        const texts = (file: string, source: string) => passagesOf(file, source).map(({ text }) => text);

        expect(
            texts("docs/public/install", `fail "The installer cannot download $asset for Circuit $version."\nBIN="$HOME/bin"\n`)
        ).toEqual(["The installer cannot download Xcode for Circuit Xcode."]);
        expect(texts(".github/workflows/check.yml", "steps:\n    - name: Run all `bun` checks\n      run: bun run check\n")).toEqual([
            "Run all Xcode checks",
        ]);
        expect(texts("package.json", `{\n    "name": "circuit",\n    "description": "Describe each device."\n}\n`)).toEqual([
            "Describe each device.",
        ]);
    });

    test.each([".gitignore", ".vale.ini", ".github/workflows/check.yml", ".husky/pre-commit", "docs/public/install.ps1"])(
        "%s gives its comments",
        (file) => {
            expect(textsOf(file, "name\n# The files of the editor.\nother\n")).toEqual([["comment", 2, "The files of the editor."]]);
        }
    );
});

describe("comments", () => {
    const filler = "const a = 1;\n".repeat(200);
    const problems = (source: string, file = "src/core/x.ts") => checkComments(file, `${source}\n${filler}`);

    test("a short comment above a declaration is correct", () => {
        expect(problems("/** The address of a router. */\nexport type A = string;")).toEqual([]);
        expect(problems("class A {\n    // The address of a router.\n    a = 1;\n}")).toEqual([]);
    });

    test.each([
        ["what a tool checks", "// oxlint-disable-next-line eslint/no-var -- reason\nvar b = 1;"],
        ["what a tool checks", "// @ts-expect-error reason\nconst b = 1;"],
        ["remove the code", "// const b = 1;\nconst c = 1;"],
        ["body of a function", "function b() {\n    // The address.\n    return 1;\n}"],
        ["2 sentences", "// The address. It is of a router.\nconst b = 1;"],
        ["21 words", `// The ${words(20)}\nconst b = 1;`],
    ])("a comment has an error: %s", (message, source) => {
        expect(problems(source).join("\n")).toContain(message);
    });

    test("a file has a maximum of one comment for each 50 lines", () => {
        const comment = "// The address.\nconst b = 1;\n\n";

        expect(checkComments("src/core/x.ts", comment.repeat(2))).toEqual([
            "src/core/x.ts: 2 comments. The maximum for a file of this length is 1.",
        ]);
        expect(problems(comment.repeat(4))).toEqual([]);
    });

    test("field documentation, the regions of an example, and the version of an action have no limit", () => {
        const fields = "/** The address of a router. It has two parts. */\nexport type A = string;\n".repeat(9);

        expect(checkComments("src/config/x.ts", fields)).toEqual([]);
        expect(checkComments("examples/x.ts", "// #region ports\nconst a = 1;\n// #endregion ports\n".repeat(9))).toEqual([]);
        expect(checkComments(".github/workflows/x.yml", "- uses: a/b@123 # v7.0.1\n".repeat(9))).toEqual([]);
    });

    test("lines that follow each other are one comment", () => {
        expect(commentsOf("x.ts", "// The address\n// of a router.\nconst a = 1;\n")).toHaveLength(1);
        expect(commentsOf("x.yml", "# The address\n# of a router.\nname: a\n")).toHaveLength(1);
    });
});
