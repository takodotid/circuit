---
description: One command installs Circuit as an app. Then start a project, or configure a project that you cloned.
---

# Install

<img class="illustration" src="/illustrations/guide/install.webp" alt="A laptop with an open terminal. One line goes to a new project folder, which contains files and a key." width="1536" height="1024">

Open a terminal and run the command for your system.

<InstallTabs />

The command installs the `circuit` app and adds it to your `PATH`. Circuit runs on macOS and Linux (x64 and ARM64), and on Windows (x64).

- On Windows, the program is `%LOCALAPPDATA%\Programs\Circuit\circuit.exe`, and **Settings > Apps** shows it.
- On macOS and Linux, the program is `~/.local/bin/circuit`.

At the first install, the command shows two questions. If you run the command in a [project folder](#run-the-install-command-again) or without a terminal, it does not show them.

| Question                                          | Answer                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Do you want to install Circuit as an app?         | Yes is the default. If you want a [full install](#full-install), select no.                 |
| Do you want to make a new project in this folder? | No is the default. You can also [start a project](#start-a-project) after the installation. |

After the installation, open a new terminal and restart VS Code. The terminal and VS Code can then find `circuit`.

::: tip NOTE
The command needs `curl` and `ssh-keygen`, which comes with OpenSSH and checks the signature of each download. Some Linux systems, such as container images, possibly do not have these programs. The packages are `curl` and `openssh-client`. For CI, refer to [Run in CI](/guide/ci).
:::

## Start a project

```sh
circuit new network
```

You can also run `circuit` in an empty folder and select **Start a new project**. Circuit then shows these questions:

| Question                                | Answer                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| Type the name of the project folder.    | Type a name, such as `network`.                                                              |
| Select the type of install.             | **Simple** (recommended) uses the app. **Full** is a [full install](#full-install).          |
| Type the AS number of your network.     | If you do not know the number at this time, keep `64500`. You can change it in `circuit.ts`. |
| Start a git repository for the project? | Yes is the default. Circuit shows this question only if git is installed.                    |
| Open the project in VS Code?            | Yes is the default. Circuit shows this question only if VS Code is installed.                |

After you start the project, write [your first project](/guide/project).

## Homebrew

On macOS and Linux, you can also install Circuit with [Homebrew](https://brew.sh), from the tap of Tako. The tap checks for a new stable release each hour. If you install Circuit with Homebrew, also use Homebrew to update and remove it.

| Task    | Command                                |
| ------- | -------------------------------------- |
| Install | `brew install takodotid/tap/circuit`   |
| Update  | `brew upgrade takodotid/tap/circuit`   |
| Remove  | `brew uninstall takodotid/tap/circuit` |

## Installer options

The install command reads these environment variables:

| Variable             | Function                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `CIRCUIT_VERSION`    | Installs this version, such as `1.6.0`, and not the newest version.                                    |
| `CIRCUIT_NO_SETUP=1` | Installs only Circuit. The command shows no question about a project and does not configure a project. |

On macOS and Linux, write the variable before `sh`:

```sh
curl -fsSL https://circuit.tako.id/install | CIRCUIT_VERSION=1.6.0 sh
```

In PowerShell, set the variable before you run the command, such as `$env:CIRCUIT_VERSION = "1.6.0"`.

This variable sets the version of the app. Each project keeps its version in [`.circuit/version`](#each-project-pins-its-version).

## Run the install command again

The result of the command is different in each folder:

| Folder                                                  | Result                                                                                                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| All folders, if the installed version is not the newest | The command shows a question before it updates Circuit. No is the default.                                                                     |
| A project folder, such as a new clone                   | The command configures the project without a question. It adds the editor types and the git hook, and installs the packages of a full install. |
| All other folders                                       | The command shows a question before it makes a new project in the folder.                                                                      |

After you clone a project of your team, run the install command one time in that folder.

## Each project pins its version

Each project keeps the version of Circuit that it uses, such as `1.0.0`, in `.circuit/version`. Commit this file. All commands in the project then run that version.

If a version is not on your computer, Circuit downloads it without a question. Circuit keeps one copy of each version in `~/.circuit/versions/`, and all projects with that version use the same copy. `circuit update` removes the versions that no project uses.

The installed app reads `.circuit/version`, and then starts that version with the same command. Thus the version of the app has no effect on your project.

## Full install

A full install keeps Circuit in one project, as a package with a pinned version in `package.json`. It does not change your `PATH`. You run Circuit with Bun, as `bun circuit <command>`.

If you want a full install, select no at the first question of the installer. You can also select **Full** in `circuit new`. If Bun is not installed, Circuit shows a question before it installs Bun.

## Your editor

Your editor completes each field while you type. It also marks each incorrect name. The editor reads the types in `.circuit/types`. In a full install, the types come from the package.

| Editor                           | Installation                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| VS Code                          | You install no other program. Circuit is tested with TypeScript 6.0.3 and 7.0.2.                      |
| Cursor, Windsurf, VSCodium       | You install no other program, because these editors contain the code of VS Code. They are not tested. |
| WebStorm, IntelliJ IDEA Ultimate | You install no other program, because these editors contain TypeScript. They are not tested.          |
| Zed                              | You install no other program, because Zed downloads a TypeScript server. It is not tested.            |
| Neovim, Helix, and Sublime Text  | Install and configure a TypeScript language server.                                                   |
| Notepad++ and other text editors | These editors do not check the files. `circuit validate` checks the full project.                     |

VS Code is the recommended editor. In a new project, VS Code recommends the Prettier extension, which formats each file when you save it. If you use a different editor, run [`circuit fmt`](/reference/cli#fmt).

## Update {#updating}

```sh
circuit update
```

In a project, Circuit shows a maximum of five newer versions, with the [recommended version](#recommended-version) first. To use one version, write it: `circuit update 1.10.0`. That version can also be older than the version of the project.

1. Select a version.
2. Run `circuit validate`.
3. Run `circuit diff` on your devices. Make sure that the plans contain no unwanted changes.
4. Commit `.circuit/version`. If the project is a full install, commit `package.json` and the lock file of Bun.

The commit gives the new version to your team. `circuit update` does not move a project to a new major version. For example, a project on 1.x stays on 1.x.

If a project uses an older version, Circuit shows a message after the output of the command. The message is not a question, and the project keeps its version until you run `circuit update`:

```
╭─────────────────────────────────────────────────────────────────────────────╮
│ An update is available for this project: 1.6.2 → 1.6.3                      │
│ The changes are at https://github.com/takodotid/circuit/releases/tag/v1.6.3 │
│ To update the project, run: circuit update                                  │
╰─────────────────────────────────────────────────────────────────────────────╯
```

Circuit does not show the message in CI, or when its error output goes to a file. If the version of the project has a security problem, the command does not run until you update the project.

### The port names of version 1.15 {#port-names}

From version 1.15, the name of a port has the type of the port and the number that the real device shows, such as `sfp-25`. Before this version, the name had the highest speed of the port. But one port can have more than one speed, and the number was not always the number on the device. The names change on all models that Circuit has:

| Model               | In 1.14                                                        | From 1.15                                                       |
| ------------------- | -------------------------------------------------------------- | --------------------------------------------------------------- |
| CCR2216-1G-12XS-2XQ | `100g-1`, `100g-2`, `25g-1` to `25g-12`, `1g-1`                | `qsfp-1`, `qsfp-2`, `sfp-1` to `sfp-12`, `mgmt-1`               |
| RB5009UG+S+         | `10g-1`, `2.5g-1`, `1g-2` to `1g-8`                            | `sfp-1`, `rj45-1`, `rj45-2` to `rj45-8`                         |
| CE6855-48S6Q-HI     | `10g-1` to `10g-48`, `40g-1` to `40g-6`                        | `sfp-1` to `sfp-48`, `qsfp-1` to `qsfp-6`                       |
| RAX721-C-6C48       | `10g-1` to `10g-24`, `25g-1` to `25g-24`, `100g-1` to `100g-6` | `sfp-1` to `sfp-24`, `sfp-25` to `sfp-48`, `qsfp-1` to `qsfp-6` |
| QFX5100-48S-6Q      | `10g-0` to `10g-47`, `40g-48` to `40g-53`, `1g-0`, `1g-1`      | `sfp-0` to `sfp-47`, `qsfp-48` to `qsfp-53`, `mgmt-0`, `mgmt-1` |
| FG-3700D            | `40g-1` to `40g-4`, `10g-5` to `10g-32`, `1g-1`, `1g-2`        | `qsfp-1` to `qsfp-4`, `sfp-5` to `sfp-32`, `mgmt-1`, `mgmt-2`   |
| DCS-7060CX-32S      | `100g-1` to `100g-32`, `10g-33`, `10g-34`, `1g-1`              | `qsfp-1` to `qsfp-32`, `sfp-33`, `sfp-34`, `mgmt-1`             |

If a project has one of these models, no command reads the project until you agree to the new names. Circuit shows each line, and changes the files for you. The config of each device does not change. A project from before version 1.14, where the first port of each speed had the number 1, gets the same new names.

- In CI, Circuit stops with an error. Run [`circuit renumber`](/reference/cli#renumber) on your computer, and commit the files.
- To keep the old names, run `circuit update 1.14.1`. For a project from before version 1.14, run `circuit update 1.13.1`.
- The models that you wrote in `models` do not change.

### The app

The app does not update automatically. If there is a newer version, Circuit shows a question after the output of the command:

```
◆  Circuit 1.11.0 is available. The app is 1.10.0.
│  ● Update (the version of each project does not change)
│  ○ Remind me tomorrow
│  ○ Remind me in a week
│  ○ Do not ask again
```

If you do not update, each command shows one line about the newer version. `circuit update --app` updates the app at any time. An app before version 1.10.0 updates automatically to the newest version.

If a package manager installed Circuit, Circuit does not show the question. It shows the command that updates the package.

### The recommended version and the latest version {#recommended-version}

- **The recommended version** is the newest version that is 24 hours old or more. `circuit update` and the messages about updates offer this version.
- **The latest version** is the newest version, which can be some minutes old. To use it immediately, run `circuit update --latest`.

If a release has a problem, the maintainers can correct it in the first 24 hours, before most users get it. The install command installs the latest version, and does not wait 24 hours.

### A version with a security problem

The maintainers publish a [security advisory](https://github.com/takodotid/circuit/security/advisories) for a version that has a security problem. If the advisory applies to the version of the project or of the app, Circuit stops before the command, and offers a version without the problem:

- The version can be newer or older. A release that is less than 24 hours old is in the list only if no other newer version is without the problem.
- If you do not accept a version, the command does not run. `circuit update` changes the project, and `circuit update --app` changes the app.
- If no version is without the problem, Circuit shows a warning and runs the command.
- If a package manager installed the app, Circuit stops only if the correct version is more than 24 hours old. Before that time, it shows a warning.

For more data about advisories and signed releases, refer to [SECURITY.md](https://github.com/takodotid/circuit/blob/main/SECURITY.md).

## Uninstall

```sh
circuit uninstall
```

Circuit shows a question before it removes files. It then removes the program, its `PATH` entry, the **Settings > Apps** entry on Windows, and the folder `~/.circuit`. It does not change your projects.

If a package manager installed Circuit, `circuit uninstall` removes no files. It shows the command of the package manager that uninstalls Circuit.
