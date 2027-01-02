import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Installation } from "../core/installation";
import { PortNumbering } from "./port-numbering";
import { Releases } from "./releases";
import type { UpdateRequest } from "./releases";
import { Ui } from "./ui";
import { VERSION } from "./version";

export class Versions {
    static readonly FILE = ".circuit/version";

    static readonly RUNNING = "CIRCUIT_PINNED";

    private static readonly JSON_INDENT = 4;

    static pinned(root: string): string | undefined {
        const path = join(root, Versions.FILE);
        if (!existsSync(path)) return undefined;

        const version = readFileSync(path, "utf8").trim();
        return version || undefined;
    }

    static pin(root: string, version: string): void {
        mkdirSync(join(root, ".circuit"), { recursive: true });
        writeFileSync(join(root, Versions.FILE), `${version}\n`);
    }

    private static projectsFile(): string {
        return join(Installation.home(), "projects.json");
    }

    static known(): string[] {
        try {
            const read = JSON.parse(readFileSync(Versions.projectsFile(), "utf8")) as { projects?: unknown };
            return Array.isArray(read.projects) ? read.projects.filter((root): root is string => typeof root === "string") : [];
        } catch {
            return [];
        }
    }

    private static save(projects: readonly string[]): void {
        try {
            mkdirSync(Installation.home(), { recursive: true });
            writeFileSync(Versions.projectsFile(), `${JSON.stringify({ projects }, null, Versions.JSON_INDENT)}\n`);
        } catch {}
    }

    static remember(root: string): void {
        const path = resolve(root);
        const known = Versions.known();
        if (!known.includes(path)) Versions.save([...known, path]);
    }

    static prune(app: string = VERSION): string[] {
        const projects = Versions.known().filter((root) => existsSync(join(root, "circuit.ts")));
        Versions.save(projects);

        const folder = join(Installation.home(), "versions");
        if (!existsSync(folder)) return [];

        const used = new Set(projects.map((root) => Versions.pinned(root)));
        const removed: string[] = [];
        for (const version of readdirSync(folder)) {
            if (used.has(version) && version !== app) continue;
            try {
                rmSync(join(folder, version), { recursive: true, force: true });
                removed.push(version);
            } catch {}
        }
        return removed;
    }

    static path(version: string): string {
        return join(Installation.home(), "versions", version, process.platform === "win32" ? "circuit.exe" : "circuit");
    }

    /** A project that uses the version of the app does not download it again after an update of the app. */
    static keep(binary: string, version: string = VERSION): void {
        const path = Versions.path(version);
        if (existsSync(path) || !Versions.known().some((root) => Versions.pinned(root) === version)) return;

        mkdirSync(join(path, ".."), { recursive: true });
        copyFileSync(binary, `${path}.part`);
        if (process.platform !== "win32") chmodSync(`${path}.part`, Releases.EXECUTABLE_MODE);
        renameSync(`${path}.part`, path);
    }

    static async ensure(version: string): Promise<string> {
        const path = Versions.path(version);
        if (existsSync(path)) return path;

        const bytes = await Ui.step(`Download Circuit ${version}`, () => Releases.fetchBinary(version));
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(`${path}.part`, bytes);
        if (process.platform !== "win32") chmodSync(`${path}.part`, Releases.EXECUTABLE_MODE);
        renameSync(`${path}.part`, path);

        return path;
    }

    /** Ctrl-C stops the command, and Circuit then waits for the end of the command. */
    static start(binary: string, argv: readonly string[], environment: Record<string, string> = {}): number {
        const ignore = () => {};
        process.on("SIGINT", ignore);
        const result = spawnSync(binary, argv, { stdio: "inherit", env: { ...process.env, ...environment } });
        process.off("SIGINT", ignore);

        if (result.error) throw result.error;
        return result.status ?? (result.signal === "SIGINT" ? Ui.INTERRUPTED_EXIT_CODE : 1);
    }

    static async run(root: string, argv: string[], after?: () => Promise<void>): Promise<void> {
        const app = Installation.binary();
        if (process.env[Versions.RUNNING] || !app) return;

        const pinned = await Versions.withoutProblem(root, Versions.pinned(root) ?? VERSION);
        if (pinned === VERSION && !after) return;

        const binary = pinned === VERSION ? app : await Versions.ensure(pinned);
        let status = 1;
        try {
            status = Versions.start(binary, argv, { [Versions.RUNNING]: "1" });
        } catch (error) {
            Ui.fail(`Circuit ${pinned} did not start: ${(error as Error).message}`);
        }
        await Versions.notify(pinned);
        await after?.();
        process.exit(status);
    }

    private static async withoutProblem(root: string, pinned: string): Promise<string> {
        const { advisories } = await Ui.wait("Check the Circuit version of the project for security problems", () => Releases.advisories());
        const affected = Releases.affecting(advisories, pinned);
        if (!affected.length) return pinned;

        const problem = `This project uses Circuit ${pinned}, which has a security problem: ${Releases.summary(affected)}.`;
        const { registry, offline } = await Releases.registry(true);
        const fixes = registry ? Releases.fixes(registry, pinned, advisories) : [];
        if (registry && !offline && !fixes.length) {
            Ui.warn(`${problem} Circuit found no version to install without this problem.`);
            return pinned;
        }

        if (!Ui.interactive) {
            const patched = fixes[0]?.version ?? [...new Set(affected.flatMap((advisory) => advisory.patched))].join(" or ");
            Ui.fail(`${problem} The problem is not in ${patched}. Run \`circuit update\` in a terminal.`);
        }
        return (
            (await Versions.updateProject(root, { confirmed: false })) ??
            Ui.fail("The command did not run, because the project uses a version with a security problem.")
        );
    }

    /** The message comes after the output of the command, and it is not a question. */
    static async notify(current: string): Promise<void> {
        if (!Ui.showsNotices()) return;

        const [{ registry }, { advisories }] = await Promise.all([Releases.registry(), Releases.advisories()]);
        const target = registry && Releases.target(registry, current, advisories);
        if (!target) return;

        Ui.box([
            `An update is available for this project: ${Ui.dim(current)} → ${Ui.green(target)}`,
            `The changes are at ${Releases.NOTES}/v${target}`,
            `To update the project, run: ${Ui.bold("circuit update")}`,
        ]);
    }

    static started(): boolean {
        return Boolean(process.env[Versions.RUNNING]);
    }

    static async updateProject(root: string, request: UpdateRequest): Promise<string | undefined> {
        const current = Versions.pinned(root) ?? VERSION;
        const target = await Releases.select(request, current, "This project");
        if (!target) return undefined;

        await PortNumbering.allow(root, target, request.confirmed);

        const binary = target === VERSION ? (Installation.binary() ?? (await Versions.ensure(target))) : await Versions.ensure(target);
        Versions.pin(root, target);
        Versions.remember(root);

        const prepared = spawnSync(binary, ["setup", root], { stdio: "inherit", env: { ...process.env, [Versions.RUNNING]: "1" } });
        if (prepared.status !== 0) {
            Versions.pin(root, current);
            Ui.fail(`This project did not change to Circuit ${target}. It uses Circuit ${current}.`);
        }
        if (PortNumbering.isBefore(target)) PortNumbering.forget(root);
        Ui.done(`This project uses Circuit ${target}. Commit ${Versions.FILE}.`);

        Versions.prune();
        return target;
    }
}
