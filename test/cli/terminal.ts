import { spyOn } from "bun:test";
import * as prompts from "@clack/prompts";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { Ui } from "../../src/cli/ui";
import { OnePassword } from "../../src/core/one-password";
import { Ssh } from "../../src/transport/ssh";

const REPO = join(import.meta.dir, "..", "..");
const ENTRY = join(REPO, "src", "cli", "index.ts");

export const CTRL_C: typeof prompts.CANCEL_SYMBOL = prompts.CANCEL_SYMBOL;

/** For a list, the text is the start of a label. */
export type Answer = string | boolean | typeof CTRL_C;

export type Result = { output: string; exitCode: number };

type Environment = Record<string, string | undefined>;

class Stopped extends Error {}

const folders: string[] = [];

export function removeFolders(): void {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}

export function newFolder(files: Readonly<Record<string, string>> = {}): string {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-cli-")));
    folders.push(folder);
    addFiles(folder, files);
    return folder;
}

export function addFiles(folder: string, files: Readonly<Record<string, string>>): void {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        writeFileSync(join(folder, path), text);
    }
}

export function copyOf(example: string, files: Readonly<Record<string, string>> = {}): string {
    const folder = newFolder();
    cpSync(join(REPO, "examples", example), folder, { recursive: true });
    addFiles(folder, files);
    return folder;
}

export function programs(scripts: Readonly<Record<string, string>>): string {
    const folder = newFolder();
    for (const [name, script] of Object.entries(scripts)) {
        writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
        chmodSync(join(folder, name), 0o755);
    }
    return [folder, "/usr/bin", "/bin"].join(delimiter);
}

function answerPrompts(answers: Answer[], show: (text: string) => void) {
    const next = (message: string): Answer => {
        show(`? ${message}\n`);
        const answer = answers.shift();
        if (answer === undefined) throw new Error(`the test has no answer for: ${message}`);
        return answer;
    };
    const typed = (message: string, validate: ((value: string) => unknown) | undefined): string | typeof CTRL_C => {
        for (;;) {
            const answer = next(message);
            if (typeof answer === "symbol") return answer;

            const problem = validate?.(String(answer));
            if (!problem) return String(answer);
            show(`${String(problem)}\n`);
        }
    };

    return [
        spyOn(prompts, "note").mockImplementation((message = "", title = "") => show(`${title}\n${message}\n`)),
        spyOn(prompts, "confirm").mockImplementation(async ({ message }) => {
            const answer = next(message);
            if (typeof answer === "string") throw new Error(`"${answer}" does not answer the question: ${message}`);
            return answer;
        }),
        spyOn(prompts, "text").mockImplementation(async ({ message, validate }) => typed(message, validate as never)),
        spyOn(prompts, "password").mockImplementation(async ({ message, validate }) => typed(message, validate as never)),
        spyOn(prompts, "select").mockImplementation(async ({ message, options }) => {
            const answer = next(message);
            if (typeof answer === "symbol") return answer;

            for (const { label, hint } of options) show(`  ${label}${hint ? ` (${hint})` : ""}\n`);
            const chosen = options.find((option) => !option.disabled && option.label?.startsWith(String(answer)));
            if (!chosen) throw new Error(`the list has no item "${String(answer)}": ${message}`);
            return chosen.value;
        }),
    ];
}

function useEnvironment(changes: Environment): () => void {
    const before: Environment = {};
    const apply = (values: Environment) => {
        for (const [name, value] of Object.entries(values)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    };

    for (const name of Object.keys(changes)) before[name] = process.env[name];
    apply(changes);
    return () => apply(before);
}

/** Gives the text that a user reads and the exit code. */
export async function screen(work: () => unknown, answers?: readonly Answer[], environment: Environment = {}): Promise<Result> {
    let output = "";
    let exitCode: number | undefined;
    const show = (text: string) => {
        if (exitCode === undefined) output += text;
    };
    const line = (...parts: unknown[]) => show(`${parts.join(" ")}\n`);

    const left = [...(answers ?? [])];
    const interactive = Ui.interactive;
    const restoreEnvironment = useEnvironment(environment);
    const spies = [
        ...(["log", "info", "warn", "error"] as const).map((name) => spyOn(console, name).mockImplementation(line)),
        ...[process.stdout, process.stderr].map((stream) =>
            spyOn(stream, "write").mockImplementation((text: string | Uint8Array) => {
                show(String(text));
                return true;
            })
        ),
        spyOn(process, "exit").mockImplementation((code) => {
            exitCode ??= Number(code ?? 0);
            throw new Stopped();
        }),
        ...(answers ? answerPrompts(left, show) : []),
    ];
    Object.assign(Ui, { interactive: answers !== undefined });

    try {
        await work();
    } catch (error) {
        if (exitCode === undefined) throw error;
    } finally {
        for (const spy of spies) spy.mockRestore();
        Object.assign(Ui, { interactive });
        restoreEnvironment();
    }

    if (left.length) throw new Error(`Circuit did not show a prompt for: ${left.map(String).join(", ")}. It showed:\n${output}`);
    exitCode ??= Number(process.exitCode ?? 0);
    process.exitCode = 0;
    return { output: output.replace(/\r[^\r\n]*\x1b\[K/g, ""), exitCode };
}

let runs = 0;

/** Bun runs a file again only from a new address, thus the entry file gets a new query. */
export async function circuit(
    folder: string,
    args: readonly string[],
    { answers, environment = {} }: { answers?: readonly Answer[]; environment?: Environment } = {}
): Promise<Result> {
    const { argv } = process;
    const before = process.cwd();
    const { waiting } = OnePassword;
    const ssh = { report: Ssh.report, waiting: Ssh.waiting };

    process.chdir(folder);
    process.argv = [process.execPath, ENTRY, ...args];
    try {
        return await screen(() => import(`${ENTRY}?run=${++runs}`), answers, {
            CIRCUIT_LOCAL: "1",
            CIRCUIT_HOME: join(folder, ".circuit", "cache", "home"),
            ...environment,
        });
    } finally {
        process.argv = argv;
        process.chdir(before);
        OnePassword.waiting = waiting;
        Object.assign(Ssh, ssh);
    }
}
