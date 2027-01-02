import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { Checks } from "../checks";
import type { Adapter } from "../config/adapter";
import { Address } from "../core/address";
import { AddressSpace } from "../core/address-space";
import { Cabling } from "../core/cabling";
import { NatLookup } from "../core/nat-lookup";
import { Registries } from "../core/registries";
import { Secrets } from "../core/secrets";
import type { Device, Finding } from "../model";
import { Platforms } from "../platforms";
import { BgpWait } from "../platforms/bgp-wait";
import type { ApplyOptions, BgpLogLine, BgpSession, ExecContext, Plan, Platform, ReadSession, Tool } from "../platforms/platform";
import { ProjectPlatform } from "../platforms/project-platform";
import { ProjectError, Project } from "../project";
import type { ProjectRead } from "../project";
import { ConsoleScript, SerialConsole } from "../transport/console";
import type { ConsoleSession } from "../transport/console";
import { PathCheck } from "../transport/path-check";
import { AdapterIssue } from "./adapter-issue";
import { PortNumbering } from "./port-numbering";
import { Communities } from "./communities";
import type { CommunityFormat } from "./communities";
import { Remember } from "./remember";
import { Rename } from "./rename";
import type { RenamePlan } from "./rename";
import { SecretsPassword } from "./secrets-password";
import { Setup } from "./setup";
import { Ui } from "./ui";

export type ReachFlags = { secrets?: boolean; rollback?: number; console?: boolean; experimental?: boolean };

export class ProjectCommands {
    private static readonly CTRL_RIGHT_BRACKET = 0x1d;

    static readonly ROLLBACK_MINUTES = 10;

    static readonly BGP_LOG_MINUTES = 5;

    private static readonly SECOND_MS = 1000;

    private static readonly PLAN_LINE_CHARS = 220;
    private static readonly MENTION_CHARS = 160;

    readonly devices: Device[];

    private constructor(
        readonly root: string,
        readonly project: ProjectRead,
        private readonly options: ApplyOptions,
        private readonly experimental = false
    ) {
        this.devices = project.networks.flatMap((network) => Object.values(network.devices));
    }

    static find(): string | undefined {
        let current = process.cwd();
        while (true) {
            if (existsSync(join(current, "circuit.ts"))) return current;

            const parent = dirname(current);
            if (parent === current) return undefined;
            current = parent;
        }
    }

    static findOrFail(): string {
        return (
            ProjectCommands.find() ??
            Ui.fail(
                "This folder and the folders above it have no `circuit.ts`. Go to the folder of a project, or start a project with `circuit new`."
            )
        );
    }

    static async open(flags: ReachFlags = {}): Promise<ProjectCommands> {
        const root = ProjectCommands.findOrFail();

        Setup.prepare(root);
        await PortNumbering.ready(root);
        Secrets.useRoot(root);
        Ui.filterOutput((text) => Secrets.scrub(text));

        let project: ProjectRead;
        try {
            project = await Ui.step("Read the project", () => Project.read(root));
        } catch (error) {
            if (error instanceof ProjectError) Ui.fail(`${error.lines.join("\n")}\n\n${error.lines.length} error(s).`);
            throw error;
        }

        for (const warning of project.warnings) Ui.warn(warning.message);

        const names = project.networks.flatMap((network) => Object.keys(network.devices));
        const twice = names.filter((name, i) => names.indexOf(name) !== i);
        if (twice.length) Ui.fail(`${twice.join(", ")}: two networks use the same hostname. Give each device a different hostname.`);

        const options: ApplyOptions = {
            secrets: flags.secrets ?? false,
            rollback: flags.rollback ?? ProjectCommands.ROLLBACK_MINUTES,
            ...(flags.experimental ? { experimental: true } : {}),
            ...(flags.console ? { console: true } : {}),
        };

        const commands = new ProjectCommands(root, project, options, flags.experimental ?? false);
        Secrets.watch(commands.references());
        return commands;
    }

    async pick(name: string | undefined, devices: readonly Device[] = this.devices): Promise<Device> {
        if (name !== undefined) {
            const known = this.devices.map((device) => device.name).join(", ");
            return (
                this.devices.find((device) => device.name === name) ??
                Ui.fail(`The project has no device ${name}. Its devices are: ${known}`)
            );
        }

        if (!devices.length) Ui.fail("The project has no devices.");
        if (!Ui.interactive) Ui.fail("Give the name of the device.");

        return Ui.select(
            "Select a device.",
            devices.map((device) => ({ value: device, label: device.name, hint: device.platform }))
        );
    }

