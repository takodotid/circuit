import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { portNamesOf, portsOf, previousModels, specOf } from "../config/models";
import { Derive } from "../core/derive";
import type { Device } from "../model";
import { Project, ProjectError } from "../project";
import { GitHooks } from "./git-hooks";
import { PreviousModels } from "./previous-models";
import { ProjectCopy } from "./project-copy";
import { Releases } from "./releases";
import { Rename } from "./rename";
import type { LineChange } from "./rename";
import { Ui } from "./ui";

type Hardware = Pick<Device, "name" | "platform" | "model"> & { uses?: ReadonlySet<string> };
type Reading = { hardware: Hardware[]; files: Record<string, string>; described: Record<string, unknown>; affected: string[] };
type Numbering = "1.13" | "1.14" | "now";
type OldNumbering = Exclude<Numbering, "now">;

type Result = Reading | { problems: string[] };

export type NumberingPlan =
    | { state: "same" }
    | { state: "incorrect"; problems: string[] }
    | { state: "converted" }
    | { state: "change"; models: string[]; changes: LineChange[]; different: string[] };

/** Changes the port names of a previous version to the types and the numbers of the real ports. */
export class PortNumbering {
    static readonly FILE = ".circuit/port-numbers";
    static readonly LAST_VERSION: Readonly<Record<OldNumbering, string>> = { "1.13": "1.13.1", "1.14": "1.14.1" };

