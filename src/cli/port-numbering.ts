import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { MODELS, portNumbers, portsOf, rangeOf, specOf, spell } from "../config/models";
import type { Device } from "../model";
import { Project, ProjectError } from "../project";
import { Releases } from "./releases";
import { Rename } from "./rename";
import type { LineChange } from "./rename";
import { Ui } from "./ui";

type Hardware = Pick<Device, "name" | "platform" | "model">;
type Reading = { hardware: Hardware[]; files: Record<string, string>; described: Record<string, unknown>; affected: string[] };
type Result = Reading | { problems: string[] };

export type NumberingPlan =
    | { state: "same" }
    | { state: "incorrect"; problems: string[] }
    | { state: "converted" }
    | { state: "change"; models: string[]; changes: LineChange[]; different: string[] };

/** Changes the port names of a project from Circuit 1.13 or before to the numbers of the real devices. */
export class PortNumbering {
    static readonly FILE = ".circuit/port-numbers";
    static readonly SINCE = "1.14.0";
    static readonly LAST_BEFORE = "1.13.1";

    private static readonly RECORD = "device\n";
    private static readonly SOURCE = /\.(ts|mts|cts|js|mjs|cjs|json)$/;
    private static readonly FOLDERS_TO_SKIP = new Set(["node_modules", ".git", ".circuit", "dist"]);
    private static readonly LINK_OR_PORT = /\blink:\s*\{[^{}]*\}|(["'`])([A-Za-z0-9.]+-\d+)\1/g;
    private static readonly PORT = /(["'`])([A-Za-z0-9.]+-\d+)\1/g;

    static recorded(root: string): boolean {
        return existsSync(join(root, PortNumbering.FILE));
    }

    static record(root: string): void {
        mkdirSync(join(root, ".circuit"), { recursive: true });
        writeFileSync(join(root, PortNumbering.FILE), PortNumbering.RECORD);
    }

    private static moved(device: Hardware, port: string): string {
        const [, kind = "", position = ""] = /^(.+)-(\d+)$/.exec(port) ?? [];
        const range = specOf(device.platform, device.model)?.ports?.[kind];
        if (range === undefined) return port;

        const { first, count } = rangeOf(range);
        const index = Number(position) - 1;
        return index >= 0 && index < count ? `${kind}-${first + index}` : port;
    }

    private static has(device: Hardware, port: string): boolean {
        const kind = port.slice(0, port.lastIndexOf("-"));
        return specOf(device.platform, device.model)?.ports?.[kind] !== undefined;
    }

    /** Replaces each port name with its name on the device, thus the old and the new names give one result. */
    private static describe(device: Device, devices: ReadonlyMap<string, Device>, used: Set<string>): unknown {
        const namesOf = (each: Device) =>
            new Map(portsOf(each.platform, each.model).map((port) => [port, spell(each.platform, each.model, port)]));
        const own = namesOf(device);

        const walk = (value: unknown, names: ReadonlyMap<string, string>, key = ""): unknown => {
            if (typeof value === "string") {
                if (names === own && own.has(value)) used.add(value);
                return names.has(value) ? { port: names.get(value) } : value;
            }
            if (Array.isArray(value)) return value.map((item) => walk(item, names));
            if (!value || typeof value !== "object") return value;

            const far = key === "link" ? devices.get((value as { device?: string }).device ?? "") : undefined;
            const inside = far ? namesOf(far) : names;
            return Object.fromEntries(
                Object.entries(value).map(([name, item]) => {
                    if (names.has(name)) used.add(name);
                    return [names.has(name) ? `port ${names.get(name)}` : name, walk(item, inside, name)];
                })
            );
        };
        return walk(JSON.parse(JSON.stringify(device)), own);
    }

    /** Gives a device from Circuit 0.x, which has the old names, the numbers of the real devices. */
    static renumbered<T extends Hardware>(device: T, devices: readonly Hardware[]): T {
        const walk = (value: unknown, owner: Hardware, key = ""): unknown => {
            if (typeof value === "string") return key === "description" ? value : PortNumbering.moved(owner, value);
            if (Array.isArray(value)) return value.map((item) => walk(item, owner));
            if (!value || typeof value !== "object") return value;

            const far = key === "link" ? devices.find(({ name }) => name === (value as { device?: string }).device) : undefined;
            return Object.fromEntries(
                Object.entries(value).map(([name, item]) => [PortNumbering.moved(owner, name), walk(item, far ?? owner, name)])
            );
        };
        return walk(device, device) as T;
    }

    /** Bun imports a file one time only, thus Circuit reads a copy of the project. */
    private static async read(root: string, options: { fromOne: boolean; texts?: ReadonlyMap<string, string> }): Promise<Result> {
        const copy = realpathSync(mkdtempSync(join(tmpdir(), "circuit-ports-")));
        try {
            cpSync(root, copy, {
                recursive: true,
                filter: (path) =>
                    path === root ||
                    (statSync(path).isDirectory()
                        ? !PortNumbering.FOLDERS_TO_SKIP.has(basename(path))
                        : PortNumbering.SOURCE.test(extname(path))),
            });
            for (const [file, text] of options.texts ?? []) writeFileSync(join(copy, file), text);
            const packages = join(root, "node_modules");
            if (existsSync(packages)) symlinkSync(packages, join(copy, "node_modules"), "junction");

            portNumbers.from_one = options.fromOne;
            const { networks } = await Project.read(copy);
            const devices = networks.flatMap((network) => Object.values(network.devices));
            const byName = new Map(devices.map((device) => [device.name, device]));
            const affected: string[] = [];
            const described = devices.map((device) => {
                const used = new Set<string>();
                const description = PortNumbering.describe(device, byName, used);
                const linked = Object.values(device.interfaces?.ethernet ?? {}).some(({ link }) => {
                    const far = link && byName.get(link.device);
                    return far && PortNumbering.moved(far, link.port) !== link.port;
                });
                if (linked || [...used].some((port) => PortNumbering.moved(device, port) !== port)) affected.push(device.name);
                return [device.name, description] as const;
            });

            return {
                hardware: devices.map(({ name, platform, model }) => ({ name, platform, model })),
                files: Object.assign({}, ...networks.map((network) => network.files)),
                described: Object.fromEntries(described),
                affected,
            };
        } catch (error) {
            const lines = error instanceof ProjectError ? error.lines : [error instanceof Error ? error.message : String(error)];
            return { problems: lines.map((line) => line.replaceAll(copy, root)) };
        } finally {
            portNumbers.from_one = false;
            rmSync(copy, { recursive: true, force: true });
        }
    }

    private static convert(text: string, owners: readonly Hardware[], devices: readonly Hardware[]): string {
        const renamed = (port: string, of: readonly Hardware[]): string => {
            const names = new Set(
                of.filter((device) => PortNumbering.has(device, port)).map((device) => PortNumbering.moved(device, port))
            );
            return names.size === 1 ? [...names][0]! : port;
        };

        return text.replace(PortNumbering.LINK_OR_PORT, (found, quote: string | undefined, port: string | undefined) => {
            if (quote && port) return `${quote}${renamed(port, owners)}${quote}`;

            const far = /\bdevice:\s*(["'`])([^"'`]+)\1/.exec(found)?.[2];
            const ends = devices.filter((device) => device.name === far);
            return found.replace(PortNumbering.PORT, (_, mark: string, name: string) => `${mark}${renamed(name, ends)}${mark}`);
        });
    }

    private static modelText({ platform, model }: Hardware): string {
        const ranges = Object.entries(specOf(platform, model)?.ports ?? {}).flatMap(([kind, range]) => {
            const { first, count } = rangeOf(range);
            const names = (from: number) => (count === 1 ? `${kind}-${from}` : `${kind}-${from} to ${kind}-${from + count - 1}`);
            return first === 1 ? [] : [`${names(1)} → ${names(first)}`];
        });
        return ranges.length ? `${model}: ${ranges.join(", ")}` : "";
    }

    static async plan(root: string): Promise<NumberingPlan> {
        const before = await PortNumbering.read(root, { fromOne: true });
        if ("problems" in before) {
            const now = await PortNumbering.read(root, { fromOne: false });
            if (!("problems" in now)) return { state: "converted" };
            return { state: "incorrect", problems: now.problems.length < before.problems.length ? now.problems : before.problems };
        }
        if (!before.affected.length) return { state: "same" };

        const ownerOf = new Map(
            Object.entries(before.files).map(([name, file]) => [
                file.replaceAll("\\", "/"),
                before.hardware.filter((device) => device.name === name),
            ])
        );
        const changes: LineChange[] = [];
        const texts = new Map<string, string>();
        for (const file of Rename.sources(root)) {
            const text = readFileSync(join(root, file), "utf8");
            const converted = PortNumbering.convert(text, ownerOf.get(file.replaceAll("\\", "/")) ?? before.hardware, before.hardware);
            if (converted === text) continue;

            texts.set(file, converted);
            const lines = converted.split("\n");
            for (const [index, line] of text.split("\n").entries())
                if (line !== lines[index]) changes.push({ file, line: index + 1, before: line, after: lines[index]! });
        }

        const after = await PortNumbering.read(root, { fromOne: false, texts });
        const described = "problems" in after ? {} : after.described;
        return {
            state: "change",
            models: [...new Set(before.hardware.map(PortNumbering.modelText).filter(Boolean))],
            changes,
            different: Object.keys(before.described).filter((name) => !isDeepStrictEqual(before.described[name], described[name])),
        };
    }

    private static readonly CAUTION = [
        `Circuit ${PortNumbering.SINCE} and later use the port numbers that the real device shows. Thus the same name can select a different port.`,
        `To keep the old names, run \`circuit update ${PortNumbering.LAST_BEFORE}\`.`,
    ] as const;

    static isBefore(version: string): boolean {
        return Releases.compare(version, `${PortNumbering.SINCE}-rc.0`) < 0;
    }

    static forget(root: string): void {
        rmSync(join(root, PortNumbering.FILE), { force: true });
    }

    /** An older version gives a different port to the same name. */
    static async allow(root: string, target: string, confirmed: boolean): Promise<void> {
        if (!PortNumbering.recorded(root) || !PortNumbering.isBefore(target)) return;

        Ui.warn(
            `Circuit ${target} counts the ports of each speed from 1, and not with the numbers of the real devices. Thus the same name can select a different port. This applies to the models ${PortNumbering.models().join(", ")}.\nIf the project has one of these models, go back to the commit before \`circuit renumber\`.`
        );
        if (!confirmed && !(Ui.interactive && (await Ui.confirm(`Use Circuit ${target}?`))))
            Ui.fail("The version of the project did not change.");
    }

    private static models(): string[] {
        return Object.entries(MODELS).flatMap(([platform, models]) =>
            Object.keys(models).filter((model) => PortNumbering.modelText({ name: "", platform, model }))
        );
    }

    /** No command reads a project that can have the old names. */
    static async ready(root: string, { incorrect = "stop" }: { incorrect?: "stop" | "accept" } = {}): Promise<void> {
        if (!PortNumbering.recorded(root)) await PortNumbering.run(root, { confirmed: false, keep: false, incorrect });
    }

    static async run(
        root: string,
        { confirmed, keep, incorrect = "stop" }: { confirmed: boolean; keep: boolean; incorrect?: "stop" | "accept" }
    ): Promise<void> {
        if (PortNumbering.recorded(root)) {
            Ui.done("This project has the port numbers of the real devices.");
            return;
        }

        const [cause, stay] = PortNumbering.CAUTION;
        const plan = await PortNumbering.plan(root);
        if (plan.state === "same") {
            PortNumbering.record(root);
            Ui.done(`The port names of this project have the numbers of the real devices. Commit ${PortNumbering.FILE}.`);
            return;
        }
        if (plan.state === "incorrect") {
            if (incorrect === "accept") return;
            Ui.fail(`${plan.problems.join("\n")}\n\n${plan.problems.length} error(s).`);
        }
        if (keep || plan.state === "converted") {
            await PortNumbering.keep(root, keep || confirmed);
            return;
        }

        Ui.warn(`${cause}\n${plan.models.map((model) => `  ${model}`).join("\n")}`);
        if (plan.different.length) {
            Ui.fail(
                `Circuit cannot change all the names, because it cannot find each port name of ${plan.different.join(", ")} in the files. It did not change a file.\nChange the names manually, and then run \`circuit renumber --keep\`. ${stay}`
            );
        }

        for (const change of plan.changes) {
            console.error(Ui.bold(`${change.file}:${change.line}`));
            console.error(Ui.red(`  - ${change.before.trim()}`));
            console.error(Ui.green(`  + ${change.after.trim()}`));
        }
        const files = new Set(plan.changes.map((change) => change.file)).size;
        const size = `${plan.changes.length} line(s) in ${files} file(s)`;
        const stopped = `The command did not run, and Circuit did not change a file. To change the names, run \`circuit renumber\`. ${stay}`;
        if (!confirmed) {
            if (!Ui.interactive) Ui.fail(`${stopped} Without a terminal, add \`--confirm\`.`);
            if (!(await Ui.confirm(`Change ${size}? Each name then selects the same port as before.`))) Ui.fail(stopped);
        }

        Rename.apply(root, { changes: plan.changes, moves: [], mentions: [] });
        PortNumbering.record(root);
        Ui.done(`Circuit changed ${size}. Commit them, and also commit ${PortNumbering.FILE}.`);
    }

    private static async keep(root: string, confirmed: boolean): Promise<void> {
        const [cause, stay] = PortNumbering.CAUTION;
        if (!confirmed) {
            Ui.warn(cause);
            const stopped = `The command did not run. If each name has the number of the real device, run \`circuit renumber --keep\`. ${stay}`;
            if (!Ui.interactive) Ui.fail(stopped);
            if (!(await Ui.confirm("The names of this project have the new numbers. Is this correct for each port?"))) Ui.fail(stopped);
        }

        PortNumbering.record(root);
        Ui.done(`Circuit changed no port name. Commit ${PortNumbering.FILE}.`);
    }
}
