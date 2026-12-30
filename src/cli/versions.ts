import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Installation } from "../core/installation";
import { Releases } from "./releases";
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

    static async run(root: string, argv: string[]): Promise<void> {
        if (process.env[Versions.RUNNING] || !Installation.binary()) return;

        let pinned = Versions.pinned(root) ?? VERSION;
        const { advisories } = await Ui.wait("Check the Circuit version of the project for security problems", () => Releases.advisories());
        const affected = Releases.affecting(advisories, pinned);
        if (affected.length) {
            if (!Ui.interactive)
                Ui.fail(
                    `This project uses Circuit ${pinned}, which has a security problem: ${affected.map((advisory) => `${advisory.summary} (${advisory.url})`).join(", ")}. The problem is fixed in ${[...new Set(affected.flatMap((advisory) => advisory.patched))].join(" or ")}. Run \`circuit update\` in a terminal.`
                );
            pinned =
                (await Versions.updateProject(root, false)) ??
                Ui.fail("The command did not run, because the project uses a version with a security problem.");
        }
        if (pinned === VERSION) return;

        const binary = await Versions.ensure(pinned);
        const result = spawnSync(binary, argv, { stdio: "inherit", env: { ...process.env, [Versions.RUNNING]: "1" } });
        if (result.error) Ui.fail(`Circuit ${pinned} did not start: ${result.error.message}`);
        await Versions.notify(pinned);
        process.exit(result.status ?? 1);
    }

    /** The message comes after the output of the command, and it is not a question. */
    static async notify(current: string): Promise<void> {
        if (!process.stderr.isTTY || process.env.CI) return;

        const [{ latest }, { advisories }] = await Promise.all([Releases.latest(), Releases.advisories()]);
        const target = latest && Releases.target(latest, current);
        if (!target || Releases.compare(target, current) <= 0 || Releases.affecting(advisories, target).length) return;

        Ui.box([
            `An update is available for this project: ${Ui.dim(current)} → ${Ui.green(target)}`,
            `The changes are at ${Releases.NOTES}/v${target}`,
            `To update the project, run: ${Ui.bold("circuit update")}`,
        ]);
    }

    static started(): boolean {
        return Boolean(process.env[Versions.RUNNING]);
    }

    static async updateProject(root: string, confirmed: boolean): Promise<string | undefined> {
        const current = Versions.pinned(root) ?? VERSION;
        const target = await Releases.pick(current, confirmed, "This project");
        if (!target) return undefined;

        const binary = target === VERSION ? (Installation.binary() ?? (await Versions.ensure(target))) : await Versions.ensure(target);
        Versions.pin(root, target);
        Versions.remember(root);

        spawnSync(binary, ["setup", root], { stdio: "inherit", env: { ...process.env, [Versions.RUNNING]: "1" } });
        Ui.done(`This project uses Circuit ${target}. Commit ${Versions.FILE}.`);

        Versions.prune();
        return target;
    }
}
