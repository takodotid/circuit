import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { Checks } from "../checks";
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
import { ProjectError, Project } from "../project";
import type { ProjectRead } from "../project";
import { ConsoleScript, SerialConsole } from "../transport/console";
import type { ConsoleSession } from "../transport/console";
import { PathCheck } from "../transport/path-check";
import { Communities } from "./communities";
import type { CommunityFormat } from "./communities";
import { Remember } from "./remember";
import { Rename } from "./rename";
import type { RenamePlan } from "./rename";
import { SecretsPassword } from "./secrets-password";
import { Setup } from "./setup";
import { Ui } from "./ui";

/** The flags of `diff` and `apply`: how a device is reached and what a plan sends. */
export type ReachFlags = { secrets?: boolean; rollback?: number; console?: boolean; experimental?: boolean };

export class ProjectCommands {
    /** Ctrl-], the key that leaves `circuit access-console`, as telnet uses it. */
    private static readonly LEAVE_KEY = 0x1d;

    /** `apply --rollback`'s default. */
    static readonly ROLLBACK_MINUTES = 10;

    /** `bgp --log`'s default. */
    static readonly BGP_LOG_MINUTES = 5;

    private static readonly SECOND_MS = 1000;

    /** How much of a plan's line, or of a line that mentions a renamed device, is printed. */
    private static readonly PLAN_LINE_CHARS = 220;
    private static readonly MENTION_CHARS = 160;

    readonly devices: Device[];

    private constructor(
        readonly root: string,
        readonly project: ProjectRead,
        /** `apply`'s flags, or the defaults for every other command. */
        private readonly options: ApplyOptions,
        /** `--experimental`, or a command that sends nothing to a device: fields a platform renders but has not tested are warnings, not errors, and its untested tools run. */
        private readonly experimental = false
    ) {
        this.devices = project.networks.flatMap((network) => Object.values(network.devices));
    }