    async sync(target: string | undefined, confirmed: boolean): Promise<void> {
        this.guard(this.devices);

        const { SyncCommand } = await import("./sync");
        await SyncCommand.run(this.root, this.project, target, confirmed);
    }

    addresses(prefix: string | undefined, length: number | undefined, format: "text" | "json"): void {
        if (prefix !== undefined && !Address.isCidr(prefix)) Ui.fail(`${prefix} is not a prefix. Write a prefix such as 192.0.2.0/24.`);

        const owned: Record<string, Record<string, string>> = {};
        for (const network of this.project.networks) {
            const prefixes: Record<string, Record<string, string>> = network.settings.prefixes ?? {};
            const named = (group: string) => (this.project.networks.length > 1 ? `${network.name}.${group}` : group);
            for (const [group, members] of Object.entries(prefixes)) owned[named(group)] = { ...members };
        }

        const report = AddressSpace.report(this.devices, owned, prefix);
        process.stdout.write(format === "json" ? `${JSON.stringify(report, null, 2)}\n` : AddressSpace.text(report, length));
    }

    natLookup(address: string, port: number | undefined, format: "text" | "json"): void {
        if (!Address.isValid(address) || Address.family(address) !== "ipv4")
            Ui.fail(`${address} is not an IPv4 address. Write an address such as 198.51.100.7.`);

        const found = NatLookup.find(this.devices, address, port);
        if (!found.answers.length) {
            if (found.notes.length) Ui.fail(found.notes.join("\n"));

            const where = found.pools.length
                ? `The pools are:\n${found.pools.map((pool) => `  ${pool}`).join("\n")}`
                : "No device has a `firewall.nat.source` rule with `to_pool`.";
            Ui.fail(`${address} is not in a NAT pool, and not in a prefix of subscribers (\`if.src\`). ${where}`);
        }

        process.stdout.write(
            format === "json" ? `${JSON.stringify(found.answers, null, 2)}\n` : NatLookup.text(found.answers, address, port)
        );
    }

    async communities(name: string | undefined, format: CommunityFormat): Promise<void> {
        const schemes = this.project.networks.filter((network) => network.communities.length);
        if (!schemes.length) Ui.fail("No network has communities in `circuit.ts`.");

        const named = name === undefined ? undefined : this.project.networks.find((network) => network.name === name);
        if (name !== undefined && !named)
            Ui.fail(
                `The project has no network ${name}. Its networks are: ${this.project.networks.map((network) => network.name).join(", ")}`
            );
        if (named && !named.communities.length) Ui.fail(`${name} has no communities in \`circuit.ts\`.`);

        const [only] = schemes;
        const network =
            named ??
            (schemes.length === 1 && only
                ? only
                : Ui.interactive
                  ? await Ui.select(
                        "Select a network.",
                        schemes.map((each) => ({ value: each, label: each.name, hint: each.asn === undefined ? "" : `AS${each.asn}` }))
                    )
                  : Ui.fail(`Give one of the networks: ${schemes.map((each) => each.name).join(", ")}.`));

        process.stdout.write(Communities.text(network, format));
    }

    private static async fetched(device: Device): Promise<Device> {
        const sourced = Object.values(device.routing?.prefix_sets ?? {}).filter((set) => set && "source" in set).length;
        if (!sourced) return device;

        try {
            return await Ui.step(`Fetch ${sourced} prefix set(s) from their registries`, () =>
                Registries.resolve(device, (line) => console.log(Ui.dim(`   ${line}`)))
            );
        } catch (error) {
            Ui.fail(error instanceof Error ? error.message : String(error));
        }
    }

    private allows(adapter: Platform, tool: Tool): boolean {
        return this.experimental || !adapter.experimentalTools.includes(tool);
    }

    private async withSecrets(device: Device): Promise<Device> {
        const network = this.project.networks.find((each) => device.name in each.devices);
        Secrets.useFile(network ? Project.secretsFile(network) : undefined);
        await SecretsPassword.unlock(Secrets.lockedFor(device));
        await Remember.offer();
        return device;
    }

    secretsFiles(): string[] {
        return [...new Set(this.project.networks.map((network) => Project.secretsFile(network)))];
    }

