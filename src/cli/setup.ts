import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SecretsFile } from "../core/secrets-file";
import { EditorTypes } from "./editor-types";
import { GitHooks } from "./git-hooks";
import { Ui } from "./ui";
import { Format } from "./format";
import { VERSION } from "./version";
import { PortNumbering } from "./port-numbering";
import { Versions } from "./versions";

export type ProjectSetup = {
    folder: string;
    kind: "simple" | "full";
    asn: number;
    git: boolean;
    openInEditor: boolean;
};

export class Setup {
    static readonly PACKAGE = "@takodotid/circuit";

    static readonly GITIGNORE = `node_modules/
.circuit/cache/
`;

    private static readonly NOTICE = "DO_NOT_EDIT.md";

    private static readonly NOTICE_TEXT = `# Do not edit

Circuit writes all files in this folder. Do not change them manually. Change the other files of the project, or use the commands below.

- \`version\`: the version of Circuit that this project runs. To change it, use \`circuit update\`. A full install does not have this file, because \`package.json\` sets the version.
- \`port-numbers\`: the record that the port names have the numbers of the real devices. Commit this file.
- \`secrets\`: the encrypted secrets of the project. Commit this file. To change a secret, use \`circuit secrets\`.
- \`types/\`: the types that your editor reads. Each update of Circuit writes them again. A full install does not have this folder, because the package in \`node_modules\` has the types.
- \`hooks/\`: the git hook that checks each commit. The hook stops a commit if a secret is not encrypted, or if \`circuit validate\` finds an error.
- \`cache/\`: temporary files. Git ignores them.
`;

    static readonly SITES_README =
        "Each site has one folder, with its name from `circuit.ts`. Each device has one file in it: `sites/<site>/<device>.ts`.\n";
    static readonly TENANTS_README =
        "Each tenant has one file, with the config that it shares with your devices. The file `tenants/index.ts` merges them.\n";

    private static readonly JSON_INDENT = 4;

    private static installed(command: string): boolean {
        return !spawnSync(command, ["--version"], { encoding: "utf8", shell: process.platform === "win32" }).error;
    }

    static packageJson(folder: string): string {
        const name = folder.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
        return `${JSON.stringify({ name, private: true, scripts: { circuit: "circuit" }, devDependencies: {} }, null, Setup.JSON_INDENT)}\n`;
    }

    static localCircuit(root: string): string | undefined {
        const path = join(root, "node_modules", ...Setup.PACKAGE.split("/"), "src", "cli", "index.ts");
        return existsSync(path) ? path : undefined;
    }

    static prepare(root: string): void {
        const full = Boolean(Setup.pinned(root));

        if (!full && !EditorTypes.current(root)) {
            EditorTypes.write(root);
            Ui.done(`Circuit wrote the editor types of version ${VERSION}.`);
        }
        Setup.writeNotice(root);

        const hookChanges = GitHooks.install(root);
        if (hookChanges) Ui.done(hookChanges);

        if (!full && !Versions.pinned(root)) {
            Versions.pin(root, VERSION);
            Ui.done(`This project uses Circuit ${VERSION}. Commit ${Versions.FILE}.`);
        }

        const plain = SecretsFile.at(root).plaintext();
        if (plain.length)
            Ui.warn(
                `These secrets in ${SecretsFile.DEFAULT} are not encrypted: ${plain.join(", ")}. Before you commit, run \`circuit secrets encrypt\`.`
            );
    }