    /** The working directory, or the nearest folder above it with `circuit.ts`. */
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
                "No Circuit project here: no circuit.ts in this folder or above it. Go to a project's folder, or start one with circuit new."
            )
        );
    }

    /** Stops with every error when the project can't be read. */
    static async open(flags: ReachFlags = {}): Promise<ProjectCommands> {
        const root = ProjectCommands.findOrFail();

        Setup.prepare(root);
        Secrets.useRoot(root);
        // A device's answer can quote a secret, as in an error about the line that holds it.
        Ui.filterOutput((text) => Secrets.scrub(text));

        let project: ProjectRead;
        try {
            project = await Ui.step("Reading the project", () => Project.read(root));
        } catch (error) {
            if (error instanceof ProjectError) Ui.fail(`${error.lines.join("\n")}\n\n${error.lines.length} error(s).`);
            throw error;
        }

        for (const warning of project.warnings) Ui.warn(warning.message);

        const names = project.networks.flatMap((network) => Object.keys(network.devices));
        const twice = names.filter((name, i) => names.indexOf(name) !== i);
        if (twice.length) Ui.fail(`${twice.join(", ")}: the same hostname in two networks. Give each device its own hostname.`);

        const options: ApplyOptions = {
            secrets: flags.secrets ?? false,
            rollback: flags.rollback ?? ProjectCommands.ROLLBACK_MINUTES,
            ...(flags.console ? { console: true } : {}),
        };

        const commands = new ProjectCommands(root, project, options, flags.experimental ?? false);
        Secrets.watch(commands.references());
        return commands;
    }

    /** Without a name, a person picks the device from a list. A script must name it. */
    async pick(name: string | undefined, devices: readonly Device[] = this.devices): Promise<Device> {
        if (name !== undefined) {
            const known = this.devices.map((device) => device.name).join(", ");
            return this.devices.find((device) => device.name === name) ?? Ui.fail(`No device ${name}. The project has: ${known}`);
        }

        if (!devices.length) Ui.fail("The project has no device yet.");
        if (!Ui.interactive) Ui.fail("Give the device's name.");

        return Ui.select(
            "Which device?",
            devices.map((device) => ({ value: device, label: device.name, hint: device.platform }))
        );
    }

    /** Stops on validation errors first, as `apply` does. */
    async sync(target: string | undefined, confirmed: boolean): Promise<void> {
        this.guard(this.devices);

        const { SyncCommand } = await import("./sync");
        await SyncCommand.run(this.root, this.project, target, confirmed);
    }

    /** The address space used and free under `prefix`, or under the space every network owns. */
    addresses(prefix: string | undefined, length: number | undefined, format: "text" | "json"): void {
        if (prefix !== undefined && !Address.isCidr(prefix)) Ui.fail(`${prefix} is not a prefix. Write one such as 192.0.2.0/24.`);

        const owned: Record<string, Record<string, string>> = {};
        for (const network of this.project.networks) {
            const prefixes: Record<string, Record<string, string>> = network.settings.prefixes ?? {};
            const named = (group: string) => (this.project.networks.length > 1 ? `${network.name}.${group}` : group);
            for (const [group, members] of Object.entries(prefixes)) owned[named(group)] = { ...members };
        }

        const report = AddressSpace.report(this.devices, owned, prefix);
        process.stdout.write(format === "json" ? `${JSON.stringify(report, null, 2)}\n` : AddressSpace.text(report, length));
    }

    /** Which subscriber an address and port of a NAT pool belong to, or where a subscriber leaves. From the config, never from a device. */
    natLookup(address: string, port: number | undefined, format: "text" | "json"): void {
        if (!Address.isValid(address) || Address.family(address) !== "ipv4")
            Ui.fail(`${address} is not an IPv4 address. Write one such as 198.51.100.7.`);

        const found = NatLookup.find(this.devices, address, port);
        if (!found.answers.length) {
            if (found.notes.length) Ui.fail(found.notes.join("\n"));

            const where = found.pools.length
                ? `The pools are:\n${found.pools.map((pool) => `  ${pool}`).join("\n")}`
                : "No device has a firewall.nat.source rule with to_pool.";
            Ui.fail(`${address} is in no NAT pool and in no subscribers' prefix (if.src). ${where}`);
        }

        process.stdout.write(
            format === "json" ? `${JSON.stringify(found.answers, null, 2)}\n` : NatLookup.text(found.answers, address, port)
        );
    }

    /** Without a name, the only network with a scheme, or one a person picks. */
    async communities(name: string | undefined, format: CommunityFormat): Promise<void> {
        const schemes = this.project.networks.filter((network) => network.communities.length);
        if (!schemes.length) Ui.fail("No network has communities in circuit.ts.");

        const named = name === undefined ? undefined : this.project.networks.find((network) => network.name === name);
        if (name !== undefined && !named)
            Ui.fail(`No network ${name}. The project has: ${this.project.networks.map((network) => network.name).join(", ")}`);
        if (named && !named.communities.length) Ui.fail(`${name} has no communities in circuit.ts.`);

        const [only] = schemes;
        const network =
            named ??
            (schemes.length === 1 && only
                ? only
                : Ui.interactive
                  ? await Ui.select(
                        "Which network?",
                        schemes.map((each) => ({ value: each, label: each.name, hint: each.asn === undefined ? "" : `AS${each.asn}` }))
                    )
                  : Ui.fail(`Give one of the networks: ${schemes.map((each) => each.name).join(", ")}.`));

        process.stdout.write(Communities.text(network, format));
    }

    /** The device with its prefix sets from a registry fetched now, so the plan holds them like any list written out. */
    private static async fetched(device: Device): Promise<Device> {
        const sourced = Object.values(device.routing?.prefix_sets ?? {}).filter((set) => set && "source" in set).length;
        if (!sourced) return device;

        try {
            return await Ui.step(`Fetching ${sourced} prefix set(s) from their registries`, () =>
                Registries.resolve(device, (line) => console.log(Ui.dim(`   ${line}`)))
            );
        } catch (error) {
            Ui.fail(error instanceof Error ? error.message : String(error));
        }
    }

    /** Whether a tool runs on this platform: one built from the vendor's documentation only with `--experimental`. */
    private allows(adapter: Platform, tool: Tool): boolean {
        return this.experimental || !adapter.experimentalTools.includes(tool);
    }

    /** Opens the device's secrets file, asking the person for its password when nothing else gives it. */
    private async withSecrets(device: Device): Promise<Device> {
        const network = this.project.networks.find((each) => device.name in each.devices);
        Secrets.useFile(network ? Project.secretsFile(network) : undefined);
        await SecretsPassword.unlock(Secrets.lockedFor(device));
        await Remember.offer();
        return device;
    }

    /** Relative to the project. */
    secretsFiles(): string[] {
        return [...new Set(this.project.networks.map((network) => Project.secretsFile(network)))];
    }

    /** How a device is reached: through its console when `--console` asks, or when it has no management address. */
    private optionsFor(device: Device): ApplyOptions {
        return this.options.console || !device.connection.host ? { ...this.options, console: true } : this.options;
    }

    /** Stops when the device is reached through its console and the adapter or the device has none. */
    private adapterOf(device: Device): Platform {
        const adapter = Platforms.find(device.platform) ?? Ui.fail(`No adapter for ${device.platform}.`);
        if (!this.optionsFor(device).console) return adapter;

        if (!adapter.console) Ui.fail(`${device.name}: Circuit can't reach ${device.platform} through a console yet.`);
        if (!device.connection.console) Ui.fail(`${device.name}: --console needs connection.console.`);
        return adapter;
    }

    /** What each platform can't express or does otherwise, and the built-in checks each network turns on. */
    private modelFindings(): Finding[] {
        return this.project.networks.flatMap((network) =>
            Checks.run(Object.values(network.devices), network.settings.checks, { experimental: this.experimental })
        );
    }

    /** Print what was found, and stop on an error about one of these devices. */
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

    /** Returns how many commands and problems the plan holds. */
    private static printPlan(device: Device, plan: Plan): number {
        const commands = plan.steps.reduce((count, step) => count + step.send.length, 0);
        if (!commands && !plan.problems.length) {
            Ui.done(`${device.name} already matches its config.`);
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

    /** Warns where LLDP and `link` disagree, and where a port doesn't fit its module, both read in one login. It only warns: LLDP can be off at the far end, and the config may be changed before the module. */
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

    /** The login for the neighbors and the modules. When it fails, only the neighbors stop the run, as a login of their own would. They don't try again: a device may lock the account. */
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
        const neighbors = await Ui.step(`Reading ${device.name}'s LLDP neighbors`, () =>
            adapter.neighbors!(device, this.devices, { ...this.optionsFor(device), session })
        );
        for (const finding of Cabling.compare(this.devices, new Map([[device.name, neighbors]])))
            Ui.warn(`${device.name}: ${finding.message}`);
    }

    private static async checkModules(device: Device, adapter: Platform, session: ReadSession): Promise<void> {
        try {
            const warnings = await Ui.step(`Reading the modules in ${device.name}'s ports`, () => adapter.moduleWarnings!(device, session));
            for (const warning of warnings) Ui.warn(`${device.name}: ${warning}`);
        } catch (error) {
            ProjectCommands.warnUnreadModules(device, error);
        }
    }

    private static warnUnreadModules(device: Device, error: unknown): void {
        Ui.warn(`${device.name}: can't tell if each port fits its module: ${(error as Error).message}`);
    }

    private async plan(device: Device, adapter: Platform): Promise<Plan> {
        const live = await Ui.step(`Reading ${device.name}'s running config`, () =>
            adapter.read(device, this.devices, this.optionsFor(device))
        );
        await this.checkCabling(device, adapter);

        return adapter.plan(adapter.render(device), live, this.options);
    }

    validate(): void {
        this.guard(this.devices);
        Ui.done(`${this.devices.length} device(s), no errors.`);
    }

    /** Exits 1 when something would change. */
    async diff(name: string | undefined): Promise<void> {
        const device = await ProjectCommands.fetched(await this.withSecrets(await this.pick(name)));
        this.guard([device]);

        const adapter = this.adapterOf(device);
        const changes = ProjectCommands.printPlan(device, await this.plan(device, adapter));

        await Remember.offer();
        process.exit(changes ? 1 : 0);
    }

    /** Sends the plan once the person says yes, or with `--confirm`. */
    async apply(name: string | undefined, confirmed: boolean, force: boolean): Promise<void> {
        const device = await ProjectCommands.fetched(await this.withSecrets(await this.pick(name)));
        this.guard([device]);
        const adapter = this.adapterOf(device);

        // A lossy path also cuts the read short, so the path is checked before the read.
        await this.checkPath(device, force);

        const plan = await this.plan(device, adapter);
        if (!ProjectCommands.printPlan(device, plan)) return;

        if (plan.problems.length) Ui.fail("\nNot sent. Fix the problems above first.");

        if (!confirmed) {
            if (!Ui.interactive) Ui.fail("\nNot sent. Without a terminal, add --confirm to send.");
            console.log();
            if (!(await Ui.confirm(`Send these changes to ${device.name}?`))) {
                console.log("Nothing sent.");
                return;
            }
        }

        // What the checks after the apply compare against, such as the BGP sessions up now, is read before anything is sent.
        const untested = !this.allows(adapter, "health");
        // Where the checks are untested, BGP is all they look at.
        if (adapter.health && untested && Object.keys(device.routing?.bgp?.neighbors ?? {}).length)
            console.log(
                `\nNot checking the BGP sessions after the change: on ${device.platform} the check is built from the vendor's documentation, not tested on a device yet. Add --experimental to check them.`
            );
        const health =
            adapter.health &&
            !untested &&
            (await Ui.step(`Reading ${device.name}'s state before the change`, () =>
                adapter.health!(device, plan, this.optionsFor(device))
            ));

        await Ui.step(`Sending the changes to ${device.name}`, () => adapter.apply(device, this.devices, plan, this.optionsFor(device)));

        if (!health) {
            Ui.done(`${device.name} applied.`);
            return;
        }

        const problems = await Ui.step(`Checking ${device.name} after the change`, () => health.run());
        if (problems.length) Ui.fail(`\nApplied, but the device is not healthy:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);

        Ui.done(`${device.name} applied. No problems found.`);
    }

    /** Runs read-only commands, each under a header with how long it took, in `context` when given. Every command, and the context, is checked before anything connects. */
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
                Ui.fail(`--vdom and --global are for a FortiGate with VDOMs; ${device.name} runs ${device.platform}. Leave them out.`);
            const problem = adapter.contextProblem(device, context);
            if (problem) Ui.fail(problem);
        }

        const fromFile = file ? readFileSync(resolve(process.cwd(), file), "utf8").split(/\r?\n/) : [];
        const listed = fromFile.map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
        const commands = [...given, ...listed];
        if (!commands.length && Ui.interactive)
            commands.push(await Ui.text("Command to run", { check: (value) => (value.trim() ? undefined : "Type a command.") }));
        if (!commands.length) Ui.fail("Give a command to run, or --file.");

        // A shell runs each line as a command of its own, so a second line would pass the read-only check unseen. A control character edits the line in the shell: Ctrl-U removes what was checked.
        const multiLine = commands.filter((command) => /\p{Cc}/u.test(command));
        if (multiLine.length)
            Ui.fail(
                `Nothing sent: a command is one line, without a Tab or another control character. Give each line as a command of its own, or list them in --file.\n${multiLine.map((command) => `  ${JSON.stringify(command)}`).join("\n")}`
            );

        const refused = commands.filter((command) => !adapter.readOnly(command));
        if (refused.length) {
            Ui.fail(
                `Nothing sent: Circuit can't tell that these commands only read on ${device.platform}. Make changes with circuit apply.\n${refused.map((command) => `  ${command}`).join("\n")}`
            );
        }

        const session = await Ui.step(`Connecting to ${device.name}`, () =>
            adapter.session(device, { ...this.optionsFor(device), context })
        );
        const timeout = timeoutSeconds * ProjectCommands.SECOND_MS;
        let failed = false;

        try {
            for (const command of commands) {
                const started = Date.now();
                let output: string;

                try {
                    const answer = await Ui.step(command, () => session.run(command, timeout));
                    output = adapter.scrubOutput?.(answer, command) ?? answer;
                } catch (error) {
                    output = `stopped: ${(error as Error).message}`;
                    failed = true;
                }

                const took = Date.now() - started;
                const stoppedAtLimit = !failed && took >= timeout ? `\n(stopped at the ${timeoutSeconds} second limit)` : "";
                const block = `${Ui.bold(`>>> ${command}`)}  ${Ui.dim(`(${(took / ProjectCommands.SECOND_MS).toFixed(1)}s)`)}\n${output.replace(/\r/g, "").trimEnd()}${stoppedAtLimit}\n\n`;
                process.stdout.write(block);

                // A shell or a console still runs a command that did not finish, so nothing more can be sent.
                if (failed) break;
            }
        } finally {
            session.close();
        }

        if (failed) process.exitCode = 1;
    }

    /** Shows every change, and writes once the person says yes, or with `--confirm`. */
    async rename(from: string | undefined, to: string | undefined, file: boolean | undefined, confirmed: boolean): Promise<void> {
        const device = await this.pick(from);
        const network = this.project.networks.find((candidate) => device.name in candidate.devices)!;
        const declaring = network.files[device.name] ?? Ui.fail(`Circuit can't find the file of ${device.name}, so rename it by hand.`);

        const check = (name: string) => {
            if (!Rename.HOSTNAME.test(name)) return `${name} is not a hostname. Use letters, digits, dots, dashes, and underscores.`;
            if (this.devices.some((candidate) => candidate.name === name)) return `There is already a device ${name}.`;
            return;
        };
        const name = to ?? (Ui.interactive ? await Ui.text(`New name for ${device.name}`, { check }) : Ui.fail("Give the new name."));
        const wrong = check(name);
        if (wrong) Ui.fail(wrong);

        // A file named after the device follows it, unless the person says otherwise.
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
            console.log(`\nThese lines mention ${device.name} inside other text. Change them by hand if they mean the device:`);
            for (const mention of plan.mentions)
                console.log(`  ${mention.file}:${mention.line}  ${mention.text.slice(0, ProjectCommands.MENTION_CHARS)}`);
        }

        if (!confirmed) {
            if (!Ui.interactive) Ui.fail("\nNothing written. Without a terminal, add --confirm.");
            console.log();
            if (!(await Ui.confirm(`Rename ${device.name} to ${name}?`))) {
                console.log("Nothing written.");
                return;
            }
        }

        Rename.apply(this.root, plan);
        Ui.done(`Renamed. Run circuit validate, then circuit apply ${name}: the device keeps its old hostname until then.`);
    }

    /** Every secret the config names, as `secret("NAME")` writes it. */
    references(): string[] {
        return [...Secrets.referencesIn([this.devices, this.project.networks.map((network) => network.settings.integrations)])].sort();
    }

    /**
     * Each BGP neighbor in the config next to its live session, only those whose name matches `neighbors` when given. With `wait`, reads again until every neighbor shown, or that many, is up. With `clearLimit`, opens again the neighbors shown that closed on their prefix limit.
     */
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
        if (!adapter.bgpSessions) Ui.fail(`circuit bgp doesn't support ${device.platform} yet. It supports ${supported}.`);
        if (!this.allows(adapter, "bgp"))
            Ui.fail(
                `circuit bgp on ${device.platform} is built from the vendor's documentation, not tested on a device with BGP sessions yet. Add --experimental to run it, and compare what it shows with the device.`
            );
        if (flags.log && !adapter.bgpLog) Ui.fail(`circuit bgp --log doesn't support ${device.platform} yet.`);
        if (flags.clearLimit && !adapter.bgpClearLimit) Ui.fail(`circuit bgp --clear-limit doesn't support ${device.platform} yet.`);
        if (flags.clearLimit && flags.wait !== undefined) Ui.fail("Use --clear-limit and --wait in two runs: clear first, then wait.");

        let matcher: RegExp;
        try {
            matcher = new RegExp(pattern ?? ".");
        } catch (error) {
            Ui.fail(`${pattern} is not a regular expression: ${(error as Error).message}.`);
        }

        const names = Object.keys(device.routing?.bgp?.neighbors ?? {});
        if (!names.length) Ui.fail(`${device.name} has no BGP neighbors.`);

        const shown = names.filter((name) => matcher.test(name));
        if (!shown.length) Ui.fail(`No BGP neighbor of ${device.name} matches ${matcher}. Its neighbors: ${names.join(", ")}.`);

        const want = flags.wait === undefined ? 0 : flags.wait === true ? shown.length : flags.wait;
        const session = await Ui.step(`Connecting to ${device.name}`, () => adapter.session(device, this.optionsFor(device)));

        try {
            const read = () =>
                Ui.step(`Reading ${device.name}'s BGP sessions`, async () =>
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
                            `${new Date().toLocaleTimeString()}: ${BgpWait.upCount(sessions)}/${want} up, checking again in ${limits.every}s`
                        )
                );
            // While it waits, one spinner covers the whole wait, and each read inside it shows none of its own.
            const sessions = want ? await Ui.step(`Waiting for ${want} BGP session(s) of ${device.name} to come up`, until) : await until();

            ProjectCommands.printBgp(sessions);
            if (BgpWait.upCount(sessions) < want) process.exitCode = 1;

            if (flags.log)
                await ProjectCommands.printBgpLog(adapter, session, flags.log === true ? ProjectCommands.BGP_LOG_MINUTES : flags.log);
        } finally {
            session.close();
        }
    }

    /** Open again the sessions closed on their limit, say which others were left alone, and show them all after. */
    private static async clearLimits(adapter: Platform, session: ReadSession, read: () => Promise<BgpSession[]>): Promise<void> {
        const sessions = await read();
        const closed = sessions.filter((bgp) => bgp.limit);

        if (!closed.length) {
            ProjectCommands.printBgp(sessions);
            console.error("\nNo neighbor shown closed on its prefix limit, so nothing was cleared.");
            process.exitCode = 1;
            return;
        }

        for (const bgp of sessions) if (!bgp.limit) console.log(`${bgp.neighbor}: not closed on its limit, left alone`);
        await Ui.step(`Clearing ${closed.map((bgp) => bgp.neighbor).join(", ")}`, () => adapter.bgpClearLimit!(session, closed));
        console.log(
            `Cleared ${closed.map((bgp) => bgp.neighbor).join(", ")}. Each one closes again if it still sends too many prefixes.\n`
        );

        ProjectCommands.printBgp(await read());
    }

    /** The device `circuit bgp` reads: the one named, the only device with BGP neighbors, or one a person picks from those. */
    private async bgpDevice(name: string | undefined): Promise<Device> {
        if (name !== undefined) return this.pick(name);

        const withBgp = this.devices.filter((device) => Object.keys(device.routing?.bgp?.neighbors ?? {}).length);
        if (withBgp.length === 1) return withBgp[0]!;
        if (!withBgp.length) Ui.fail("No device has BGP neighbors.");
        if (Ui.interactive) return this.pick(undefined, withBgp);

        return Ui.fail(`Several devices have BGP neighbors. Give one: ${withBgp.map((device) => device.name).join(", ")}.`);
    }

    private static printBgp(sessions: readonly BgpSession[]): void {
        const why = sessions.some((session) => session.reason);
        const columns = [
            { title: "Neighbor" },
            { title: "State" },
            { title: "Prefixes", right: true },
            { title: "Uptime" },
            { title: "Remote" },
            ...(why ? [{ title: "Why" }] : []),
        ];
        const rows = sessions.map((session) => [
            session.neighbor,
            session.established ? Ui.green("up") : Ui.red("DOWN"),
            session.prefixes,
            session.uptime,
            session.remote,
            ...(why ? [ProjectCommands.downReason(session)] : []),
        ]);

        console.log(Ui.table(columns, rows));
        console.log(`${BgpWait.upCount(sessions)}/${sessions.length} up`);

        for (const burst of BgpWait.limitBursts(sessions)) {
            const names = burst.map((session) => session.neighbor);
            const listed = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
            const seconds = Math.round((burst.at(-1)!.limit!.stoppedAt! - burst[0]!.limit!.stoppedAt!) / ProjectCommands.SECOND_MS);

            console.log(
                `
${listed} closed on their prefix limit within ${seconds} s of each other, from ${burst[0]!.limit!.stopped}. Several limits hit at once usually means a leak upstream, not growth. Find the leak before you raise a limit, then clear them with --clear-limit.`
            );
        }
    }

    /** With the limit and when the session closed, when the limit is why. */
    private static downReason(session: BgpSession): string {
        const { limit } = session;
        if (!limit) return session.reason ?? "";

        const over = limit.max !== undefined ? `: over ${limit.max} prefixes` : "";
        const when = limit.stopped ? `, closed ${limit.stopped}` : "";
        return `${session.reason}${over}${when}`;
    }

    /** A message repeated is folded into one line. */
    private static async printBgpLog(adapter: Platform, session: ReadSession, minutes: number): Promise<void> {
        const lines = ProjectCommands.foldLog(
            await Ui.step(`Reading the BGP log of the last ${minutes} min`, () => adapter.bgpLog!(session, minutes))
        );
        const text = `\n--- BGP log, last ${minutes} min\n${lines.join("\n") || "(nothing)"}\n`;

        process.stdout.write(text);
    }

    /** A message repeated, such as one every 10 seconds, becomes one line with when it came first, when last, and how many times. */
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

    /**
     * Logs in with the platform's own login, then joins the console to this terminal, or sends each line. Logs out when done, and frees the port on Ctrl-C or when the terminal closes, so no other program finds it held.
     */
    async accessConsole(name: string | undefined, lines: string[], raw: boolean): Promise<void> {
        const device = await this.withSecrets(await this.pick(name));
        const dialect =
            Platforms.find(device.platform)?.console ?? Ui.fail(`Circuit can't reach ${device.platform} through a console yet.`);
        const serial = device.connection.console ?? Ui.fail(`${device.name} has no connection.console.`);
        const login = raw ? undefined : SerialConsole.of(device);

        let opened: ConsoleSession;
        try {
            opened = await Ui.step(`Opening ${device.name}'s console, ${serial.port}`, () => SerialConsole.open(serial, 1));
        } catch (error) {
            const message = (error as Error).message;
            if (message.startsWith("busy:")) {
                Ui.fail(`${device.name}: another program is using ${serial.port}. Close it, then try again.`);
            }
            Ui.fail(`${device.name}: ${message}`);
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
                await Ui.step(`Logging in to ${device.name}'s console as ${login.user}`, () =>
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

    /** Joins the console to this terminal until Ctrl-] or the end of input. Every other key, Ctrl-C too, goes to the device. */
    private static join(opened: ConsoleSession, device: Device, user: string | undefined, leave: (code: number) => Promise<void>): void {
        const stdin = process.stdin;
        const as = user ? `, logged in as ${user}` : "";
        console.error(`${device.name}'s console${as}. Ctrl-] leaves.`);

        opened.channel.on("data", (chunk: Buffer) => process.stdout.write(chunk));

        if (stdin.isTTY) stdin.setRawMode(true);

        stdin.on("data", (data: Buffer) => {
            const at = data.indexOf(ProjectCommands.LEAVE_KEY);
            const keys = at !== -1 ? data.subarray(0, at) : data;

            // A terminal sends a carriage return for Enter. Text piped in ends its lines with a line feed, which the console takes as Enter too.
            if (keys.length) opened.channel.write(stdin.isTTY ? keys : keys.toString("utf8"));
            if (at !== -1) void leave(0);
        });

        stdin.on("end", () => void leave(0));
        stdin.resume();
    }

    /** Ping the device and stop when the path loses too much or is too slow, unless `force`. A device reached through its console has no path to measure. */
    private async checkPath(device: Device, force: boolean): Promise<void> {
        const host = device.connection.host;
        if (!host || this.optionsFor(device).console) return;

        const measure = await Ui.step(`Measuring the path to ${host}`, () => PathCheck.measure(host));
        if (!measure) {
            console.log(`path: not measured, because ping is not installed`);
            return;
        }

        const { refuse, summary } = PathCheck.verdict(host, measure);
        console.log(`path: ${summary}`);
        if (!refuse) return;

        const limits = `at most ${PathCheck.MAX_LOSS_PERCENT}% lost and ${PathCheck.MAX_AVERAGE_MS} ms on average`;
        if (force) {
            console.log(`path: worse than ${limits}; sending anyway because of --force`);
            return;
        }

        Ui.fail(
            `\nNot sent: the path is worse than ${limits}. A change sent over a lossy path can stop halfway and cut the device off. Fix the path, or add --force to send anyway.`
        );
    }
}