    private static readonly OLDEST_FIRST: readonly Numbering[] = ["1.13", "1.14", "now"];
    private static readonly RECORD = "1.15\n";
    private static readonly RECORD_OF_1_14 = "device\n";
    private static readonly MISSING_IMPORT = /Cannot find (module|package)/;
    private static readonly LINK_OR_PORT = /\blink:\s*\{[^{}]*\}|(["'`])([A-Za-z0-9.]+-\d+)\1/g;
    private static readonly KEY = /(["'`]?)([\w.-]+)\1\s*:/g;
    private static readonly PORT = /(["'`])([A-Za-z0-9.]+-\d+)\1/g;

    static of(root: string): Numbering {
        const path = join(root, PortNumbering.FILE);
        if (!existsSync(path)) return "1.13";
        return readFileSync(path, "utf8").trim() === PortNumbering.RECORD_OF_1_14.trim() ? "1.14" : "now";
    }

    static recorded(root: string): boolean {
        return PortNumbering.of(root) === "now";
    }

    static record(root: string): void {
        mkdirSync(join(root, ".circuit"), { recursive: true });
        writeFileSync(join(root, PortNumbering.FILE), PortNumbering.RECORD);
    }

    private static renamed({ platform, model }: Hardware, numbering: OldNumbering): ReadonlyMap<string, string> {
        return PreviousModels.renamed(platform, model, numbering);
    }

    private static moved(device: Hardware, port: string, numbering: OldNumbering): string {
        return PortNumbering.renamed(device, numbering).get(port) ?? port;
    }

    /** Replaces each port name with its name on the device, thus the old and the new names give one result. */
    private static describe(device: Device, devices: ReadonlyMap<string, Device>, used: Set<string>): unknown {
        const namesOf = (each: Device) => {
            const spec = specOf(each.platform, each.model);
            return spec ? portNamesOf(spec) : new Map<string, string>();
        };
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

    /** Gives a device from Circuit 0.x, which has the old names, the names of this version. */
    static renumbered<T extends Hardware>(device: T, devices: readonly Hardware[]): T {
        const walk = (value: unknown, owner: Hardware, key = ""): unknown => {
            if (typeof value === "string") return key === "description" ? value : PortNumbering.moved(owner, value, "1.13");
            if (Array.isArray(value)) return value.map((item) => walk(item, owner));
            if (!value || typeof value !== "object") return value;

            const far = key === "link" ? devices.find(({ name }) => name === (value as { device?: string }).device) : undefined;
            return Object.fromEntries(
                Object.entries(value).map(([name, item]) => [PortNumbering.moved(owner, name, "1.13"), walk(item, far ?? owner, name)])
            );
        };
        return walk(device, device) as T;
    }

    /** Bun imports a file one time only, thus Circuit reads a copy of the project. */
    private static async read(
        root: string,
        options: { numbering: Numbering; as: OldNumbering; texts?: ReadonlyMap<string, string> }
    ): Promise<Result> {
        const copy = new ProjectCopy(root);
        try {
            for (const [file, text] of options.texts ?? []) writeFileSync(join(copy.root, file), text);

            if (options.numbering !== "now") for (const [key, spec] of PreviousModels.of(options.numbering)) previousModels.set(key, spec);
            const { networks } = await Project.read(copy.root);
            const devices = networks.flatMap((network) => Object.values(network.devices));
            const byName = new Map(devices.map((device) => [device.name, device]));
            const affected: string[] = [];
            const hardware: Hardware[] = [];
            const described = devices.map((device) => {
                const used = new Set<string>();
                const description = PortNumbering.describe(device, byName, used);
                const linked = Object.values(device.interfaces?.ethernet ?? {}).some((port) => {
                    const link = Derive.cable(port);
                    const far = link && byName.get(link.device);
                    return far && PortNumbering.moved(far, link.port, options.as) !== link.port;
                });
                if (linked || [...used].some((port) => PortNumbering.moved(device, port, options.as) !== port)) affected.push(device.name);
                hardware.push({ name: device.name, platform: device.platform, model: device.model, uses: used });
                return [device.name, description] as const;
            });

            return {
                hardware,
                files: Object.assign({}, ...networks.map((network) => network.files)),
                described: Object.fromEntries(described),
                affected,
            };
        } catch (error) {
            const lines = error instanceof ProjectError ? error.lines : [error instanceof Error ? error.message : String(error)];
            return { problems: lines.map((line) => copy.withOriginalPaths(line)) };
        } finally {
            previousModels.clear();
            copy.remove();
        }
    }

    private static convert(text: string, owners: readonly Hardware[], devices: readonly Hardware[], numbering: OldNumbering): string {
        const renamed = (port: string, of: readonly Hardware[], offset: number): string => {
            const having = of.filter(
                (device) => PortNumbering.renamed(device, numbering).has(port) || portsOf(device.platform, device.model).includes(port)
            );
            const using = having.filter((device) => device.uses?.has(port));
            const namesIn = (group: readonly Hardware[]) => new Set(group.map((device) => PortNumbering.moved(device, port, numbering)));
            const names = namesIn(using.length ? using : having);
            if (names.size < 2) return [...names][0] ?? port;

            const around = PortNumbering.deviceAround(text.slice(0, offset), having);
            return around ? PortNumbering.moved(around, port, numbering) : port;
        };

        return text.replace(PortNumbering.LINK_OR_PORT, (found, quote: string | undefined, port: string | undefined, offset: number) => {
            if (quote && port) return `${quote}${renamed(port, owners, offset)}${quote}`;

            const far = /\bdevice:\s*(["'`])([^"'`]+)\1/.exec(found)?.[2];
            const ends = devices.filter((device) => device.name === far);
            return found.replace(PortNumbering.PORT, (_, mark: string, name: string) => `${mark}${renamed(name, ends, offset)}${mark}`);
        });
    }

    /** A file that more than one device uses can have the settings of each device below its name. */
    private static deviceAround(before: string, devices: readonly Hardware[]): Hardware | undefined {
        const keys = [...before.matchAll(PortNumbering.KEY)].map(([, , name]) => name);
        const last = keys.findLast((key) => devices.some(({ name }) => name === key));
        return devices.find(({ name }) => name === last);
    }

    private static modelText(device: Hardware, numbering: OldNumbering): string {
        const kinds = Map.groupBy(PortNumbering.renamed(device, numbering), ([port]) => port.slice(0, port.lastIndexOf("-")));
        const ranges = [...kinds.values()].map((names) => {
            const [first, last] = [names[0]!, names.at(-1)!];
            return names.length === 1 ? first.join(" → ") : `${first[0]} to ${last[0]} → ${first[1]} to ${last[1]}`;
        });
        return ranges.length ? `${device.model}: ${ranges.join(", ")}` : "";
    }

    static async plan(root: string, numbering: OldNumbering): Promise<NumberingPlan> {
        const before = await PortNumbering.read(root, { numbering, as: numbering });
        if ("problems" in before) {
            const now = await PortNumbering.read(root, { numbering: "now", as: numbering });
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
            const converted = PortNumbering.convert(
                text,
                ownerOf.get(file.replaceAll("\\", "/")) ?? before.hardware,
                before.hardware,
                numbering
            );
            if (converted === text) continue;

            texts.set(file, converted);
            const lines = converted.split("\n");
            for (const [index, line] of text.split("\n").entries())
                if (line !== lines[index]) changes.push({ file, line: index + 1, before: line, after: lines[index]! });
        }

        const after = await PortNumbering.read(root, { numbering: "now", as: numbering, texts });
        const described = "problems" in after ? {} : after.described;
        return {
            state: "change",
            models: [...new Set(before.hardware.map((device) => PortNumbering.modelText(device, numbering)).filter(Boolean))],
            changes,
            different: Object.keys(before.described).filter((name) => !isDeepStrictEqual(before.described[name], described[name])),
        };
    }

    private static readonly CAUSE =
        "This version of Circuit names each port with its type and the number on the device, such as sfp-1, and not with its speed.";

    private static readonly MANUALLY = `\n\nCircuit reads a copy of the project to change the port names of a previous version. If this import is correct, Circuit cannot find its file from the copy. Then change the names manually, as https://circuit.tako.id/guide/install#port-names shows, and write ${PortNumbering.RECORD.trim()} in ${PortNumbering.FILE}.`;

    private static toStay(numbering: OldNumbering): string {
        return `To keep the old names, run \`circuit update ${PortNumbering.LAST_VERSION[numbering]}\`.`;
    }

    private static ofVersion(version: string): Numbering {
        if (Releases.compare(version, "1.14.0-rc.0") < 0) return "1.13";
        return Releases.compare(version, "1.15.0-rc.0") < 0 ? "1.14" : "now";
    }

    private static older(root: string, version: string): OldNumbering | undefined {
        const numbering = PortNumbering.ofVersion(version);
        if (
            numbering === "now" ||
            PortNumbering.OLDEST_FIRST.indexOf(numbering) >= PortNumbering.OLDEST_FIRST.indexOf(PortNumbering.of(root))
        )
            return undefined;
        return numbering;
    }

    /** An older version must find the record that it wrote itself. */
    static restore(root: string, version: string): void {
        const numbering = PortNumbering.older(root, version);
        if (numbering === "1.13") rmSync(join(root, PortNumbering.FILE));
        if (numbering === "1.14") writeFileSync(join(root, PortNumbering.FILE), PortNumbering.RECORD_OF_1_14);
    }

    static async allow(root: string, target: string, confirmed: boolean): Promise<void> {
        if (!PortNumbering.older(root, target)) return;

        Ui.warn(
            `Circuit ${target} has different port names for the models of Circuit. Thus it does not know the names of this project, or a name can select a different port.\nIf the project has port names, go back to the commit before \`circuit renumber\`.`
        );
        if (!confirmed && !(Ui.interactive && (await Ui.confirm(`Use Circuit ${target}?`))))
            Ui.fail("The version of the project did not change.");
    }

    static async ready(root: string, { incorrect = "stop" }: { incorrect?: "stop" | "accept" } = {}): Promise<void> {
        if (!PortNumbering.recorded(root)) await PortNumbering.run(root, { confirmed: false, incorrect });
    }

    static async run(
        root: string,
        { confirmed, incorrect = "stop" }: { confirmed: boolean; incorrect?: "stop" | "accept" }
    ): Promise<void> {
        const numbering = PortNumbering.of(root);
        if (numbering === "now") {
            Ui.done("This project has the port names of this version.");
            PortNumbering.showOthers(root);
            return;
        }

        const plan = await PortNumbering.plan(root, numbering);
        if (plan.state === "same" || plan.state === "converted") {
            PortNumbering.record(root);
            Ui.done(`This project has the port names of this version. Commit ${PortNumbering.FILE}.`);
            PortNumbering.showOthers(root);
            return;
        }
        if (plan.state === "incorrect") {
            if (incorrect === "accept") return;
            const manually = plan.problems.some((problem) => PortNumbering.MISSING_IMPORT.test(problem)) ? PortNumbering.MANUALLY : "";
            Ui.fail(`${plan.problems.join("\n")}\n\n${plan.problems.length} error(s).${manually}`);
        }

        const stay = PortNumbering.toStay(numbering);
        Ui.warn(`${PortNumbering.CAUSE}\n${plan.models.map((model) => `  ${model}`).join("\n")}`);
        if (plan.different.length) {
            Ui.fail(
                `Circuit cannot change all the names, because it cannot find each port name of ${plan.different.join(", ")} in the files. It did not change a file.\nChange the names manually, and then run \`circuit renumber\` again. ${stay}`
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
        PortNumbering.showOthers(root);
    }

    private static showOthers(root: string): void {
        for (const project of GitHooks.innerProjects(root)) {
            const folder = relative(root, project).replaceAll("\\", "/");
            if (!PortNumbering.recorded(project))
                Ui.warn(
                    `Circuit did not change the project in ${folder}. To change its port names, run \`circuit renumber\` in that folder.`
                );
        }
    }
}