    private optionsFor(device: Device): ApplyOptions {
        return this.options.console || !device.connection.host ? { ...this.options, console: true } : this.options;
    }

    private adapterOf(device: Device): Platform {
        const adapter = Platforms.find(device.platform) ?? Ui.fail(`Circuit has no adapter for ${device.platform}.`);
        if (!this.optionsFor(device).console) return adapter;

        if (!adapter.console)
            Ui.fail(
                `${device.name}: Circuit cannot connect to ${device.platform} through a console.${adapter instanceof ProjectPlatform ? " To use the console, add `cli.console` to the adapter." : ""}`
            );
        if (!device.connection.console) Ui.fail(`${device.name}: \`connection.console\` is necessary for \`--console\`.`);
        return adapter;
    }

    private modelFindings(): Finding[] {
        return this.project.networks.flatMap((network) =>
            Checks.run(Object.values(network.devices), network.settings.checks, { experimental: this.experimental })
        );
    }

    private guard(devices: readonly Device[], all: readonly Finding[] = this.modelFindings()): void {
        const relevant = new Set(devices.map((device) => device.name));
        const findings = all.filter((finding) => !finding.device || relevant.has(finding.device));

        for (const finding of findings) {
            const where = finding.device ? `${finding.device}: ` : "";
            if (finding.level === "error") Ui.error(`${where}${finding.message}`);
            else Ui.warn(`${where}${finding.message}`);
        }

        const errors = findings.filter((finding) => finding.level === "error").length;
        if (errors) Ui.fail(`\n${errors} error(s).`);
    }

    private static printPlan(device: Device, plan: Plan): number {
        const commands = plan.steps.reduce((count, step) => count + step.send.length, 0);
        if (!plan.steps.length && !plan.problems.length) {
            Ui.done(`${device.name} matches its config.`);
            return 0;
        }

        console.log(`\n${Ui.bold(device.name)}: ${commands} command(s) in ${plan.steps.length} step(s)`);

        for (const step of plan.steps) {
            console.log(`  ${Ui.bold(step.title)}`);
            for (const line of step.show) console.log(`    ${line.slice(0, ProjectCommands.PLAN_LINE_CHARS)}`);
        }

        for (const problem of plan.problems) Ui.error(problem);

        return commands + plan.problems.length;
    }

    private async checkCabling(device: Device, adapter: Platform): Promise<void> {
        const lldp = Cabling.runsAnywhere(device) && adapter.neighbors !== undefined;
        const session = adapter.moduleWarnings && (await this.cablingSession(device, adapter, lldp));

        try {
            if (lldp) await this.checkLinks(device, adapter, session);
            if (session) await ProjectCommands.checkModules(device, adapter, session);
        } finally {
            session?.close();
        }
    }

    private async cablingSession(device: Device, adapter: Platform, lldp: boolean): Promise<ReadSession | undefined> {
        try {
            return await adapter.session(device, this.optionsFor(device));
        } catch (error) {
            if (lldp) throw error;
            ProjectCommands.warnUnreadModules(device, error);
            return undefined;
        }
    }

    private async checkLinks(device: Device, adapter: Platform, session: ReadSession | undefined): Promise<void> {
        const neighbors = await Ui.step(`Read the LLDP neighbors of ${device.name}`, () =>
            adapter.neighbors!(device, this.devices, { ...this.optionsFor(device), session })
        );
        for (const finding of Cabling.compare(this.devices, new Map([[device.name, neighbors]])))
            Ui.warn(`${device.name}: ${finding.message}`);
    }

    private static async checkModules(device: Device, adapter: Platform, session: ReadSession): Promise<void> {
        try {
            const warnings = await Ui.step(`Read the modules in the ports of ${device.name}`, () =>
                adapter.moduleWarnings!(device, session)
            );
            for (const warning of warnings) Ui.warn(`${device.name}: ${warning}`);
        } catch (error) {
            ProjectCommands.warnUnreadModules(device, error);
        }
    }

    private static warnUnreadModules(device: Device, error: unknown): void {
        Ui.warn(`${device.name}: Circuit cannot check the modules in the ports: ${(error as Error).message}`);
    }

    private async plan(device: Device, adapter: Platform): Promise<Plan> {
        const live = await Ui.step(`Read the config of ${device.name}`, () => adapter.read(device, this.devices, this.optionsFor(device)));
        await this.checkCabling(device, adapter);

        return adapter.plan(adapter.render(device), live, this.options);
    }

