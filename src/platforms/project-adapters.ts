import type { Adapter } from "../config/adapter";
import { DEVICE, unknownKeyHelp, unknownKeys } from "../config/keys";
import type { Shape } from "../config/keys";
import { MODELS } from "../config/models";
import { ProjectModelList } from "../core/project-model-list";
import type { Device } from "../model";
import { AdapterKeys } from "./adapter-keys";
import type { KeyProblem } from "./adapter-keys";
import { ProjectPlatform } from "./project-platform";

type Json = any;

/** The adapters that `circuit()` adds to the platforms of Circuit. */
export class ProjectAdapters {
    private static readonly SHAPE = {
        name: 0,
        os: 0,
        models: 0,
        keys: 0,
        cli: {
            prompt: 0,
            console: { login: 0, password: 0, logout: 0 },
            enable: { command: 0, password: 0 },
            start: 0,
            identify: { command: 0, answer: 0 },
            refused: 0,
            read_only: 0,
        },
        read: 0,
        secrets: 0,
        plan: { ignore: 0, known: 0, replaces: 0, undo: 0 },
        apply: { enter: 0, leave: 0, save: 0, rollback: { arm: 0, disarm: 0 } },
        render: 0,
    } as const satisfies Shape;

    private static readonly NAME = /^[a-z][a-z0-9-]*$/;

    private static readonly PATTERN = "a pattern, such as /^% /m, without the flags g and y";
    private static readonly COMMANDS = "a list of commands";
    private static readonly PATTERNS = "a list of patterns without the flags g and y";

    private static readonly KINDS: Readonly<Record<string, (value: unknown) => boolean>> = {
        "a text": (value) => typeof value === "string" && value.trim() !== "",
        "a map": (value) => typeof value === "object" && value !== null && !Array.isArray(value),
        "a function": (value) => typeof value === "function",
        [ProjectAdapters.PATTERN]: (value) => ProjectAdapters.isPattern(value),
        [ProjectAdapters.PATTERNS]: (value) => Array.isArray(value) && value.every(ProjectAdapters.isPattern),
        [ProjectAdapters.COMMANDS]: (value) => Array.isArray(value) && value.every((each) => typeof each === "string"),
    };

    private static readonly FIELDS: Readonly<Record<string, string>> = {
        name: "a text",
        os: "a text",
        models: "a map",
        "cli.prompt": ProjectAdapters.PATTERN,
        "cli.console?": "a map",
        "cli.enable?": "a map",
        "cli.start?": ProjectAdapters.COMMANDS,
        "cli.identify.command": "a text",
        "cli.identify.answer": ProjectAdapters.PATTERN,
        "cli.refused": ProjectAdapters.PATTERN,
        "cli.read_only": ProjectAdapters.PATTERN,
        read: "a text",
        secrets: ProjectAdapters.PATTERNS,
        "plan.ignore?": ProjectAdapters.PATTERNS,
        "plan.known": ProjectAdapters.PATTERNS,
        "plan.replaces?": ProjectAdapters.PATTERNS,
        "plan.undo?": "a function",
        "apply?": "a map",
        render: "a function",
    };

    private static readonly CONSOLE_FIELDS: Readonly<Record<string, string>> = {
        "cli.console.login": ProjectAdapters.PATTERN,
        "cli.console.password": ProjectAdapters.PATTERN,
        "cli.console.logout": "a text",
    };

    private static readonly ENABLE_FIELDS: Readonly<Record<string, string>> = {
        "cli.enable.command": "a text",
        "cli.enable.password": ProjectAdapters.PATTERN,
    };

    private static readonly APPLY_FIELDS: Readonly<Record<string, string>> = {
        "apply.enter": ProjectAdapters.COMMANDS,
        "apply.leave": ProjectAdapters.COMMANDS,
        "apply.save": ProjectAdapters.COMMANDS,
        "apply.rollback?": "a map",
    };

    private static readonly ROLLBACK_FIELDS: Readonly<Record<string, string>> = {
        "apply.rollback.arm": "a function",
        "apply.rollback.disarm": ProjectAdapters.COMMANDS,
    };

    private static readonly added = new Map<string, { adapter: Adapter; platform: ProjectPlatform }>();

    private static isPattern(this: void, value: unknown): boolean {
        return value instanceof RegExp && !/[gy]/.test(value.flags);
    }

    static clear(): void {
        ProjectAdapters.added.clear();
    }

    static find(name: string): ProjectPlatform | undefined {
        return ProjectAdapters.added.get(name)?.platform;
    }

