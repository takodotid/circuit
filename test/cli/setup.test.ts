import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHooks } from "../../src/cli/git-hooks";
import { Setup } from "../../src/cli/setup";
import { EditorTypes } from "../../src/cli/editor-types";
import { VERSION } from "../../src/cli/version";
import { Versions } from "../../src/cli/versions";
import { SecretsFile } from "../../src/core/secrets-file";
import { Project } from "../../src/project";
import { removeGitVariables } from "./git-variables";
import type { Answer } from "./terminal";
import { circuit, newFolder, programs, removeFolders, screen } from "./terminal";

removeGitVariables();

const parent = mkdtempSync(join(tmpdir(), "circuit-setup-"));
let root: string;

beforeAll(async () => {
    const cwd = process.cwd();
    process.chdir(parent);
    try {
        root = await Setup.create({
            folder: "network",
            kind: "simple",
            asn: 64500,
            git: true,
            openInEditor: false,
        });
    } finally {
        process.chdir(cwd);
    }
});

afterEach(() => mock.restore());
afterAll(() => rmSync(parent, { recursive: true, force: true }));
afterAll(removeFolders);

test("a new project has all its files", () => {
    for (const file of [
        "circuit.ts",
        "tsconfig.json",
        ".gitignore",
        "tenants/README.md",
        ".circuit/hooks/pre-commit",
        ".circuit/version",
        ".circuit/DO_NOT_EDIT.md",
        ".editorconfig",
        ".vscode/settings.json",
        ".vscode/extensions.json",
    ]) {
        expect(existsSync(join(root, file))).toBe(true);
    }

    expect(readFileSync(join(root, "circuit.ts"), "utf8")).toContain("export const as64500 = circuit({");
    expect(EditorTypes.current(root)).toBe(true);
    expect(Versions.pinned(root)).toBe(VERSION);
});

test("git does not ignore the secrets file", () => {
    const ignored = (file: string) => spawnSync("git", ["-C", root, "check-ignore", "-q", file], { env: process.env }).status === 0;
    expect(ignored(SecretsFile.DEFAULT)).toBe(false);
    expect(ignored(".circuit/cache/x")).toBe(true);
});

test("git uses the hook of the project", () => {
    const hooks = spawnSync("git", ["-C", root, "config", "--get", "core.hooksPath"], { encoding: "utf8", env: process.env });
    expect(hooks.stdout.trim()).toBe(".circuit/hooks");
});

test("Circuit reads the new project", async () => {
    const read = await Project.read(root);
    expect(read.networks.map((network) => network.name)).toEqual(["as64500"]);
});

test("in a full install, `bun circuit` runs the script, and does not run `circuit.ts`", () => {
    const folder = join(parent, "full");
    mkdirSync(folder);
    writeFileSync(join(folder, "package.json"), Setup.packageJson("full"));
    writeFileSync(join(folder, "circuit.ts"), 'console.log("the circuit.ts ran");\n');

    const env = { ...process.env, CIRCUIT_HOME: join(parent, "home"), CIRCUIT_UPDATED: "1" };
    const run = spawnSync("bun", ["circuit", "--version"], { cwd: folder, encoding: "utf8", env });
    expect(run.stderr).toContain("$ circuit --version");
    expect(run.stdout + run.stderr).not.toContain("circuit.ts ran");
});

test("Circuit does not change the editor settings of a project, and removes the previous `README.md`", () => {
    const folder = join(parent, "editor");
    mkdirSync(join(folder, ".circuit"), { recursive: true });
    writeFileSync(join(folder, ".editorconfig"), "[*]\nindent_size = 2\n");
    writeFileSync(join(folder, ".circuit", "README.md"), "previous");

    Setup.writeEditor(folder);
    Setup.writeNotice(folder);
    expect(readFileSync(join(folder, ".editorconfig"), "utf8")).toBe("[*]\nindent_size = 2\n");
    expect(existsSync(join(folder, ".vscode", "settings.json"))).toBe(true);
    expect(existsSync(join(folder, ".circuit", "README.md"))).toBe(false);
});

test.skipIf(process.platform === "win32")("Circuit restores the file permissions of the hook", () => {
    const hook = join(root, GitHooks.FOLDER, "pre-commit");
    chmodSync(hook, 0o644);

    GitHooks.install(root);
    expect(statSync(hook).mode & 0o777).toBe(0o755);
});