    validate(): void {
        this.guard(this.devices);
        Ui.done(`${this.devices.length} device(s), no errors.`);
    }

    async diff(name: string | undefined, file?: string): Promise<void> {
        if (file !== undefined) return this.diffFile(name, file);

        const device = await ProjectCommands.fetched(await this.withSecrets(await this.pick(name)));
        this.guard([device]);

        const adapter = this.adapterOf(device);
        const changes = ProjectCommands.printPlan(device, await this.plan(device, adapter));

        await Remember.offer();
        process.exit(changes ? 1 : 0);
    }

    private async diffFile(name: string | undefined, file: string): Promise<void> {
        const device = await this.pick(name);
        this.guard([device]);
        const adapter = Platforms.find(device.platform);
        if (!adapter?.fromFile)
            Ui.fail(`${device.name}: \`--file\` is only for a device with an adapter of the project, and not for ${device.platform}.`);

        const path = resolve(process.cwd(), file);
        if (!existsSync(path)) Ui.fail(`There is no file ${file}.`);

        const saved = adapter.fromFile(readFileSync(path, "utf8"));
        process.exit(ProjectCommands.printPlan(device, adapter.plan(adapter.render(device), saved, this.options)) ? 1 : 0);
    }

    shareAdapter(name: string): void {
        const adapters = this.project.networks.flatMap(({ settings }) => (settings.adapters ?? []) as readonly Adapter[]);
        const adapter = adapters.find((each) => each.name === name);
        const known = [...new Set(adapters.map((each) => each.name))].join(", ");
        if (!adapter) return Ui.fail(`The project has no adapter ${name}. ${known ? `Its adapters are: ${known}` : "It has no adapters."}`);
        if (!existsSync(join(this.root, "adapters", name)))
            return Ui.fail(`Circuit reads an adapter from adapters/${name}/. Move the files of the adapter to that folder.`);

        const issue = new AdapterIssue(this.root, adapter);
        const { tooLong } = issue.write();
        Ui.done(`Circuit wrote the text of an issue in ${issue.file}. Circuit did not send it.`);
        Ui.warn(
            "Read the text before you send it, because all persons can read the issue. Remove the names, addresses, and secrets of your network."
        );
        if (tooLong) Ui.warn("The text is too long for one issue. Put the files in a comment, or in a repository.");
        console.log(`Then put the text in a new issue: ${issue.link}`);
    }

    async apply(name: string | undefined, confirmed: boolean, force: boolean): Promise<void> {
        const device = await ProjectCommands.fetched(await this.withSecrets(await this.pick(name)));
        this.guard([device]);
        const adapter = this.adapterOf(device);
        const unavailable = adapter.applyProblem?.(this.options);
        if (unavailable) Ui.fail(`${device.name}: ${unavailable}`);

        await this.checkPath(device, force);

        const plan = await this.plan(device, adapter);
        if (!ProjectCommands.printPlan(device, plan)) return;

        if (plan.problems.length) Ui.fail("\nCircuit did not send the changes. First correct the problems above.");

        if (!confirmed) {
            if (!Ui.interactive) Ui.fail("\nCircuit did not send the changes. Without a terminal, add `--confirm`.");
            console.log();
            if (!(await Ui.confirm(`Send these changes to ${device.name}?`))) {
                console.log("Circuit did not send the changes.");
                return;
            }
        }

        const untested = !this.allows(adapter, "health");
        if (adapter.health && untested && Object.keys(device.routing?.bgp?.neighbors ?? {}).length)
            console.log(
                `\nCircuit does not check the BGP sessions after the change. On ${device.platform}, this check comes from the documentation of the vendor, and is not tested on a real device. To check the sessions, add \`--experimental\`.`
            );
        const health =
            adapter.health &&
            !untested &&
            (await Ui.step(`Read the state of ${device.name} before the change`, () =>
                adapter.health!(device, plan, this.optionsFor(device))
            ));

        await Ui.step(`Send the changes to ${device.name}`, () => adapter.apply(device, this.devices, plan, this.optionsFor(device)));

        if (!health) {
            Ui.done(`Circuit applied the changes to ${device.name}.`);
            return;
        }

        const problems = await Ui.step(`Check ${device.name} after the change`, () => health.run());
        if (problems.length)
            Ui.fail(
                `\nCircuit sent the changes, but the device has these problems:\n${problems.map((problem) => `  ${problem}`).join("\n")}`
            );

        Ui.done(`Circuit applied the changes to ${device.name}, and found no problems.`);
    }

