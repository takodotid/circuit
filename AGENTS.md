# AGENTS.md

Circuit reads one TypeScript file for each network device. It makes the config of that device, shows the changes, and then makes the device agree with the file. Each network has its repo, which is a Circuit project. The branch `0.x` has the previous version, Circuit 0.x. Do not use it as a reference.

`bun run check` checks each rule that a program can examine. It uses Oxlint, `scripts/text/`, Vale, knip, Prettier, `commitlint`, and the tests. Obey these tools. This file has only the rules that no program can examine.

## A rule is a check

1. When you add a rule, add a lint rule, a type, or a test for it. Do not write the rule only in a document or in a comment.
2. Write a rule in this file only if no program can examine it.
3. A check does not have exceptions in the code. Do not write a comment that disables a tool. Correct the code.
4. Each behavior has a test. When you correct a bug, first write the test that shows the bug.

## How to do work

1. If you are not sure, tell the owner and get an answer.
2. Do research first. Find how other projects correct the problem, and find the industry standard (RFCs, official documents, well-known projects). Obey the standard.
3. Before you use an API, a setting, or a tool, read its official documents.
4. Before you use the behavior of a device, test it on a real device (skill `prove-on-device`).
5. Keep each change small, and keep it in the structure that is there. Do only the work that the owner told you to do.
6. Do not keep a memory out of the repo. Write unusual device behavior in the `TRAPS.md` of its platform. Write unusual behavior of other systems in `TRAPS.md` at the root. Write open work in a GitHub issue.
7. If the owner makes a new decision, add it to `DECISIONS.md` in the same change.
8. When the devices and the CI show that the request of an issue is complete, close the issue. In the last comment, write a list of the gaps of each platform, as `docs/reference/platforms.md` does. If a large part is not complete, open a new issue for it.
9. If the work has many parts, be the orchestrator. Give each part to a subagent with the context, the files, and the necessary result. Start the parts that are not related at the same time. Before you accept a result, compare it with the request of the owner.

## Principles

- The users are network engineers. They know networks, but most of them do not know TypeScript.
- A beginner can write a project on the first day. A large network can operate with it.
- The config is data: policies, filters, ACLs, and NAT are lists of `{ if, then }` rules. A person can read them in sequence.
- No helper makes config. A shared value is a `literal` or a `part`, and `merge` or `include` puts it in position. The values in `presets` are data.
- Circuit does not add a value: no default, no description, no `enabled: false`, and no placeholder. It can show a warning.
- The device has only the config of its file. Circuit removes or resets all other config.
- The project writes each name on a device in full. Thus a text search finds it.
- Circuit is not for one network or one vendor. The CLI of a vendor is not the model.
- The data that Circuit includes comes from a standard: an RFC, IANA, or a different published source. The selections of one network stay in its project.
- A secret is `secret("NAME")` or `secretFile("path")`. Rendered config and plans do not contain the value of a secret.
- An error tells the user how to correct the problem: the file, the line, the key, and the correct text.
- A project does not use a type cast. If a cast is necessary, the language has a bug.
- Before you add to the language, answer this question: do its name and its arguments tell a network engineer its function? If not, make it easier.

## Layout

- `src/config/`: the language of a project. The doc comment of a field is its documentation.
- `src/model.ts`: the model that the platforms read. `src/project.ts` reads a project into it.
- `src/checks/`, `src/core/`, `src/integrations/` (`circuit sync`), `src/transport/` (SSH and consoles), `src/cli/`.
- `src/platforms/<os>/`: one adapter for each device OS. The syntax of a vendor is only there. Refer to `src/platforms/AGENTS.md`.
- `src/studio/`: `circuit studio`, with a Vue 3 app in `src/studio/app/`.
- `scripts/text/`: the checks of text and comments. `scripts/text/words/` has the technical nouns and the technical verbs of the repo.
- `docs/`: the website. Refer to `docs/AGENTS.md`. `examples/`: full example projects with tests.
- `DECISIONS.md`: the decisions that you must obey.

## Code and text

- Give clear names, and write one step on each line. A comment is the last alternative. It tells the purpose of the code in one short sentence.
- Give each value the smallest type that is possible. Use `string` only for text and names.
- Before you write a function, find a small and well-known library that has it.
- When you change the language, change `docs/` in the same commit.
- All text is in Simplified Technical English: documents, comments, messages, and test titles. The rules come from ASD-STE100 Issue 9, and decision 319 shows the differences. Only the lessons of the Academy are different. `bun run lint:text` shows each error, and each file must have a minimum of 90%.
- The tool cannot find all errors. Obey these rules too:
    - Accuracy comes before short text. Do not remove a detail, a limit, or a warning. Write two sentences.
    - Use each word with its correct meaning, and do not use idioms. Do not write "If a word is new to you, see the glossary". Write "If you do not know a word, refer to the glossary".
    - Use one term for one item.
    - Write a maximum of three nouns in sequence. An established term, such as "BGP routing table", is one noun.
    - If "it" or "this" can point to two nouns, write the noun again.
    - Write one topic in each paragraph, with the primary fact first.
    - Give all items of a list the same grammatical form.
    - Put a caution immediately before its step. Its first sentence is the command, and its second sentence is the result of an error.
    - If you do not know a fact, write that it is not known.
- If a word is a technical noun or a technical verb, you can add it to `scripts/text/words/`. Do not copy the text or the dictionary of the standard into the repo: ASD has the copyright.
- Write only the data that the reader must have. Do not write data that the code, git, a tool, or a different page gives.
- Samples use real networks: small networks as customers (`docs/license.md`), and content providers only as peers. Your network is AS64500.
- Write the repo in English. Send answers to the owner in the language of the owner, and keep them short. Give a sample with each proposal.

## Checks and git

- Before each commit, `bun run check` must pass. Do not skip the pre-commit hook.
- Run Circuit from the sources on a copy of a project: `cd <copy> && bun <repo>/src/cli/index.ts <command>`.
- Do the work on a branch. Each commit has one purpose, and contains its tests and its documents.
- Make a release only when the owner tells you (skill `release`).
