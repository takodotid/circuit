import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Checks } from "../src/checks";
import type { Device } from "../src/model";
import { Platforms } from "../src/platforms";
import { Project, ProjectError } from "../src/project";
import type { ProjectRead } from "../src/project";

export const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "circuit-lesson-output-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

export const example = (file: string) => readFileSync(join(root, "examples", file), "utf8");

let copies = 0;

export function project(files: Record<string, string>, from?: string): string {
    const folder = join(scratch, `${copies++}`);
    if (from) cpSync(join(root, "examples", from), folder, { recursive: true });
    for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(folder, file)), { recursive: true });
        writeFileSync(join(folder, file), text);
    }
    return folder;
}

const reads = new Map<string, Promise<ProjectRead>>();

/** Bun imports each file of a project only one time. */
const read = (folder: string) => reads.getOrInsertComputed(folder, () => Project.read(folder));

export async function validate(folder: string): Promise<string> {
    const lines = ["$ circuit validate"];
    const stopWith = (errors: number) => [...lines, "", `${errors} error(s).`].join("\n");
    try {
        const { networks, warnings } = await read(folder);
        const findings = networks.flatMap(({ devices, settings }) => Checks.run(Object.values(devices), settings.checks));
        const errors = findings.filter(({ level }) => level === "error").length;
        lines.push(...warnings.map(({ message }) => `  warn   ${message}`));
        lines.push(...findings.map(({ level, device, message }) => `  ${level.padEnd(5)}  ${device ? `${device}: ` : ""}${message}`));
        if (errors) return stopWith(errors);
        return [...lines, `✔ ${networks.flatMap(({ devices }) => Object.keys(devices)).length} device(s), no errors.`].join("\n");
    } catch (error) {
        if (!(error instanceof ProjectError)) throw error;
        lines.push(...error.lines);
        return stopWith(error.lines.length);
    }
}

export async function diff(name: string, before: string, after: string, secrets = false): Promise<string> {
    const [old, wanted] = [await read(before), await read(after)].map(({ networks }) => networks[0]!.devices[name]!) as [Device, Device];
    const adapter = Platforms.find(wanted.platform)!;
    const { steps } = adapter.plan(adapter.render(wanted), adapter.render(old), { secrets, rollback: 10 });
    const commands = steps.reduce((count, step) => count + step.send.length, 0);
    if (!commands) return `✔ ${name} already matches its config.`;

    const lines = steps.flatMap((step) => [`  ${step.title}`, ...step.show.map((line) => `    ${line}`)]);
    return [`${name}: ${commands} command(s) in ${steps.length} step(s)`, ...lines].join("\n");
}

const NETWORK = 'export const as64500 = circuit({ asn: 64500, sites: { office: { description: "Office" } } });\n';
export const office = (text: string) => project({ "circuit.ts": NETWORK, "sites/office/router.ts": text });

const switchFile = (name: string, body: string) =>
    `import { as64500 } from "../../circuit";\nexport default as64500.device({ name: "${name}", site: "office", platform: "vrp", model: "CE6855-48S6Q-HI", connection: { host: "192.168.10.2", user: "operator" }, system: { users: { operator: { role: "admin", password: secret("PASSWORD") } } }, management: { allow: ["192.168.10.0/24"], ssh: {} },\n${body}\n});\n`;
export const vlansWithGuests = (id: number) =>
    `switching: { vlans: { home: { id: 20, description: "Home" }, guests: { id: ${id}, description: "Guests" }, cameras: { id: 40, description: "Cameras" } } },`;
export const switches = (files: Record<string, string>) =>
    project({
        "circuit.ts": NETWORK,
        ...Object.fromEntries(Object.entries(files).map(([name, body]) => [`sites/office/${name}.ts`, switchFile(name, body)])),
    });
export const trunkTo = (far: string, vlans: string) =>
    `${vlansWithGuests(30)} interfaces: { ethernet: { "qsfp-1": { description: "${far} 40GE1/0/1", trunk_vlans: [${vlans}], link: { device: "${far}", port: "qsfp-1" } } } },`;

const edgeRouter = example("edge-router/sites/pop-1/edge-01.ts");
export const edge = (change: (text: string) => string) => project({ "sites/pop-1/edge-01.ts": change(edgeRouter) }, "edge-router");