    async exec(
        name: string | undefined,
        given: string[],
        file: string | undefined,
        timeoutSeconds: number,
        context?: ExecContext
    ): Promise<void> {
        const device = await this.withSecrets(await this.pick(name));
        const adapter = this.adapterOf(device);

        if (context) {
            if (!adapter.contextProblem)
                Ui.fail(`Use \`--vdom\` and \`--global\` only for a FortiGate with VDOMs. ${device.name} runs ${device.platform}.`);
            const problem = adapter.contextProblem(device, context);
            if (problem) Ui.fail(problem);
        }

        const fromFile = file ? readFileSync(resolve(process.cwd(), file), "utf8").split(/\r?\n/) : [];
        const listed = fromFile.map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
        const commands = [...given, ...listed];
        if (!commands.length && Ui.interactive)
            commands.push(await Ui.text("Type a command.", { check: (value) => (value.trim() ? undefined : "Type a command.") }));
        if (!commands.length) Ui.fail("Give a command, or a file with `--file`.");

        const unsafe = commands.filter((command) => /\p{Cc}/u.test(command));
        if (unsafe.length)
            Ui.fail(
                `Circuit did not send the commands. A command must be one line, without a tab or a different control character. Give each line as one command, or put the lines in a file for \`--file\`.\n${unsafe.map((command) => `  ${JSON.stringify(command)}`).join("\n")}`
            );

        const rejected = commands.filter((command) => !adapter.readOnly(command));
        if (rejected.length) {
            Ui.fail(
                `Circuit did not send the commands. On ${device.platform}, Circuit accepts only commands that read, and it does not accept the commands below. To make a change, use \`circuit apply\`.\n${rejected.map((command) => `  ${command}`).join("\n")}`
            );
        }

        const session = await Ui.step(`Connect to ${device.name}`, () => adapter.session(device, { ...this.optionsFor(device), context }));
        const timeout = timeoutSeconds * ProjectCommands.SECOND_MS;
        let unfinished = false;

        try {
            for (const command of commands) {
                const started = Date.now();
                let output: string;

                try {
                    const answer = await Ui.step(command, () => session.run(command, timeout));
                    output = adapter.scrubOutput?.(answer, command) ?? answer;
                } catch (error) {
                    output = `stopped: ${(error as Error).message}`;
                    unfinished = true;
                }

                const took = Date.now() - started;
                const stoppedAtLimit = !unfinished && took >= timeout ? `\n(stopped at the limit of ${timeoutSeconds} seconds)` : "";
                const block = `${Ui.bold(`>>> ${command}`)}  ${Ui.dim(`(${(took / ProjectCommands.SECOND_MS).toFixed(1)}s)`)}\n${output.replace(/\r/g, "").trimEnd()}${stoppedAtLimit}\n\n`;
                process.stdout.write(block);

                if (unfinished) break;
            }
        } finally {
            session.close();
        }

        if (unfinished) process.exitCode = 1;
    }

