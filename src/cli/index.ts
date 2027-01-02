#!/usr/bin/env bun

import { Command, InvalidArgumentError, Option } from "@commander-js/extra-typings";
import { spawnSync } from "node:child_process";
import { relative } from "node:path";
import { Installation } from "../core/installation";
import { OnePassword } from "../core/one-password";
import { SecretsFile } from "../core/secrets-file";
import { BgpWait } from "../platforms/bgp-wait";
import type { ExecContext } from "../platforms/platform";
import { Ssh } from "../transport/ssh";
import { App } from "./app";
import { Communities } from "./communities";
import { SecretCommands } from "./secret-commands";
import { GitHooks } from "./git-hooks";
import { Learn } from "./learn";
import { Migrate } from "./migrate";
import { ProjectCommands } from "./project-commands";
import { Releases } from "./releases";
import type { UpdateRequest } from "./releases";
import { SecretsAgent } from "./secrets-agent";
import { Remember } from "./remember";
import { Format } from "./format";
import { PortNumbering } from "./port-numbering";
import { Setup } from "./setup";
import { Updates } from "./updates";
import { Versions } from "./versions";
import { Ui } from "./ui";
import type { Choice } from "./ui";
import { VERSION } from "./version";

class Cli {
    private static readonly MANAGER_COMMANDS = new Set(["update", "upgrade", "uninstall", "new"]);

    private static readonly UNCHECKED_COMMANDS = new Set(["update", "upgrade", "uninstall"]);

    private static readonly EXEC_TIMEOUT_SECONDS = 90;

    private static readonly STUDIO_PORT = 4600;
    private static readonly MAX_PORT = 65535;

    private static readonly EXAMPLE_IN_ERROR = { sessions: 4, maxSeconds: 90, prefixLength: 24 };

    private static readonly DEVICE_HELP = "The name of the device. Without it, Circuit shows a list.";
    private static readonly CONSOLE_HELP = "Connect through the serial console of the device, not through SSH.";
    private static readonly EXPERIMENTAL_HELP =
        "Accept features that are not tested on a real device. Circuit shows a warning for each one.";
    private static readonly FORMAT_HELP = "The format of the output: `text`, or `json` for a script.";

    static async main(argv: string[]): Promise<void> {
        const command = argv[0];
        if (command === SecretsAgent.COMMAND) return SecretsAgent.serve();
        if (command === "--version" || command === "-V") return console.log(VERSION);
        Releases.tidy();
        OnePassword.waiting = (message) => Ui.blocked(message);
        Ssh.report = (message, warning) => (warning ? Ui.warn(message) : console.log(Ui.dim(`   ${message}`)));
        Ssh.waiting = (message) => Ui.blocked(message);

        const newer = await Cli.newer(argv);
        const offer = newer === undefined ? undefined : () => Updates.offer(newer);

        if (!Cli.MANAGER_COMMANDS.has(command ?? "")) {
            await Cli.runFullInstall(argv, offer);
            const root = ProjectCommands.find();
            if (root) {
                if (Installation.binary()) Versions.remember(root);
                await Versions.run(root, argv, offer);
            }
        }

        const program = Cli.program();
        if (!argv.length && !Ui.interactive) {
            program.outputHelp();
            return;
        }
        const chosen = argv.length ? argv : await Cli.menu();

        await Remember.load();
        await program.parseAsync(chosen, { from: "user" });
        await Remember.offer();
        await offer?.();
    }

    /** A command that updates or removes Circuit runs also if the app has a security problem. */
    private static async newer(argv: readonly string[]): Promise<string | undefined> {
        const unchecked = Cli.UNCHECKED_COMMANDS.has(argv[0] ?? "");
        if (unchecked || Versions.started() || process.env.CIRCUIT_LOCAL) return undefined;

        await Updates.guard(argv);
        return Updates.check();
    }