    static async ask(folder?: string, chosen?: ProjectSetup["kind"]): Promise<ProjectSetup> {
        Ui.intro("New Circuit project");

        const name =
            folder ??
            (await Ui.text("Type the name of the project folder.", {
                initial: readdirSync(process.cwd()).length ? "network" : ".",
                check: (value) => {
                    if (!value.trim()) return "Type a folder name.";
                    const path = resolve(process.cwd(), value.trim());
                    return existsSync(path) && readdirSync(path).length ? "This folder is not empty. Type a different name." : undefined;
                },
            }));

        const kind =
            chosen ??
            (await Ui.select<ProjectSetup["kind"]>("Select the type of install.", [
                { value: "simple", label: "Simple (recommended)", hint: "use the circuit app, with its version in .circuit/version" },
                { value: "full", label: "Full", hint: "install Circuit as a package in the project, and run bun circuit" },
            ]));

        if (kind === "full") {
            await Ui.select("Select the runtime.", [
                { value: "bun", label: "Bun (recommended)" },
                { value: "node", label: "Node.js and npm", hint: "not available at this time", disabled: true },
                { value: "deno", label: "Deno", hint: "not available at this time", disabled: true },
            ]);
            if (!Setup.installed("bun")) await Setup.offerBun();
        }

        const asn = Number(
            await Ui.text("Type the AS number of your network.", {
                initial: "64500",
                check: (value) => (/^\d+$/.test(value.trim()) ? undefined : "Type a number, such as 64500."),
            })
        );

        let git = false;
        if (GitHooks.gitInstalled()) git = await Ui.confirm("Start a git repository for the project?", true);
        else
            Ui.warn(
                "The project is not a git repository, because git is not installed. Install git, and then run `git init` in the folder."
            );

        const openInEditor = Setup.installed("code") && (await Ui.confirm("Open the project in VS Code?", true));

        return { folder: name.trim(), kind, asn, git, openInEditor };
    }

    private static async offerBun(): Promise<void> {
        if (!(await Ui.confirm("Bun is not installed. Install it from bun.sh?", true))) {
            Ui.fail("Bun is necessary for a full install. Install Bun from https://bun.sh, or select `Simple`.");
        }

        const windows = process.platform === "win32";
        const result = windows
            ? spawnSync("powershell", ["-NoProfile", "-Command", "irm bun.sh/install.ps1 | iex"], { stdio: "inherit" })
            : spawnSync("sh", ["-c", "curl -fsSL https://bun.sh/install | bash"], { stdio: "inherit" });
        if (result.status !== 0)
            Ui.fail("The installer of Bun stopped with an error. Install Bun from https://bun.sh, and then run this command again.");
    }

    static async create(setup: ProjectSetup): Promise<string> {
        const root = resolve(process.cwd(), setup.folder);

        await Ui.step("Write the project", async () => {
            mkdirSync(join(root, "sites"), { recursive: true });
            mkdirSync(join(root, "tenants"), { recursive: true });

            writeFileSync(
                join(root, "circuit.ts"),
                `// The network: its AS number, its sites, and its checks. Put each device in a file in sites/<site>/.

export const as${setup.asn} = circuit({
    asn: ${setup.asn},
    // Write each site as "jakarta-1": { description: "Jakarta, rack 12" }, and put its devices in sites/jakarta-1/.
    sites: {},
    checks: {
        exports_end_in_reject: true,
        imports_end_in_accept_or_reject: true,
    },
});
`
            );
            writeFileSync(join(root, "sites", "README.md"), Setup.SITES_README);
            writeFileSync(join(root, "tenants", "README.md"), Setup.TENANTS_README);
            writeFileSync(join(root, ".gitignore"), Setup.GITIGNORE);
            writeFileSync(join(root, "tsconfig.json"), setup.kind === "full" ? EditorTypes.TSCONFIG_FULL : EditorTypes.TSCONFIG);
            Setup.writeEditor(root);
            PortNumbering.record(root);
            if (setup.kind === "simple") Versions.pin(root, VERSION);
            if (setup.kind === "simple") EditorTypes.write(root);
            Setup.writeNotice(root);

            if (setup.kind === "full") writeFileSync(join(root, "package.json"), Setup.packageJson(setup.folder));
        });

        if (setup.kind === "full") {
            await Ui.step(`Add Circuit ${VERSION} to the project with Bun`, async () => {
                const result = spawnSync("bun", ["add", "--dev", "--exact", `${Setup.PACKAGE}@${VERSION}`], {
                    cwd: root,
                    encoding: "utf8",
                    shell: process.platform === "win32",
                });
                if (result.status !== 0) throw new Error(`\`bun add\` stopped with an error: ${(result.stderr || result.stdout).trim()}`);
            });
        }

        if (setup.git) {
            await Ui.step("Start the git repository", async () => {
                GitHooks.init(root);
                GitHooks.install(root);
            });
        }

        if (setup.openInEditor) spawn("code", [root], { detached: true, stdio: "ignore", shell: process.platform === "win32" }).unref();

        return root;
    }