    async rename(from: string | undefined, to: string | undefined, file: boolean | undefined, confirmed: boolean): Promise<void> {
        const device = await this.pick(from);
        const network = this.project.networks.find((candidate) => device.name in candidate.devices)!;
        const declaring =
            network.files[device.name] ?? Ui.fail(`Circuit cannot find the file of ${device.name}. Rename the device manually.`);

        const check = (name: string) => {
            if (!Rename.HOSTNAME.test(name))
                return `${name} is not a hostname. Use only letters, digits, and the symbols \`.\`, \`-\`, and \`_\`. Start with a letter or a digit.`;
            return this.devices.some((candidate) => candidate.name === name)
                ? `The project has a device with the name ${name}. Give a different name.`
                : undefined;
        };
        const name =
            to ??
            (Ui.interactive
                ? await Ui.text(`Type the new name of ${device.name}.`, { check })
                : Ui.fail("Give the new name of the device."));
        const wrong = check(name);
        if (wrong) Ui.fail(wrong);

        const namedAfter = basename(declaring, extname(declaring)) === device.name;
        const moveFile =
            file ??
            (namedAfter && Ui.interactive ? await Ui.confirm(`Also rename ${declaring} to ${name}${extname(declaring)}?`, true) : false);

        let plan: RenamePlan;
        try {
            plan = Rename.plan(this.root, device.name, name, { declaring, file: moveFile });
        } catch (error) {
            Ui.fail((error as Error).message);
        }

        for (const change of plan.changes) {
            console.log(Ui.bold(`${change.file}:${change.line}`));
            console.log(Ui.red(`  - ${change.before.trim()}`));
            console.log(Ui.green(`  + ${change.after.trim()}`));
        }
        for (const move of plan.moves) console.log(`${Ui.bold("move")} ${move.from} to ${move.to}`);

        if (plan.mentions.length) {
            console.log(`\nThese lines have ${device.name} in other text. If they refer to the device, change them manually:`);
            for (const mention of plan.mentions)
                console.log(`  ${mention.file}:${mention.line}  ${mention.text.slice(0, ProjectCommands.MENTION_CHARS)}`);
        }

        if (!confirmed) {
            if (!Ui.interactive) Ui.fail("\nCircuit did not write the changes. Without a terminal, add `--confirm`.");
            console.log();
            if (!(await Ui.confirm(`Rename ${device.name} to ${name}?`))) {
                console.log("Circuit did not write the changes.");
                return;
            }
        }

        Rename.apply(this.root, plan);
        Ui.done(
            `Circuit renamed ${device.name} to ${name} in the project. Run \`circuit validate\`, and then \`circuit apply ${name}\` to change the hostname on the device.`
        );
    }

    references(): string[] {
        return [...Secrets.referencesIn([this.devices, this.project.networks.map((network) => network.settings.integrations)])].sort();
    }

    async bgp(
        deviceName: string | undefined,
        flags: { neighbors?: string; wait?: true | number; max: number; log?: true | number; clearLimit?: true }
    ): Promise<void> {
        const device = await this.withSecrets(await this.bgpDevice(deviceName));
        const pattern = flags.neighbors;
        const adapter = this.adapterOf(device);

        const supported = Platforms.all()
            .filter((platform) => platform.bgpSessions)
            .map((platform) => platform.name)
            .join(", ");
        if (!adapter.bgpSessions) Ui.fail(`\`circuit bgp\` is not available for ${device.platform}. It is available for ${supported}.`);
        if (!this.allows(adapter, "bgp"))
            Ui.fail(
                `On ${device.platform}, \`circuit bgp\` comes from the documentation of the vendor, and is not tested on a device with BGP sessions. To run it, add \`--experimental\`. Then compare the output with the device.`
            );
        if (flags.log && !adapter.bgpLog) Ui.fail(`\`circuit bgp --log\` is not available for ${device.platform}.`);
        if (flags.clearLimit && !adapter.bgpClearLimit) Ui.fail(`\`circuit bgp --clear-limit\` is not available for ${device.platform}.`);
        if (flags.clearLimit && flags.wait !== undefined)
            Ui.fail(
                "You cannot use `--clear-limit` and `--wait` together. First use `--clear-limit`, and then use `--wait` in a second command."
            );

        let matcher: RegExp;
        try {
            matcher = new RegExp(pattern ?? ".");
        } catch (error) {
            Ui.fail(`${pattern} is not a regular expression: ${(error as Error).message}.`);
        }

        const names = Object.keys(device.routing?.bgp?.neighbors ?? {});
        if (!names.length) Ui.fail(`${device.name} has no BGP neighbors in its config.`);

        const shown = names.filter((name) => matcher.test(name));
        if (!shown.length) Ui.fail(`No BGP neighbor of ${device.name} matches ${matcher}. Its neighbors are: ${names.join(", ")}.`);

        const want = flags.wait === undefined ? 0 : flags.wait === true ? shown.length : flags.wait;
        const session = await Ui.step(`Connect to ${device.name}`, () => adapter.session(device, this.optionsFor(device)));

        try {
            const read = () =>
                Ui.step(`Read the BGP sessions of ${device.name}`, async () =>
                    (await adapter.bgpSessions!(device, session)).filter((neighbor) => shown.includes(neighbor.neighbor))
                );

            if (flags.clearLimit) {
                await ProjectCommands.clearLimits(adapter, session, read);
                return;
            }

            const limits = { seconds: flags.max, every: BgpWait.COMMAND.every };
            const until = () =>
                BgpWait.until(
                    read,
                    (sessions) => BgpWait.upCount(sessions) >= want,
                    limits,
                    (sessions) =>
                        console.log(
                            `${new Date().toLocaleTimeString()}: ${BgpWait.upCount(sessions)}/${want} up. Circuit will read again in ${limits.every} s.`
                        )
                );
            const sessions = want ? await Ui.step(`Wait until ${want} BGP session(s) of ${device.name} are up`, until) : await until();

            ProjectCommands.printBgp(sessions);
            if (BgpWait.upCount(sessions) < want) process.exitCode = 1;

            if (flags.log)
                await ProjectCommands.printBgpLog(adapter, session, flags.log === true ? ProjectCommands.BGP_LOG_MINUTES : flags.log);
        } finally {
            session.close();
        }
    }

