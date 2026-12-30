import { passagesOf } from "./scripts/text/passages";
import { check } from "./scripts/text/rules";

const imperative = ({ subject }) => {
    const first = (subject ?? "").split(" ")[0].toLowerCase();
    const descriptive = ["a", "an", "the", "each", "every"].includes(first) || first.endsWith("ed");
    return [!descriptive, 'write the subject as a command, such as "add ..." or "fix ...". Do not write a description'];
};

const unsigned = ({ raw }) => [
    !/^\W*generated with\b|^co-authored-by:/im.test(raw ?? ""),
    'remove the "Generated with" or "Co-authored-by" line',
];

const PASS_PERCENT = 80;
const PERCENT = 100;

const simplified = ({ scope, subject, body }) => {
    if (["deps", "release"].includes(scope)) return [true];

    const { sentences, wrong, findings } = check(passagesOf("commit.md", [subject, body].filter(Boolean).join("\n\n")));
    const score = PERCENT * (1 - wrong / Math.max(sentences, 1));
    const problems = findings.map(({ rule, message }) => `rule ${rule}: ${message}`).join("; ");
    return [
        score >= PASS_PERCENT,
        `write in Simplified Technical English. ${score.toFixed(0)}% of the sentences are correct, and the minimum is ${PASS_PERCENT}%. ${problems}`,
    ];
};

// The scope `repo` is for the tools, the CI, and the files at the root of the repo.
const config = {
    extends: ["@commitlint/config-conventional"],
    plugins: [{ rules: { "subject-imperative": imperative, "body-unsigned": unsigned, "text-simplified": simplified } }],
    rules: {
        "subject-imperative": [2, "always"],
        "body-unsigned": [2, "always"],
        "text-simplified": [2, "always"],
        "scope-empty": [2, "never"],
        "scope-enum": [
            2,
            "always",
            [
                "repo",
                "deps",
                "docs",
                "config",
                "project",
                "checks",
                "core",
                "platforms",
                "transport",
                "integrations",
                "cli",
                "studio",
                "examples",
                "release",
            ],
        ],
        "body-max-line-length": [0, "always"],
        "footer-max-line-length": [0, "always"],
        "subject-case": [2, "never", ["upper-case", "pascal-case", "start-case"]],
    },
};

export default config;