    static add(adapters: unknown): string[] {
        if (adapters === undefined) return [];
        if (!Array.isArray(adapters)) return ["adapters: Write a list, such as [nxos]."];

        return adapters.flatMap((adapter: Json, i) => {
            const problems = ProjectAdapters.problemsOf(adapter);
            const label = `adapters.${typeof adapter?.name === "string" ? adapter.name : i}`;
            if (problems.length) return problems.map(({ path, message }) => `${label}${path ? `.${path}` : ""}: ${message}`);
            if (ProjectAdapters.added.get(adapter.name)?.adapter === adapter) return [];

            ProjectAdapters.added.set(adapter.name, { adapter, platform: new ProjectPlatform(adapter) });
            return ProjectModelList.addOf(adapter.name, adapter.models, `${label}.models`);
        });
    }

    private static problemsOf(adapter: Json): KeyProblem[] {
        if (!adapter || typeof adapter !== "object" || Array.isArray(adapter))
            return [{ path: "", message: "Write the result of adapter(), such as nxos." }];

        const unknown = unknownKeys(adapter, ProjectAdapters.SHAPE).map((found) => ({
            path: found.path ? `${found.path}.${found.key}` : found.key,
            message: `An adapter has no field with this name. ${unknownKeyHelp(found)}`,
        }));
        const fields = {
            ...ProjectAdapters.FIELDS,
            ...(adapter.cli?.console === undefined ? {} : ProjectAdapters.CONSOLE_FIELDS),
            ...(adapter.cli?.enable === undefined ? {} : ProjectAdapters.ENABLE_FIELDS),
            ...(adapter.apply === undefined ? {} : ProjectAdapters.APPLY_FIELDS),
            ...(adapter.apply?.rollback === undefined ? {} : ProjectAdapters.ROLLBACK_FIELDS),
        };
        const wrong = Object.entries(fields).flatMap(([field, kind]) => {
            const path = field.replace(/\?$/, "");
            const value = path.split(".").reduce<Json>((inner, key) => inner?.[key], adapter);
            if (value === undefined && path !== field) return [];
            return ProjectAdapters.KINDS[kind]!(value) ? [] : [{ path, message: `Write ${kind}.` }];
        });
        if (unknown.length || wrong.length) return [...unknown, ...wrong];

        return [
            ...ProjectAdapters.nameProblems(adapter),
            ...(adapter.keys === undefined ? [] : ProjectAdapters.keyProblems(adapter.keys)),
            ...ProjectAdapters.patternProblems(adapter),
        ];
    }

    private static nameProblems(adapter: Adapter): KeyProblem[] {
        const problem = (message: string) => [{ path: "name", message }];
        const { name } = adapter;

        if (!ProjectAdapters.NAME.test(name)) return problem("Use lowercase letters, numbers, and -, such as nxos.");
        if (Object.hasOwn(MODELS, name)) return problem("Circuit has this platform. Write a different name.");
        if (Object.hasOwn(DEVICE, name)) return problem("A device has a field with this name. Write a different name.");

        const added = ProjectAdapters.added.get(name);
        return added && added.adapter !== adapter
            ? problem("A different adapter of this project has this name. Write a different name.")
            : [];
    }

    private static keyProblems(keys: unknown): KeyProblem[] {
        if (!keys || typeof keys !== "object" || Array.isArray(keys) || AdapterKeys.ANY in keys)
            return [{ path: "keys", message: 'Write a map of keys with their types, such as { "vpc?": { domain: "number" } }.' }];
        return AdapterKeys.typeProblems(keys, "keys");
    }

    private static patternProblems({ cli }: Adapter): KeyProblem[] {
        const questions: [path: string, pattern: RegExp | undefined, sample: string][] = [
            ["cli.prompt", cli.prompt, "/# $/"],
            ["cli.console.login", cli.console?.login, "/login: $/"],
            ["cli.console.password", cli.console?.password, "/Password: $/"],
            ["cli.enable.password", cli.enable?.password, "/Password: $/"],
        ];

        return [
            ...questions
                .filter(([, pattern]) => pattern && !pattern.source.endsWith("$"))
                .map(([path, , sample]) => ({ path, message: `Write $ at the end of the pattern, such as ${sample}.` })),
            ...(/^\^.*\$$/.test(cli.read_only.source) && !cli.read_only.source.includes("|^") && !cli.read_only.flags.includes("m")
                ? []
                : [
                      {
                          path: "cli.read_only",
                          message:
                              "Write ^ at the start of the pattern and $ at its end, and do not use the flag m. Then it agrees with the full command.",
                      },
                  ]),
        ];
    }

    static shapeOf(platform: string): Shape {
        const keys = ProjectAdapters.added.get(platform)?.adapter.keys;
        return keys === undefined ? DEVICE : { ...DEVICE, [platform]: AdapterKeys.shapeOf(keys) };
    }

    static valueProblems(device: Pick<Device, "platform">): KeyProblem[] {
        const keys = ProjectAdapters.added.get(device.platform)?.adapter.keys;
        if (keys === undefined) return [];

        const value = (device as Readonly<Record<string, unknown>>)[device.platform] ?? {};
        return AdapterKeys.valueProblems(value, keys, device.platform);
    }
}