    private static async clearLimits(adapter: Platform, session: ReadSession, read: () => Promise<BgpSession[]>): Promise<void> {
        const sessions = await read();
        const closed = sessions.filter((bgp) => bgp.limit);

        if (!closed.length) {
            ProjectCommands.printBgp(sessions);
            console.error("\nNo session closed because of its prefix limit. Circuit did not clear a session.");
            process.exitCode = 1;
            return;
        }

        for (const bgp of sessions)
            if (!bgp.limit) console.log(`${bgp.neighbor}: its prefix limit did not close it, and Circuit does not clear it`);
        await Ui.step(`Clear ${closed.map((bgp) => bgp.neighbor).join(", ")}`, () => adapter.bgpClearLimit!(session, closed));
        console.log(
            `Circuit cleared ${closed.map((bgp) => bgp.neighbor).join(", ")}. If a neighbor continues to send too many prefixes, its session closes again.\n`
        );

        ProjectCommands.printBgp(await read());
    }

    private async bgpDevice(name: string | undefined): Promise<Device> {
        if (name !== undefined) return this.pick(name);

        const withBgp = this.devices.filter((device) => Object.keys(device.routing?.bgp?.neighbors ?? {}).length);
        if (withBgp.length === 1) return withBgp[0]!;
        if (!withBgp.length) Ui.fail("No device in the project has BGP neighbors.");
        if (Ui.interactive) return this.pick(undefined, withBgp);

        return Ui.fail(`More than one device has BGP neighbors. Give one of these: ${withBgp.map((device) => device.name).join(", ")}.`);
    }

    private static printBgp(sessions: readonly BgpSession[]): void {
        const showsCause = sessions.some((session) => session.reason);
        const columns = [
            { title: "Neighbor" },
            { title: "State" },
            { title: "Prefixes", right: true },
            { title: "Uptime" },
            { title: "Remote" },
            ...(showsCause ? [{ title: "Cause" }] : []),
        ];
        const rows = sessions.map((session) => [
            session.neighbor,
            session.established ? Ui.green("up") : Ui.red("DOWN"),
            session.prefixes,
            session.uptime,
            session.remote,
            ...(showsCause ? [ProjectCommands.downReason(session)] : []),
        ]);

        console.log(Ui.table(columns, rows));
        console.log(`${BgpWait.upCount(sessions)}/${sessions.length} up`);

        for (const burst of BgpWait.limitBursts(sessions)) {
            const names = burst.map((session) => session.neighbor);
            const listed = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
            const seconds = Math.round((burst.at(-1)!.limit!.stoppedAt! - burst[0]!.limit!.stoppedAt!) / ProjectCommands.SECOND_MS);

            console.log(
                `\n${listed} closed because of their prefix limits in ${seconds} s, from ${burst[0]!.limit!.stopped}. The usual cause is a route leak upstream, not an increase in correct routes. Before you increase a limit, find the leak. Then clear the sessions with \`--clear-limit\`.`
            );
        }
    }

    private static downReason(session: BgpSession): string {
        const { limit } = session;
        if (!limit) return session.reason ?? "";

        const over = limit.max !== undefined ? `: more than ${limit.max} prefixes` : "";
        const when = limit.stopped ? `, closed ${limit.stopped}` : "";
        return `${session.reason}${over}${when}`;
    }

    private static async printBgpLog(adapter: Platform, session: ReadSession, minutes: number): Promise<void> {
        const lines = ProjectCommands.foldLog(
            await Ui.step(`Read the BGP log of the last ${minutes} min`, () => adapter.bgpLog!(session, minutes))
        );
        const text = `\n--- BGP log, last ${minutes} min\n${lines.join("\n") || "(empty)"}\n`;

        process.stdout.write(text);
    }