describe.skipIf(process.platform === "win32")("`circuit new`", () => {
    const NEXT = "Next\ncd network\nAdd a site in `circuit.ts`.";

    const start = (scripts: Record<string, string>, args: string[], answers?: Answer[]) => {
        const folder = newFolder({ "notes.txt": "" });
        return circuit(folder, args, { ...(answers ? { answers } : {}), environment: { PATH: programs(scripts) } }).then((result) => ({
            ...result,
            folder,
            root: join(folder, "network"),
        }));
    };

    test("asks for the name, the type of install, the AS number, and git, and then shows the next steps", async () => {
        const { output, exitCode, root: made } = await start({}, ["new"], ["", "network", "Simple", "AS64500", "64500", true]);
        expect(output).toContain("? Type the name of the project folder.\nType a folder name.\n");
        expect(output).toContain("? Type the AS number of your network.\nType a number, such as 64500.\n");
        expect(output).toContain(NEXT);
        expect(output).toContain(`The project is in ${made}.`);
        expect(exitCode).toBe(0);
        expect(existsSync(join(made, ".circuit", "hooks", "pre-commit"))).toBe(true);
        expect(existsSync(join(made, "package.json"))).toBe(false);
    });

    test("does not accept a folder with files", async () => {
        const folder = newFolder({ "taken/notes.txt": "" });
        const { output } = await circuit(folder, ["new"], {
            answers: ["taken", "network", "Simple", "64500", false],
            environment: { PATH: programs({}) },
        });
        expect(output).toContain("This folder is not empty. Type a different name.");
        expect(existsSync(join(folder, "network", ".git"))).toBe(false);
    });

    test("for a full install, adds Circuit to `package.json` with Bun, and opens VS Code", async () => {
        const calls = join(newFolder(), "calls.txt");
        const write = (name: string) => `echo "${name} $*" >> "${calls}"`;
        const answers = ["Full", "Bun", "64500", false, true];
        const { output, root: made } = await start({ bun: write("bun"), code: write("code") }, ["new", "network"], answers);

        expect(output).toContain("bun circuit validate         check the project");
        expect(JSON.parse(readFileSync(join(made, "package.json"), "utf8")).name).toBe("network");
        expect(existsSync(join(made, ".circuit", "version"))).toBe(false);

        const read = () => readFileSync(calls, "utf8");
        while (!read().includes(`code ${made}`)) await Bun.sleep(1);
        expect(read()).toContain(`bun add --dev --exact ${Setup.PACKAGE}@${VERSION}\n`);
    });

    test("stops with the error of Bun if Bun cannot add Circuit", async () => {
        const bun = '[ "$1" = "--version" ] || { echo "error: no version" >&2; exit 1; }';
        const { output, exitCode } = await start({ bun }, ["new", "network"], ["Full", "Bun", "64500", false]);
        expect(output).toContain("`bun add` stopped with an error: error: no version");
        expect(exitCode).toBe(1);
    });

    test("offers to install Bun, and stops if you do not agree or if the installer fails", async () => {
        const declined = await start({}, ["new", "network"], ["Full", "Bun", false]);
        expect(declined.output).toContain("? Bun is not installed. Install it from bun.sh?");
        expect(declined.output).toContain("Bun is necessary for a full install.");
        expect(declined.exitCode).toBe(1);

        const failed = await start({ bash: "exit 1", curl: "exit 1" }, ["new", "network"], ["Full", "Bun", true]);
        expect(failed.output).toContain("The installer of Bun stopped with an error.");
        expect(failed.exitCode).toBe(1);
    });

    test("continues without git, and tells you how to add it", async () => {
        spyOn(GitHooks, "gitInstalled").mockReturnValue(false);
        const { output, exitCode } = await start({}, ["new", "network"], ["Simple", "64500"]);
        expect(output).toContain("The project is not a git repository, because git is not installed.");
        expect(exitCode).toBe(0);
    });

    test("stops in a folder with a project, and without a terminal", async () => {
        const project = newFolder({ "circuit.ts": "" });
        const existing = await circuit(project, ["new", "."], { answers: [] });
        expect(existing.output).toContain(`${project} has a Circuit project. Give a different folder.`);
        expect(existing.exitCode).toBe(1);

        const script = await start({}, ["new", "network"]);
        expect(script.output).toContain("A terminal is necessary to start a project, because Circuit shows prompts.");
        expect(script.exitCode).toBe(1);
    });
});

describe("`circuit setup`", () => {
    test("prepares the project after `git clone`, and warns about a secret that is not encrypted", async () => {
        const project = newFolder({ "circuit.ts": "", ".circuit/secrets": 'TOKEN="in plain text"\n' });
        const { output, exitCode } = await circuit(project, ["setup"]);
        expect(output).toContain(
            "These secrets in .circuit/secrets are not encrypted: TOKEN. Before you commit, run `circuit secrets encrypt`."
        );
        expect(output).toEndWith(`✔ The project in ${project} is prepared. Run \`circuit\` in that folder.\n`);
        expect(exitCode).toBe(0);
        expect(EditorTypes.current(project)).toBe(true);
    });

    test.skipIf(process.platform === "win32")("installs the packages of a full install", async () => {
        const manifest = JSON.stringify({ devDependencies: { [Setup.PACKAGE]: VERSION } });
        const project = () => newFolder({ "circuit.ts": "", "package.json": manifest });
        const setup = (folder: string, bun: string) => screen(() => Setup.ready(folder), undefined, { PATH: programs({ bun }) });

        const folder = project();
        expect((await setup(folder, 'echo "$*" > ran.txt')).exitCode).toBe(0);
        expect(readFileSync(join(folder, "ran.txt"), "utf8")).toBe("install\n");
        expect(existsSync(join(folder, ".circuit", "version"))).toBe(false);

        await expect(setup(project(), "echo no network; exit 1")).rejects.toThrow("`bun install` stopped with an error: no network");
    });
});