    private static async runFullInstall(argv: string[], offer?: () => Promise<void>): Promise<void> {
        if (process.env.CIRCUIT_LOCAL || !Installation.binary()) return;

        const root = ProjectCommands.find();
        const local = root && Setup.localCircuit(root);
        if (!local) return;

        const result = spawnSync("bun", [local, ...argv], { stdio: "inherit", env: { ...process.env, CIRCUIT_LOCAL: "1" } });
        if (result.error)
            Ui.fail(
                `This project runs Circuit ${Setup.pinned(root) ?? ""} with Bun, but Bun is not installed. Install Bun from https://bun.sh.`
            );
        const packaged = Setup.pinned(root);
        if (packaged) await Versions.notify(packaged.replace(/^[\^~]/, ""));
        await offer?.();
        process.exit(result.status ?? 1);
    }

    private static execContext(flags: { vdom?: string; global?: true }): ExecContext | undefined {
        if (flags.vdom !== undefined) return { vdom: flags.vdom };
        return flags.global ? { global: true } : undefined;
    }

    private static whole(unit: string, example: number) {
        return (value: string): number => {
            const number = Number(value);
            if (!Number.isInteger(number) || number < 1)
                throw new InvalidArgumentError(`Give an integer for the ${unit}, such as ${example}. The minimum is 1.`);
            return number;
        };
    }

