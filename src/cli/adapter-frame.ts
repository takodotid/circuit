import { DeviceOutput } from "../platforms/device-output";
import type { OutputRead } from "../platforms/device-output";

export type FrameFacts = { name: string; os: string; console: boolean; enable: boolean } & OutputRead;

export class AdapterFrame {
    private static readonly PROMPT = String.raw`/^[\w.@:~/-]+(\([\w./-]+\))?[>#$%] ?$/m`;
    private static readonly BRACKET_PROMPT = String.raw`/^[<[][\w.*~/-]+[>\]] ?$/m`;
    private static readonly VERSION = /^\s*(.*?\bv?\d+\.\d+)/i;
    private static readonly VERSION_LINE = /version|release|software/i;
    private static readonly OTHER_VERSION = /bios|boot|hardware|\brom/i;
    private static readonly CONSOLE = String.raw`{ login: /(?<!Last )(?:[Ll]ogin|[Uu]sername): ?$/, password: /[Pp]assword: ?$/, logout: "exit" }`;
    private static readonly SPECIAL = /[.*+?^${}()|[\]\\/]/g;

    /** The variable of an adapter: `nx-os` is `nxOs`. */
    static variable(name: string): string {
        return name.replace(/-+([a-z0-9])/g, (_, letter: string) => letter.toUpperCase()).replace(/-+$/, "");
    }

    static config(answers: ReadonlyMap<string, string>): string | undefined {
        return DeviceOutput.CONFIGS.find((command) => answers.has(command));
    }

    static text(facts: FrameFacts): string {
        const { name, os, prompt, start, answers } = facts;
        const version = DeviceOutput.VERSIONS.find((command) => answers.has(command)) ?? DeviceOutput.VERSIONS[0]!;
        const read = AdapterFrame.config(answers) ?? DeviceOutput.CONFIGS[0]!;
        const cli = [
            `prompt: ${/^[<[]/.test(prompt) ? AdapterFrame.BRACKET_PROMPT : AdapterFrame.PROMPT}`,
            ...(facts.console ? [`console: ${AdapterFrame.CONSOLE}`] : []),
            ...(facts.enable ? [`enable: { command: "${DeviceOutput.ENABLE}", password: /[Pp]assword: ?$/ }`] : []),
            ...(start.length ? [`start: ${JSON.stringify(start)}`] : []),
            `identify: { command: ${AdapterFrame.quoted(version)}, answer: ${AdapterFrame.answer(answers.get(version) ?? "")} }`,
            String.raw`refused: /^\s*(%|\^|[Ee]rror|[Ii]nvalid|[Uu]nknown)/m`,
            `read_only: ${AdapterFrame.readOnly(read)}`,
        ];

        return `export const ${AdapterFrame.variable(name)} = adapter({
    name: ${JSON.stringify(name)},
    os: ${JSON.stringify(os)},
    models: {},

    cli: {
${cli.map((line) => `        ${line},`).join("\n")}
    },
    read: ${AdapterFrame.quoted(read)},
    secrets: [],
    plan: { known: [] },

    render: () => "",
});
`;
    }

    private static quoted(command: string): string {
        return command.includes('"') ? `'${command}'` : JSON.stringify(command);
    }

    private static answer(output: string): string {
        const lines = output.split("\n").filter((line) => AdapterFrame.VERSION.test(line) && !AdapterFrame.OTHER_VERSION.test(line));
        const line = lines.find((each) => AdapterFrame.VERSION_LINE.test(each)) ?? lines[0];
        const found = line && AdapterFrame.VERSION.exec(line)?.[1];
        return found ? `/^\\s*${found.replace(AdapterFrame.SPECIAL, String.raw`\$&`)}/m` : "/version/i";
    }

    private static readOnly(read: string): string {
        if (read.startsWith("vtysh")) return String.raw`/^vtysh -c "show [\w .:/-]+"$/`;
        return String.raw`/^${read.split(" ")[0]!} [\w .:/-]+$/`;
    }
}
