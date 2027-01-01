import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEVICE } from "../config/keys";
import { MODELS } from "../config/models";
import { Redaction } from "../core/redaction";
import { DeviceOutput } from "../platforms/device-output";
import type { OutputRead } from "../platforms/device-output";
import type { LearnLogin } from "../platforms/platform";
import { AdapterFrame } from "./adapter-frame";
import { Agents } from "./agents";
import { Format } from "./format";
import { NetworkFile } from "./network-file";
import SKILL from "./adapter-skill.md" with { type: "text" };
import { Ui } from "./ui";

type Unsupported = { problem: string; os?: string | undefined; prompt?: string | undefined };

/** Makes an adapter in the project for a device with an OS that Circuit does not have. */
export class LearnAdapter {
    private static readonly NAME = /^[a-z][a-z0-9-]*$/;
    private static readonly GUIDE = "https://circuit.tako.id/guide/agents";
    private static readonly SHOW_PROMPT = "prompt";

    static folder(name: string): string {
        return `.circuit/cache/learn/${name}`;
    }

    static async run(root: string, device: string, login: LearnLogin, { problem, os, prompt }: Unsupported): Promise<void> {
        Ui.warn(`${device}: ${problem}`);
        if (!(await Ui.confirm("Make an adapter for this OS in your project? Circuit then reads the config of the device.", true)))
            return Ui.outro("Circuit made no files.");

        const name = await Ui.text("Type the name of the adapter, such as nxos.", {
            check: (value) => LearnAdapter.nameProblem(root, value),
        });
        const title = await Ui.text("Type the name of the OS and its version, such as Cisco NX-OS 9.3.", {
            ...(os ? { initial: os } : {}),
            check: (value) => (value.trim() ? undefined : "Type the name of the OS."),
        });
        const enable = prompt?.trimEnd().endsWith(">")
            ? await Ui.secret("Type the password for the command `enable`. If the device does not use it, press Enter.", { empty: true })
            : "";

        const output = await Ui.step(`Read the output of ${device}`, () => DeviceOutput.read(login, enable));
        const answers = new Map([...output.answers].map(([command, text]) => [command, Redaction.of(text, [login.password, enable])]));
        const files = LearnAdapter.write(root, name, answers);

        const facts = { ...output, answers, name, os: title.trim(), console: "console" in login, enable: enable !== "" };
        await LearnAdapter.add(root, name, AdapterFrame.text(facts));
        await LearnAdapter.next(root, name, title.trim(), files, output);
    }

    private static nameProblem(root: string, name: string): string | undefined {
        if (!LearnAdapter.NAME.test(name)) return "Use lowercase letters, numbers, and -, such as nxos.";
        if (Object.hasOwn(MODELS, name)) return "Circuit has this platform. Type a different name, such as junos-23.";
        if (Object.hasOwn(DEVICE, name)) return "A device has a field with this name. Type a different name.";
        return existsSync(join(root, "adapters", name)) ? `The folder adapters/${name} is there. Type a different name.` : undefined;
    }

    private static fileOf(command: string): string {
        return `${command
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")}.txt`;
    }

    private static write(root: string, name: string, answers: ReadonlyMap<string, string>): string[] {
        const folder = LearnAdapter.folder(name);
        mkdirSync(join(root, folder), { recursive: true });
        writeFileSync(join(root, folder, "SKILL.md"), SKILL);
        return [...answers].map(([command, text]) => {
            const file = `${folder}/${LearnAdapter.fileOf(command)}`;
            writeFileSync(join(root, file), `${text}\n`);
            return file;
        });
    }

    private static async add(root: string, name: string, text: string): Promise<void> {
        const style = Format.style(root);
        const path = `adapters/${name}/index.ts`;
        mkdirSync(join(root, "adapters", name), { recursive: true });
        writeFileSync(join(root, path), await Format.text(text, path, style));

        const variable = AdapterFrame.variable(name);
        const before = readFileSync(join(root, NetworkFile.NAME), "utf8");
        const file = NetworkFile.read(before);
        const network = await file.select();
        const changed = network === undefined ? undefined : file.withAdapter(network, variable, `./adapters/${name}`);
        if (changed === undefined) {
            Ui.note(
                `import { ${variable} } from "./adapters/${name}";\n\nadapters: [${variable}],`,
                `Circuit cannot change adapters in ${NetworkFile.NAME}. Add this text:`
            );
            return;
        }
        writeFileSync(join(root, NetworkFile.NAME), await Format.changed(root, NetworkFile.NAME, before, changed));
    }

    private static async next(root: string, name: string, os: string, files: readonly string[], output: OutputRead): Promise<void> {
        const config = AdapterFrame.config(output.answers);
        Ui.done(`Circuit made adapters/${name}/index.ts. The adapter is not complete.`);
        if (!config)
            Ui.warn("The device did not show its config. Find the command for it, and write the command in `read` of the adapter.");

        console.log(`The output of the device is in these files. Git ignores them:\n${files.map((file) => `  ${file}`).join("\n")}`);
        Ui.warn(
            "Read these files before you give them to an AI agent. Circuit removed the secrets that it found, but it does not know this OS."
        );

        const text = LearnAdapter.prompt(name, os, config);
        const choice = await Ui.select("Who completes the adapter?", [
            ...Agents.installed().map((agent) => ({ value: agent.command, label: agent.name, hint: "I read the files. Start the agent" })),
            { value: LearnAdapter.SHOW_PROMPT, label: "Show the prompt for a different agent" },
            { value: "", label: `I write it manually`, hint: "https://circuit.tako.id/guide/adapters" },
        ]);
        const agent = Agents.installed().find(({ command }) => command === choice);
        if (agent) return Agents.start(agent, text, root);
        if (choice === LearnAdapter.SHOW_PROMPT) Ui.note(text, "The prompt for the agent");
        Ui.outro(`The guide for agents is ${LearnAdapter.GUIDE}.`);
    }

    private static prompt(name: string, os: string, config: string | undefined): string {
        const folder = LearnAdapter.folder(name);
        const saved = config ? ` The saved config is ${folder}/${LearnAdapter.fileOf(config)}.` : "";
        return `Read ${folder}/SKILL.md and follow it. Complete the Circuit adapter in adapters/${name}/index.ts for ${os}.${saved}`;
    }
}
