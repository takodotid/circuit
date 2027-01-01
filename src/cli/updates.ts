import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Installation } from "../core/installation";
import { Releases } from "./releases";
import type { UpdateRequest } from "./releases";
import { Ui } from "./ui";
import { VERSION } from "./version";
import { Versions } from "./versions";

type Reminder = { until?: number; never?: true };

type Answer = "update" | "tomorrow" | "week" | "never";

/** Updates of the installed app, which changes only after an answer of the user. */
export class Updates {
    private static readonly DAY_MS = 86_400_000;
    private static readonly WEEK_DAYS = 7;

    /** An app before this version updates automatically, thus it does not stay on its version. */
    private static readonly FIRST_TO_ASK = "1.10.0-rc.0";

    private static reminderPath(): string {
        return join(Installation.home(), "reminder.json");
    }

    private static reminder(): Reminder {
        try {
            return JSON.parse(readFileSync(Updates.reminderPath(), "utf8")) as Reminder;
        } catch {
            return {};
        }
    }

    private static remind(reminder: Reminder): void {
        try {
            mkdirSync(Installation.home(), { recursive: true });
            writeFileSync(Updates.reminderPath(), JSON.stringify(reminder));
        } catch {}
    }

    private static asks(now = Date.now()): boolean {
        const { until = 0, never } = Updates.reminder();
        return Ui.interactive && !never && now >= until;
    }

    static async guard(argv: readonly string[]): Promise<void> {
        const { advisories } = await Releases.advisories();
        const affected = Releases.affecting(advisories, VERSION);
        if (!affected.length) return;

        const problem = `Circuit ${VERSION} has a security problem: ${Releases.summary(affected)}.`;
        const packaged = Installation.packaged();
        const { registry, offline } = await Releases.registry(true);
        const fix =
            registry &&
            !offline &&
            Releases.fixes(registry, VERSION, advisories).find(
                (release) => Releases.compare(release.version, Updates.FIRST_TO_ASK) >= 0 && (!packaged || Releases.waited(release))
            );
        const binary = Installation.binary();
        if (!fix || !binary) {
            Ui.warn(
                `${problem} ${fix ? `The problem is not in ${fix.version}.` : "Circuit found no version to install without this problem."}`
            );
            return;
        }
        if (packaged) Ui.fail(`${problem} The command did not run. To update Circuit, run: ${packaged.update}`);
        if (!Ui.interactive) Ui.fail(`${problem} The command did not run. Run \`circuit update --app\` in a terminal.`);

        Ui.warn(problem);
        if (!(await Ui.confirm(`Change the app to ${fix.version}, which does not have this problem?`, true)))
            Ui.fail("The command did not run, because the app has a security problem. To update the app, run `circuit update --app`.");

        await Updates.install(binary, fix.version);
        process.exit(Versions.start(binary, argv));
    }

    static async check(): Promise<string | undefined> {
        const [{ registry, offline }, advisories] = await Ui.wait("Find a newer version of Circuit", () =>
            Promise.all([Releases.registry(), Releases.advisories()])
        );

        if (offline || advisories.offline)
            Ui.warn("Circuit cannot connect to the npm registry or to GitHub. Thus it did not check for updates or security advisories.");
        if (!registry) return undefined;

        const deprecated = registry.releases.find((release) => release.version === VERSION)?.deprecated;
        if (deprecated) Ui.warn(`Circuit ${VERSION} is deprecated: ${deprecated}`);

        const major = Releases.newerMajor(registry);
        if (major)
            Ui.warn(
                `Circuit ${major}, a new major version, is available. This Circuit stays on ${VERSION.split(".")[0]}.x. Before you update, read the changes at https://circuit.tako.id.`
            );

        return Ui.showsNotices() ? Releases.target(registry, VERSION, advisories.advisories) : undefined;
    }

    static async offer(target: string): Promise<void> {
        const binary = Installation.binary();
        const packaged = Installation.packaged();
        const message = `Circuit ${target} is available. The app is ${VERSION}.`;

        if (!binary || packaged || !Updates.asks()) {
            const command = packaged?.update ?? (binary ? "circuit update --app" : undefined);
            Ui.warn(command ? `${message} To update it, run: ${command}` : message);
            return;
        }

        const answer = await Ui.selectOrSkip<Answer>(message, [
            { value: "update", label: "Update", hint: "the version of each project does not change" },
            { value: "tomorrow", label: "Remind me tomorrow" },
            { value: "week", label: "Remind me in a week" },
            { value: "never", label: "Do not ask again", hint: "each command then shows one line about a newer version" },
        ]);
        if (answer === "tomorrow") Updates.remind({ until: Date.now() + Updates.DAY_MS });
        if (answer === "week") Updates.remind({ until: Date.now() + Updates.WEEK_DAYS * Updates.DAY_MS });
        if (answer === "never") Updates.remind({ never: true });
        if (answer !== "update") return;

        await Updates.install(binary, target).catch((error: unknown) =>
            Ui.warn(`Circuit cannot install ${target}: ${(error as Error).message}`)
        );
    }

    private static async install(binary: string, target: string): Promise<void> {
        const bytes = await Ui.step(`Download Circuit ${target}`, () => Releases.fetchBinary(target));
        Versions.keep(binary);
        Releases.replace(binary, bytes);
        Versions.prune(target);
        Ui.done(`The app is now Circuit ${target}. The version of each project does not change.`);
    }

    static async select(request: UpdateRequest): Promise<void> {
        const { version } = request;
        const binary =
            Installation.binary() ??
            Ui.fail("This Circuit runs from its source code. Update the source code, for example with `git pull`.");
        const packaged = Installation.packaged();
        if (packaged) Ui.fail(`A package manager installed this Circuit. To update it, run: ${packaged.update}`);
        if (version && Releases.compare(version, Updates.FIRST_TO_ASK) < 0)
            Ui.fail(
                `Circuit ${version} updates automatically, thus the app does not stay on that version. To use it in a project, run \`circuit update ${version}\` in the project.`
            );

        const target = await Releases.select(request, VERSION, "The app");
        if (target) await Updates.install(binary, target);
        else Versions.prune();
    }
}
