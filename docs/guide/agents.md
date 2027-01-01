---
description: Complete an adapter with an AI agent, such as Claude Code or Codex, and with the skill of Circuit.
---

# Use an AI agent

An AI agent can write [an adapter](/guide/adapters) for an OS that Circuit does not have. Circuit prepares the files, and the agent of your computer completes them. Circuit has no API key, and does not connect to an AI service.

## Start with `circuit learn`

```sh
circuit learn 192.0.2.1 --user admin
```

If Circuit does not know the OS or its version, it shows a question. After you agree, it makes these files in your project:

| File                                        | Content                                                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `adapters/<name>/index.ts`                  | The start of the adapter: the prompt, the commands, and the version of your device. Circuit also adds the adapter to `circuit.ts`. |
| `.circuit/cache/learn/<name>/<command>.txt` | The output of each command, such as `show-running-config.txt`. Circuit removes the secrets that it finds.                          |
| `.circuit/cache/learn/<name>/SKILL.md`      | The instructions for the agent.                                                                                                    |

Git ignores the folder `.circuit/cache/`. When the adapter is complete, you can delete the folder of the output.

::: warning
Before you start an agent, read all output files. Circuit does not know this OS, thus it cannot find all secrets. Remove each secret that you find, because the agent sends the text to its AI service.
:::

Circuit then shows the agents that it finds on your computer: Claude Code, Codex, and Gemini CLI. Select one to start it in your project. For a different agent, select "Show the prompt for a different agent".

The agent gets the prompt and the files, and Circuit does not give it the password of the device. The agent has its own permissions. Thus a command of the agent does not need an approval from Circuit.

## Test the work of the agent

The agent tests the adapter with the saved output, and without the device:

```sh
circuit diff leaf-01 --file .circuit/cache/learn/nxos/show-running-config.txt
```

An empty plan shows that the adapter makes the same config as the device. It does not show that each command is correct. Before you use the adapter in your network, do these steps:

1. Read `secrets`, `cli.read_only`, `plan.known`, and `apply` in the adapter. These fields select the text that Circuit shows, and the commands that it can send.
2. Do the steps in [Test the adapter](/guide/adapters#test-the-adapter), on a lab device.

## The skill

The skill is a file in the [Agent Skills](https://agentskills.io) format. To use it without `circuit learn`, get it from <https://circuit.tako.id/skills/circuit-adapter/SKILL.md>. Put it in one of these folders of your project:

| Agent       | Folder                            |
| ----------- | --------------------------------- |
| Claude Code | `.claude/skills/circuit-adapter/` |
| Codex       | `.agents/skills/circuit-adapter/` |
| Gemini CLI  | `.agents/skills/circuit-adapter/` |

<<< @/../src/cli/adapter-skill.md

## Share the adapter

```sh
circuit share-adapter nxos
```

This command writes the text of a GitHub issue in `.circuit/cache/share/nxos.md`, with the models, the new keys, and the files of the adapter. The new keys show the maintainers the functions that the language does not have. Circuit does not send the text.

Read the text, and remove the names, the addresses, and the secrets of your network. Then put it in a [new issue](https://github.com/takodotid/circuit/issues/new). The maintainers can add the OS to Circuit.