    private static foldLog(lines: readonly BgpLogLine[]): string[] {
        const folded = new Map<string, { count: number; first: string; last: string }>();

        for (const { at, message } of lines) {
            const seen = folded.get(message);
            if (seen) {
                seen.count++;
                seen.last = at;
            } else {
                folded.set(message, { count: 1, first: at, last: at });
            }
        }

        return [...folded].map(([message, { count, first, last }]) => {
            const lastTime = last.split(" ")[1] ?? last;
            return count > 1 ? `${first}..${lastTime} x${count}  ${message}` : `${first}  ${message}`;
        });
    }

    async accessConsole(name: string | undefined, lines: string[], raw: boolean): Promise<void> {
        const device = await this.withSecrets(await this.pick(name));
        const dialect =
            Platforms.find(device.platform)?.console ?? Ui.fail(`Circuit cannot connect to ${device.platform} through a console.`);
        const serial = device.connection.console ?? Ui.fail(`${device.name} has no \`connection.console\`.`);
        const login = raw ? undefined : SerialConsole.of(device);

        let opened: ConsoleSession;
        try {
            opened = await Ui.step(`Open the console of ${device.name}, ${serial.port}`, () => SerialConsole.open(serial, 1));
        } catch (error) {
            Ui.fail(`${device.name}: ${SerialConsole.explain(error, serial.port)}`);
        }

        let loggedIn = false;
        let leaving = false;

        const leave = async (code: number) => {
            if (leaving) return;
            leaving = true;

            if (process.stdin.isTTY) process.stdin.setRawMode(false);
            if (loggedIn) opened.channel.write(`${dialect.logout}\n`);

            await opened.close();
            process.exit(code);
        };

        for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => void leave(Ui.INTERRUPTED_EXIT_CODE));

        opened.channel.on("close", () => {
            if (leaving) return;

            console.error("\nThe console closed.");
            process.exit(1);
        });

        if (login) {
            try {
                await Ui.step(`Log in to the console of ${device.name} as ${login.user}`, () =>
                    SerialConsole.login(opened.channel, dialect, login.user, login.password, serial.password_only)
                );
            } catch (error) {
                console.error(`${device.name}: ${(error as Error).message}`);
                await leave(1);
            }
            loggedIn = true;
        }

        if (lines.length) {
            await ConsoleScript.run(opened.channel, lines, (answer) => process.stdout.write(answer));
            await leave(0);
            return;
        }

        ProjectCommands.join(opened, device, loggedIn ? login?.user : undefined, leave);
    }

    private static join(opened: ConsoleSession, device: Device, user: string | undefined, leave: (code: number) => Promise<void>): void {
        const stdin = process.stdin;
        const as = user ? ` as ${user}` : "";
        console.error(`You are on the console of ${device.name}${as}. To close it, press Ctrl-].`);

        opened.channel.on("data", (chunk: Buffer) => process.stdout.write(chunk));

        if (stdin.isTTY) stdin.setRawMode(true);

        stdin.on("data", (data: Buffer) => {
            const at = data.indexOf(ProjectCommands.CTRL_RIGHT_BRACKET);
            const keys = at !== -1 ? data.subarray(0, at) : data;

            if (keys.length) opened.channel.write(stdin.isTTY ? keys : keys.toString("utf8"));
            if (at !== -1) void leave(0);
        });

        stdin.on("end", () => void leave(0));
        stdin.resume();
    }

    private async checkPath(device: Device, force: boolean): Promise<void> {
        const host = device.connection.host;
        if (!host || this.optionsFor(device).console) return;

        const measure = await Ui.step(`Measure the path to ${host}`, () => PathCheck.measure(host));
        if (!measure) {
            console.log("path: Circuit did not measure it, because `ping` is not installed");
            return;
        }

        const { refuse, summary } = PathCheck.verdict(host, measure);
        console.log(`path: ${summary}`);
        if (!refuse) return;

        const limits = `${PathCheck.MAX_LOSS_PERCENT}% packet loss and an average of ${PathCheck.MAX_AVERAGE_MS} ms`;
        if (force) {
            console.log(`path: worse than the limit of ${limits}, but Circuit continues because of \`--force\``);
            return;
        }

        Ui.fail(
            `\nCircuit did not send the changes. The path is worse than the limit of ${limits}. With packet loss, a change can stop before its end, and can disconnect the device. Correct the path, or add \`--force\` to ignore the limit.`
        );
    }
}