    private static program() {
        const program = new Command("circuit")
            .description("Write each network device in TypeScript, examine the changes, and then make the device match.")
            .version(VERSION, "-V, --version", "Show the version.")
            .helpOption("-h, --help", "Show the help.")
            .helpCommand("help [command]", "Show the help of a command.")
            .usage("[command] [device] [options]")
            .showHelpAfterError("To see the options, add `--help`.");

        program.commandsGroup("Core:");

        program
            .command("validate")
            .description("Check the full project. Circuit does not connect to a device.")
            .option("--experimental", Cli.EXPERIMENTAL_HELP)
            .action(async (flags) => (await ProjectCommands.open(flags)).validate());

        program
            .command("diff")
            .description("Show the changes that `apply` will make to a device. Circuit does not send them.")
            .argument("[device]", Cli.DEVICE_HELP)
            .option("--secrets", "Include all secrets in the plan, as `apply --secrets` does.")
            .addOption(new Option("--console", Cli.CONSOLE_HELP).conflicts("file"))
            .option("--experimental", Cli.EXPERIMENTAL_HELP)
            .option("--file <path>", "Compare with a config in this file, not with the device. This is for an adapter of the project.")
            .action(async (device, flags) => (await ProjectCommands.open(flags)).diff(device, flags.file));

        program
            .command("apply")
            .description("Show the changes to a device, and send them after you agree.")
            .argument("[device]", Cli.DEVICE_HELP)
            .option("--confirm", "Send the changes without a question.")
            .option("--secrets", "Also send all secrets. Use this option to change a password.")
            .option(
                "--rollback <minutes>",
                "If Circuit cannot log in again, the device removes the changes after this number of minutes. This is for RouterOS, Junos, FortiOS, and EOS.",
                Cli.whole("minutes", ProjectCommands.ROLLBACK_MINUTES),
                ProjectCommands.ROLLBACK_MINUTES
            )
            .option("--console", Cli.CONSOLE_HELP)
            .option("--force", "Send the changes although the network path to the device is slow or has packet loss.")
            .option("--experimental", Cli.EXPERIMENTAL_HELP)
            .action(async (device, flags) =>
                (await ProjectCommands.open(flags)).apply(device, flags.confirm ?? false, flags.force ?? false)
            );

        program.commandsGroup("Utilities:");

        program
            .command("exec")
            .alias("execute")
            .description("Run read-only commands on a device, and print the output. Circuit does not show secrets.")
            .argument("[device]", Cli.DEVICE_HELP)
            .argument("[command...]", "The commands. Put each command in quotation marks, such as '/ip route print'.")
            .option("--file <path>", "Also run each line of this file. Circuit ignores empty lines and lines that start with `#`.")
            .option(
                "--timeout <seconds>",
                "The maximum time for each command, in seconds.",
                Cli.whole("seconds", Cli.EXEC_TIMEOUT_SECONDS),
                Cli.EXEC_TIMEOUT_SECONDS
            )
            .addOption(new Option("--vdom <name>", "Run the commands in this VDOM. This is for FortiOS.").conflicts("global"))
            .option("--global", "Run the commands in `config global`, the settings of the full device. This is for FortiOS.")
            .option("--console", Cli.CONSOLE_HELP)
            .action(async (device, commands, flags) =>
                (await ProjectCommands.open(flags)).exec(device, commands, flags.file, flags.timeout, Cli.execContext(flags))
            );

        program
            .command("bgp")
            .description("Show the BGP session of each neighbor, with its state, its prefixes, its uptime, and the cause of a problem.")
            .argument("[device]", "The name of the device. Without it, Circuit uses the only device with BGP neighbors, or shows a list.")
            .option("--neighbors <regex>", "Show only the neighbors with a name that matches this regular expression.")
            .option(
                "--wait [count]",
                `Read the sessions again at intervals of ${BgpWait.COMMAND.every} seconds, until this number of them is up. The default is all sessions.`,
                Cli.whole("sessions", Cli.EXAMPLE_IN_ERROR.sessions)
            )
            .option(
                "--max <seconds>",
                "The maximum time for `--wait`, in seconds.",
                Cli.whole("seconds", Cli.EXAMPLE_IN_ERROR.maxSeconds),
                BgpWait.COMMAND.seconds
            )
            .option(
                "--log [minutes]",
                `Also print the BGP log of the last minutes. The default is ${ProjectCommands.BGP_LOG_MINUTES}. This is for RouterOS and EOS.`,
                Cli.whole("minutes", ProjectCommands.BGP_LOG_MINUTES)
            )
            .option(
                "--clear-limit",
                "From the sessions that this command shows, clear those that closed because of their prefix limit. This is for RouterOS and EOS."
            )
            .option("--experimental", "Also read a platform on which this command is not tested with a real device.")
            .action(async (device, flags) => (await ProjectCommands.open({ experimental: flags.experimental })).bgp(device, flags));

        program
            .command("addresses")
            .description("Show the address space that the project uses, and the address space that is free.")
            .argument("[prefix]", "Show only this prefix. Without it, Circuit shows all the address space of your networks.")
            .option("--length <n>", "Show only the free prefixes of this length.", Cli.whole("length", Cli.EXAMPLE_IN_ERROR.prefixLength))
            .addOption(new Option("--format <format>", Cli.FORMAT_HELP).choices(["text", "json"] as const).default("text"))
            .action(async (prefix, flags) => (await ProjectCommands.open()).addresses(prefix, flags.length, flags.format));

        const nat = program.command("nat").description("Show the result of the NAT rules in the project.");
        nat.command("lookup")
            .description(
                "Find the subscriber of a pool address and port, or the pool address of a subscriber. Circuit reads only the config."
            )
            .argument("<address>", "A pool address (`to_pool`), or the address of a subscriber (`if.src`).")
            .argument("[port]", "The port, from 1 to 65535. Give it only with a pool address.", Cli.port)
            .addOption(new Option("--format <format>", Cli.FORMAT_HELP).choices(["text", "json"] as const).default("text"))
            .action(async (address, port, flags) => (await ProjectCommands.open()).natLookup(address, port, flags.format));

        program
            .command("sync")
            .description("Update NetBox, LibreNMS, PeeringDB, or Prometheus from the project.")
            .argument("[target]", "The target: `netbox`, `librenms`, `peeringdb`, or `prometheus`. Without it, Circuit shows a list.")
            .option("--confirm", "Send the changes without a question.")
            .action(async (target, flags) => (await ProjectCommands.open({ experimental: true })).sync(target, flags.confirm ?? false));

        program
            .command("communities")
            .description("Print the description of each BGP community, for a looking glass or bgp.tools.")
            .argument(
                "[network]",
                "The name of the network in `circuit.ts`. It is necessary only if two or more networks have communities."
            )
            .addOption(
                new Option(
                    "--format <format>",
                    "The format: `nlnog` is lines of `community,description`, `alice` is the section `[bgp_communities]` of Alice-LG, and `json` is the IETF YANG model."
                )
                    .choices(Communities.FORMATS)
                    .default("nlnog")
            )
            .action(async (network, flags) => (await ProjectCommands.open()).communities(network, flags.format));

        program
            .command("learn")
            .description(
                "Read the model of a new device, and add it to `circuit.ts`. For an OS that Circuit does not have, start an adapter. Circuit does not change the device."
            )
            .argument("[address]", "The IP address of the device. Without it, Circuit shows a prompt.")
            .option("--user <name>", "The user name for the login. Without it, Circuit shows a prompt.")
            .option("--port <port>", "The SSH port of the device.", Cli.port, Ssh.PORT)
            .addOption(
                new Option("--console <port>", "Connect through this console port of your computer, such as `/dev/ttyUSB0`.").conflicts(
                    "port"
                )
            )
            .option("--baud <speed>", `The speed of the console. The default is ${Learn.BAUD}.`, Cli.whole("speed", Learn.BAUD))
            .action(async (address, flags) => Learn.run(address, flags));

        program
            .command("share-adapter")
            .description("Write the text of a GitHub issue with an adapter of the project. Circuit does not send it.")
            .argument("<name>", "The name of the adapter.")
            .action(async (name) => (await ProjectCommands.open()).shareAdapter(name));

        program
            .command("access-console")
            .description("Open the serial console of a device and log in, or send lines to it and print the output.")
            .argument("[device]", Cli.DEVICE_HELP)
            .argument(
                "[line...]",
                "The lines to send. Put each line in quotation marks. Without lines, the console opens here, and `Ctrl-]` closes it."
            )
            .option("--raw", "Do not log in, and do not log out.")
            .action(async (device, lines, flags) => (await ProjectCommands.open()).accessConsole(device, lines, flags.raw ?? false));

        program
            .command("studio")
            .description("Open the project in Circuit Studio, in your browser.")
            .option("--port <number>", "The port of Studio.", Cli.port, Cli.STUDIO_PORT)
            .option("--host <address>", "The address of Studio. To share Studio, give the address of a server.", "127.0.0.1")
            .option("--allow-host <names...>", "More host names that Studio accepts, such as `studio.example.com` behind a proxy.")
            .option("--no-open", "Do not open the browser.")
            .action(async (flags) => Cli.studio(flags));

        program
            .command("rename")
            .description("Rename a device in all files of the project.")
            .argument("[device]", Cli.DEVICE_HELP)
            .argument("[new-name]", "The new name. Without it, Circuit shows a prompt.")
            .option("--file", "Also rename the file of the device.")
            .option("--no-file", "Keep the name of the file.")
            .option("--confirm", "Write the changes without a question.")
            .action(async (device, name, flags) => (await ProjectCommands.open()).rename(device, name, flags.file, flags.confirm ?? false));

        program
            .command("fmt")
            .description("Format the spaces and the line breaks in the `.ts` files of the project. Circuit changes no other text.")
            .argument("[file...]", "The files to format. Without them, Circuit formats all `.ts` files of the project.")
            .option("--check", "Do not change the files. If the format of a file is incorrect, the exit code is 1.")
            .action(async (files, flags) => Format.run(ProjectCommands.findOrFail(), files, flags.check ?? false));

        program.commandsGroup("Secrets:");

        const FILE_FLAGS = "--file <path>";
        const FILE_HELP = "Use this secrets file, not `.circuit/secrets`.";
        const NAME_HELP = "The name of the secret. This argument is necessary.";
        const fileOf = (flags: { file?: string }) => flags.file ?? secrets.opts().file;
        const secrets = program
            .command("secrets")
            .alias("secret")
            .description("Manage the encrypted secrets of the project. Without a subcommand, this command opens the secrets in an editor.")
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (flags) => {
                const commands = await SecretCommands.open(flags.file);
                if (Ui.interactive) await commands.edit();
                else commands.list();
            });
        secrets
            .command("edit")
            .description("Open all secrets in an editor in the terminal.")
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (flags) => (await SecretCommands.open(fileOf(flags))).edit());
        secrets
            .command("list")
            .description(
                "Show the name of each secret and its storage. Also show the secrets that the config uses but the file does not have."
            )
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (flags) => (await SecretCommands.open(fileOf(flags))).list());
        secrets
            .command("get")
            .description("Decrypt one secret, and print it.")
            .argument("[name]", NAME_HELP)
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (name, flags) => (await SecretCommands.open(fileOf(flags))).get(name));
        secrets
            .command("set")
            .description("Add or change a secret.")
            .argument("[name]", "The name of the secret. Without it, Circuit shows a prompt.")
            .argument(
                "[value]",
                "The value, or its 1Password reference, such as `op://vault/item/field`. Without it, type the value in a prompt that does not show it."
            )
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (name, value, flags) => (await SecretCommands.open(fileOf(flags))).set(name, value));
        secrets
            .command("delete")
            .description("Delete a secret.")
            .argument("[name]", NAME_HELP)
            .option("--confirm", "Delete the secret without a question.")
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (name, flags) => (await SecretCommands.open(fileOf(flags))).delete(name, flags.confirm ?? false));
        secrets
            .command("encrypt")
            .description("Encrypt each value in the file that is not encrypted.")
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (flags) => (await SecretCommands.open(fileOf(flags))).encrypt());
        secrets
            .command("password")
            .description("Change the password of the secrets file. After this, the previous password does not open the file.")
            .option("--1password <reference>", "Read the password from this 1Password reference, such as `op://vault/item/field`.")
            .option("--forget-1password", "Do not read the password from 1Password.")
            .option(
                "--confirm",
                "Change the password without a question. Without a terminal, the new password comes from `CIRCUIT_SECRETS_NEW_PASSWORD`. In a terminal, Circuit shows a prompt for it."
            )
            .option(FILE_FLAGS, FILE_HELP)
            .action(async (flags) =>
                (await SecretCommands.open(fileOf(flags))).password({
                    ...(flags["1password"] !== undefined ? { onePassword: flags["1password"] } : {}),
                    forgetOnePassword: flags.forget1password ?? false,
                    confirm: flags.confirm ?? false,
                })
            );

        secrets
            .command("forget")
            .description("Remove all secrets that Circuit keeps in memory.")
            .action(async () => Remember.forget());

        program.commandsGroup("Circuit:");

        program
            .command("update")
            .alias("upgrade")
            .description("Select a newer version of Circuit for the project. If the folder has no project, update the app.")
            .argument("[version]", "The version, such as `1.10.0`. It can be older. Without it, Circuit shows a list.")
            .option("--app", "Update the installed app, not the project.")
            .option("--latest", "Update to the latest version without a question, also if it is less than 24 hours old.")
            .option(
                "--confirm",
                "Update to the recommended version without a question. It is the newest version that is 24 hours old or more."
            )
            .action(async (version, { app = false, latest, confirm = false }) => Cli.update(app, { version, latest, confirmed: confirm }));

        program
            .command("new")
            .description("Start a new project.")
            .argument("[folder]", "The folder of the project. Without it, Circuit shows a prompt.")
            .option("--full", "Install Circuit as a package in the project. Then use `bun circuit` to run it.")
            .action(async (folder, flags) => Setup.run(folder, { existing: "refuse", ...(flags.full ? { kind: "full" as const } : {}) }));

        program
            .command("uninstall")
            .description("Remove Circuit from this computer. Circuit does not remove your projects.")
            .option("--confirm", "Remove Circuit without a question.")
            .action(async (flags) => App.uninstall(flags.confirm ?? false));

        program
            .command("migrate")
            .description(
                "Change a Circuit 0.x project into a v1 project. The file `MIGRATION.md` shows the tasks that you must do manually."
            )
            .argument("<v0-folder>", "The folder of the 0.x project. The packages of the project must be there.")
            .option("--out <folder>", "An empty folder for the v1 project. The default is `<v0-folder>-v1`.")
            .option("--config <file>", "The name of the 0.x config file in the folder.", "circuit.config.ts")
            .option(
                "--yes",
                "Without a question, put a copy of the `.env` file of the 0.x project in the secrets. The password comes from `CIRCUIT_SECRETS_PASSWORD`."
            )
            .action(async (folder, flags) => Migrate.run(folder, { ...flags, yes: flags.yes ?? false }));

        program
            .command("renumber")
            .description("Change the port names of the project to the port numbers of the real devices.")
            .option("--confirm", "Change the files without a question.")
            .option("--keep", "Change no file, because each name has the number of the real device.")
            .action(async (flags: { confirm?: true; keep?: true }) =>
                PortNumbering.run(ProjectCommands.findOrFail(), { confirmed: flags.confirm ?? false, keep: flags.keep ?? false })
            );

        program
            .command("setup", { hidden: true })
            .description("Prepare the project in a folder, or start a new project. The installer runs this command.")
            .argument("[folder]", "The folder of the project.")
            .action(async (folder) => Setup.run(folder, { existing: "ready" }));

        program
            .command("studio-data", { hidden: true })
            .description("Print the data of the project as JSON. Studio runs this command.")
            .argument("<folder>", "The folder of the project.")
            .action(async (folder) => {
                const { StudioDataReader } = await import("../studio/data");
                process.stdout.write(JSON.stringify(await StudioDataReader.gather(folder)));
            });

        program
            .command("hook", { hidden: true })
            .description("Run the checks of a git hook. The git hooks of the project run this command.")
            .argument("<name>", "The name of the hook: `pre-commit`.")
            .action(async (name) => Cli.hook(name));

        return program;
    }

    private static port(value: string): number {
        const port = Number(value);
        if (!Number.isInteger(port) || port < 1 || port > Cli.MAX_PORT)
            throw new InvalidArgumentError("Give a port from 1 to 65535, such as 4600.");
        return port;
    }

    private static async studio(flags: { port: number; host: string; allowHost?: string[]; open: boolean }): Promise<void> {
        const root = ProjectCommands.findOrFail();
        Setup.prepare(root);
        await PortNumbering.ready(root);

        const { StudioServer } = await import("../studio/server");
        const url = await Ui.step("Start Studio", () =>
            StudioServer.start({ root, port: flags.port, host: flags.host, allowHosts: flags.allowHost ?? [] })
        );
        const local = StudioServer.isLoopback(flags.host);

        Ui.done(`Circuit Studio is at ${url}${local ? "" : `, on ${flags.host}:${flags.port}`}. To stop it, press Ctrl+C.`);
        if (!local) Ui.warn("All persons that can connect to this address can see the project. Put Studio behind a proxy with a login.");
        if (flags.open && local) StudioServer.openBrowser(url);
    }

    private static async update(app: boolean, request: UpdateRequest): Promise<void> {
        const root = ProjectCommands.find();
        if (root && Installation.binary()) Versions.remember(root);
        if (app || !root) {
            await Updates.select(request);
            return;
        }

        const packaged = Setup.pinned(root);
        if (!packaged) {
            await Versions.updateProject(root, request);
            return;
        }

        const current = packaged.replace(/^[\^~]/, "");
        const target = await Releases.select(request, current, "This project");
        if (!target) return;

        await Ui.step(`Write Circuit ${target} in package.json`, async () => {
            const result = spawnSync("bun", ["add", "--dev", "--exact", `${Setup.PACKAGE}@${target}`], {
                cwd: root,
                encoding: "utf8",
                shell: process.platform === "win32",
            });
            if (result.status !== 0) throw new Error(`\`bun add\` stopped with an error: ${(result.stderr || result.stdout).trim()}`);
        });
    }

    private static async hook(name: string): Promise<void> {
        if (name !== "pre-commit") Ui.fail(`Circuit has no hook ${name}. The only hook is pre-commit.`);

        const stopOnSecretsProblem = (files: readonly string[]) => {
            const problems = GitHooks.stagedProblems(ProjectCommands.find() ?? process.cwd(), files);
            if (!problems.length) return;
            for (const problem of problems) Ui.error(problem);
            Ui.fail("\nCircuit stopped the commit, to keep the secrets out of git.");
        };

        stopOnSecretsProblem([SecretsFile.DEFAULT]);
        if (!ProjectCommands.find()) return;

        const project = await ProjectCommands.open({ experimental: true });
        stopOnSecretsProblem(project.secretsFiles());
        project.validate();

        const [command = process.execPath, ...args] = App.self();
        const env: Record<string, string | undefined> = { ...process.env, [GitHooks.CHECKING]: "1" };
        delete env[Versions.RUNNING];

        const others = process.env[GitHooks.CHECKING] ? [] : GitHooks.otherProjects(project.root);
        for (const inner of [...GitHooks.innerProjects(project.root), ...others]) {
            const name = relative(project.root, inner).replaceAll("\\", "/");
            console.log(Ui.bold(`\nThe project in ${name}`));

            const result = spawnSync(command, [...args, "hook", "pre-commit"], { cwd: inner, stdio: "inherit", env });
            if (result.error || result.status !== 0) Ui.fail(`\nThe project in ${name} stopped the commit.`);
        }
    }

    private static async menu(): Promise<string[]> {
        Ui.logo("Your network in TypeScript.");
        Ui.intro(`Circuit ${VERSION}`);

        if (!ProjectCommands.find()) {
            const choice = await Ui.select("This folder has no Circuit project. Select a command.", [
                { value: "new", label: "Start a new project" },
                { value: "update", label: "Update Circuit" },
                { value: "uninstall", label: "Uninstall Circuit", hint: "Circuit does not remove your projects" },
                { value: "exit", label: "Exit" },
            ]);
            if (choice === "exit") process.exit(0);
            return [choice];
        }

        const heading = (label: string): Choice<string> => ({ value: `#${label}`, label: Ui.dim(`── ${label} ──`), disabled: true });
        const choice = await Ui.select("Select a command.", [
            heading("Core"),
            { value: "validate", label: "Validate", hint: "check the full project" },
            { value: "diff", label: "Diff", hint: "show the changes to a device" },
            { value: "apply", label: "Apply", hint: "send the changes to a device" },
            heading("Utilities"),
            { value: "exec", label: "Execute", hint: "run read-only commands on a device" },
            { value: "bgp", label: "BGP", hint: "show the BGP sessions of a device" },
            { value: "access-console", label: "Access console", hint: "open the serial console of a device" },
            { value: "learn", label: "Learn", hint: "add the model of a new device to circuit.ts" },
            { value: "communities", label: "Communities", hint: "print the description of each BGP community" },
            { value: "addresses", label: "Addresses", hint: "show used and free address space" },
            { value: "sync", label: "Sync", hint: "update NetBox, LibreNMS, PeeringDB, or Prometheus" },
            { value: "studio", label: "Studio", hint: "open the project in your browser" },
            { value: "rename", label: "Rename", hint: "rename a device in all files of the project" },
            { value: "fmt", label: "Format files", hint: "correct the spaces and the line breaks" },
            heading("Secrets"),
            { value: "secrets", label: "Secrets", hint: "edit the secrets in a text editor" },
            heading("Circuit"),
            { value: "update", label: "Update Circuit" },
            { value: "uninstall", label: "Uninstall Circuit", hint: "Circuit does not remove your projects" },
            { value: "exit", label: "Exit" },
        ]);

        if (choice === "exit") process.exit(0);
        return [choice];
    }
}

try {
    await Cli.main(process.argv.slice(2));
} catch (error) {
    Ui.fail((error as Error).message);
}
