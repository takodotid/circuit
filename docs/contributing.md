---
description: "How to report a bug, send a question, and change this documentation or the Academy."
---

# Contributing

In issues, pull requests, and Discussions, obey the [Code of Conduct](https://github.com/takodotid/circuit/blob/main/CODE_OF_CONDUCT.md).

| Task                                           | Where to go                                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Report a bug, or request a feature or a device | [Open an issue](https://github.com/takodotid/circuit/issues/new)                                              |
| Send a question                                | [Discussions](https://github.com/takodotid/circuit/discussions)                                               |
| Report a vulnerability                         | A [private report](https://github.com/takodotid/circuit/security/advisories/new). Do not open a public issue. |
| Change the code of Circuit                     | [`CONTRIBUTING.md`](https://github.com/takodotid/circuit/blob/main/CONTRIBUTING.md)                           |

Include these items in a bug report:

- The Circuit version (`circuit --version`)
- The platform of the device and its version, such as RouterOS 7.23
- The command that you used
- The correct result, and the result that you got.

Use documentation addresses. Do not include real passwords or real keys.

## Fix the documentation

Use **Edit this page** at the bottom of a page. To see the website on your computer, run `bun install`, and then `bun run docs:dev`.

- Obey the text rules in [`AGENTS.md`](https://github.com/takodotid/circuit/blob/main/AGENTS.md#code-and-text).
- If some readers do not know a word, give its meaning at its first use. As an alternative, link the word to the [glossary](/reference/glossary).
- Make sure that each code sample is correct for this version of Circuit. If you show a full project file, include it from `examples/`, because a test checks those files.

## Write an Academy lesson

`docs/.vitepress/academy.ts` has the list of the levels and the lessons of [Circuit Academy](/academy/). Each lesson is a page in `docs/academy/<level>/`.

1. In a lesson, use only words from the lessons before it. Give the meaning of each new word at its first use, with `<Term means="...">word</Term>`.
2. In each lesson, give the reader a task to try: a widget from `docs/.vitepress/theme/academy/widgets/` in `<TryIt>`.
3. Immediately after a topic, put the `<Quiz>` questions about that topic.
4. From the Elementary level, show the topic of the lesson in Circuit. Use only fields that are in `src/config/`.