    static nextSteps(root: string, setup: ProjectSetup): string {
        const run = setup.kind === "full" ? "bun circuit" : "circuit";
        return [
            ...(setup.folder === "." ? [] : [`cd ${setup.folder}`]),
            "Add a site in `circuit.ts`. Then add a device in `sites/<site>/<device>.ts`. Your editor shows the available fields.",
            `${run} secrets          add secrets, such as a device password`,
            `${run} validate         check the project`,
            `${run} diff <device>    show the changes to the device`,
            `${run} apply <device>   send the changes to the device`,
            "",
            `The project is in ${root}. The documentation is at https://circuit.tako.id.`,
        ].join("\n");
    }

    static async run(folder: string | undefined, options: { existing: "ready" | "refuse"; kind?: ProjectSetup["kind"] }): Promise<void> {
        const here = resolve(process.cwd(), folder ?? ".");
        if (existsSync(join(here, "circuit.ts"))) {
            if (options.existing === "refuse") Ui.fail(`${here} has a Circuit project. Give a different folder.`);
            await Setup.ready(here);
            return;
        }

        if (!Ui.interactive) Ui.fail("A terminal is necessary to start a project, because Circuit shows prompts.");

        const setup = await Setup.ask(folder, options.kind);
        const root = await Setup.create(setup);

        Ui.note(Setup.nextSteps(root, setup), "Next");
        Ui.outro("The project is prepared.");
    }

    static async ready(root: string): Promise<void> {
        Setup.prepare(root);

        if (Setup.pinned(root)) {
            await Ui.step("Install the packages of the project with Bun", async () => {
                const result = spawnSync("bun", ["install"], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
                if (result.status !== 0)
                    throw new Error(`\`bun install\` stopped with an error: ${(result.stderr || result.stdout).trim()}`);
            });
        }
        await PortNumbering.ready(root, { incorrect: "accept" });

        Ui.done(`The project in ${root} is prepared. Run \`circuit\` in that folder.`);
    }

    static writeNotice(root: string): void {
        mkdirSync(join(root, ".circuit"), { recursive: true });
        const path = join(root, ".circuit", Setup.NOTICE);
        if (!existsSync(path) || readFileSync(path, "utf8") !== Setup.NOTICE_TEXT) writeFileSync(path, Setup.NOTICE_TEXT);
        const previousNotice = join(root, ".circuit", "README.md");
        rmSync(previousNotice, { force: true });
    }

    static writeEditor(root: string): void {
        const json = (value: unknown) => `${JSON.stringify(value, null, Setup.JSON_INDENT)}\n`;
        const files: Record<string, string> = {
            ".editorconfig": Format.EDITORCONFIG,
            ".vscode/settings.json": json({
                "editor.formatOnSave": true,
                "prettier.useEditorConfig": true,
                "[typescript]": { "editor.defaultFormatter": "esbenp.prettier-vscode" },
                "[json]": { "editor.defaultFormatter": "esbenp.prettier-vscode" },
                "files.eol": "\n",
            }),
            ".vscode/extensions.json": json({ recommendations: ["esbenp.prettier-vscode"] }),
        };

        for (const [file, text] of Object.entries(files)) {
            const path = join(root, file);
            if (existsSync(path)) continue;
            mkdirSync(join(path, ".."), { recursive: true });
            writeFileSync(path, text);
        }
    }

    static pinned(root: string): string | undefined {
        const path = join(root, "package.json");
        if (!existsSync(path)) return undefined;

        const manifest = JSON.parse(readFileSync(path, "utf8")) as {
            devDependencies?: Record<string, string>;
            dependencies?: Record<string, string>;
        };
        return manifest.devDependencies?.[Setup.PACKAGE] ?? manifest.dependencies?.[Setup.PACKAGE];
    }
}
