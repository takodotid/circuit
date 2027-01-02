import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PortNumbering } from "../../src/cli/port-numbering";
import { Releases } from "../../src/cli/releases";
import { Setup } from "../../src/cli/setup";
import { VERSION } from "../../src/cli/version";
import { Versions } from "../../src/cli/versions";
import { portNumbers, portsOf, spell } from "../../src/config/models";
import { circuit, newFolder, programs, removeFolders, screen } from "./terminal";

afterAll(removeFolders);

const device = (name: string, platform: string, model: string, ethernet: string, more = "") =>
    `import { as64500 } from "../../circuit";\n\nexport default as64500.device({\n    name: "${name}",\n    site: "site-a",\n    platform: "${platform}",\n    model: "${model}",\n    connection: { host: "192.0.2.1", user: "netops" },\n    system: { users: { root: { role: "admin", password: secret("ROOT") }, netops: { role: "admin", password: secret("NETOPS") } } },\n    interfaces: {\n        ethernet: {\n${ethernet}\n        },\n    },\n${more}});\n`;

const FILES = {
    "circuit.ts": 'export const as64500 = circuit({ asn: 64500, sites: { "site-a": {} } });\n',
    "sites/site-a/edge-01.ts": device(
        "edge-01",
        "junos",
        "QFX5100-48S-6Q",
        '            "10g-1": { description: "fw-01 port5", addresses: ["192.0.2.0/31"], link: { device: "fw-01", port: "10g-1" } },\n            "10g-2": { description: "sw-01 10GE1/0/1", addresses: ["192.0.2.2/31"], link: { device: "sw-01", port: "10g-1" } },',
        '    routing: { ospf: { areas: { "0.0.0.0": { interfaces: { "10g-1": {} } } } } },\n'
    ),
    "sites/site-a/fw-01.ts": device(
        "fw-01",
        "fortios",
        "FG-3700D",
        '            "10g-1": { description: "edge-01 xe-0/0/0", addresses: ["192.0.2.1/31"], link: { device: "edge-01", port: "10g-1" } },'
    ),
    "sites/site-a/sw-01.ts": device(
        "sw-01",
        "vrp",
        "CE6855-48S6Q-HI",
        '            "10g-1": { description: "edge-01 xe-0/0/1", addresses: ["192.0.2.3/31"], link: { device: "edge-01", port: "10g-2" } },',
        "    switching: { reserved_vlans: { min: 4000, max: 4063 } },\n"
    ),
};

const oldProject = (files: Readonly<Record<string, string>> = {}) => newFolder({ ...FILES, ...files });
const textOf = (root: string, name: string) => readFileSync(join(root, `sites/site-a/${name}.ts`), "utf8");
const unchanged = (root: string) =>
    Object.entries(FILES).every(([file, text]) => readFileSync(join(root, file), "utf8") === text) && !PortNumbering.recorded(root);

describe("a project with the port names of Circuit 1.13", () => {
    test("each name gets the number of the device, also at the far end of a link", async () => {
        const root = oldProject();
        const { output, exitCode } = await circuit(root, ["validate"], { answers: [true] });

        expect(exitCode).toBe(0);
        expect(output).toContain("QFX5100-48S-6Q: 40g-1 to 40g-6 → 40g-48 to 40g-53, 10g-1 to 10g-48 → 10g-0 to 10g-47");
        expect(output).toContain("FG-3700D: 10g-1 to 10g-28 → 10g-5 to 10g-32");
        expect(output).not.toContain("CE6855-48S6Q-HI:");

        expect(textOf(root, "edge-01")).toContain('"10g-0": { description: "fw-01 port5"');
        expect(textOf(root, "edge-01")).toContain('link: { device: "fw-01", port: "10g-5" }');
        expect(textOf(root, "edge-01")).toContain('"10g-1": { description: "sw-01 10GE1/0/1"');
        expect(textOf(root, "edge-01")).toContain('link: { device: "sw-01", port: "10g-1" }');
        expect(textOf(root, "edge-01")).toContain('interfaces: { "10g-0": {} }');
        expect(textOf(root, "fw-01")).toContain('"10g-5": { description: "edge-01 xe-0/0/0"');
        expect(textOf(root, "fw-01")).toContain('link: { device: "edge-01", port: "10g-0" }');
        expect(textOf(root, "sw-01")).toContain('"10g-1": { description: "edge-01 xe-0/0/1"');
        expect(textOf(root, "sw-01")).toContain('link: { device: "edge-01", port: "10g-1" }');
    });

    test("after the change, Circuit shows no second question, and the names do not change again", async () => {
        const root = oldProject();
        await circuit(root, ["renumber", "--confirm"]);
        const converted = textOf(root, "fw-01");

        const validated = await circuit(root, ["validate"], { answers: [] });
        const again = await circuit(root, ["renumber", "--confirm"]);

        expect([validated, again]).toMatchObject([{ exitCode: 0 }, { exitCode: 0 }]);
        expect(textOf(root, "fw-01")).toBe(converted);
    });

    test("no command runs until the user agrees, and Circuit changes no file", async () => {
        const root = oldProject();
        const declined = await circuit(root, ["validate"], { answers: [false] });
        expect(declined.exitCode).toBe(1);
        expect(declined.output).toContain(`circuit update ${PortNumbering.LAST_BEFORE}`);
        expect(unchanged(root)).toBe(true);

        for (const args of [["validate"], ["diff", "edge-01"], ["apply", "edge-01", "--confirm"], ["studio", "--no-open"], ["setup"]]) {
            const stopped = await circuit(root, args);
            expect(stopped.exitCode, args[0]).toBe(1);
            expect(stopped.output, args[0]).toContain("add `--confirm`");
        }
        expect(unchanged(root)).toBe(true);
    });

    test("a name that Circuit cannot find in the files stops the change, and `--keep` accepts manual changes", async () => {
        const computed = FILES["sites/site-a/fw-01.ts"].replace('"10g-1": { description', "[`10g-${1}`]: { description");
        const root = oldProject({ "sites/site-a/fw-01.ts": computed });

        const stopped = await circuit(root, ["renumber", "--confirm"]);
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain("circuit renumber --keep");
        expect(textOf(root, "fw-01")).toBe(computed);
        expect(textOf(root, "edge-01")).toBe(FILES["sites/site-a/edge-01.ts"]);

        const kept = await circuit(root, ["renumber", "--keep"]);
        expect(kept.exitCode).toBe(0);
        expect(PortNumbering.recorded(root)).toBe(true);
        expect(textOf(root, "fw-01")).toBe(computed);
    });

    test("a shared file changes only if its name has the same new number on all devices", async () => {
        const shared = 'export const uplink = { "10g-3": { description: "Spare", addresses: ["192.0.2.9/31"] } };\n';
        const one = {
            "circuit.ts": FILES["circuit.ts"],
            "lib/uplink.ts": shared,
            "sites/site-a/fw-01.ts": `import { uplink } from "../../lib/uplink";\n${device("fw-01", "fortios", "FG-3700D", "            ...uplink,")}`,
        };
        const alone = newFolder(one);
        expect((await circuit(alone, ["renumber", "--confirm"])).exitCode).toBe(0);
        expect(readFileSync(join(alone, "lib/uplink.ts"), "utf8")).toBe(shared.replace("10g-3", "10g-7"));

        const mixed = newFolder({
            ...one,
            "sites/site-a/sw-01.ts": `import { uplink } from "../../lib/uplink";\n${device("sw-01", "vrp", "CE6855-48S6Q-HI", "            ...uplink,")}`,
        });
        const stopped = await circuit(mixed, ["renumber", "--confirm"]);
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain("each port name of fw-01, sw-01 in the files");
        expect(readFileSync(join(mixed, "lib/uplink.ts"), "utf8")).toBe(shared);
    });
});

describe("a project without an old port name", () => {
    const withoutRecord = (ethernet: string, model = "CE6855-48S6Q-HI", platform = "vrp") =>
        newFolder({ "circuit.ts": FILES["circuit.ts"], "sites/site-a/sw-01.ts": device("sw-01", platform, model, ethernet) });

    test("the project gets its record without a question", async () => {
        const root = withoutRecord('            "10g-1": { description: "Server" },');
        expect((await circuit(root, ["validate"], { answers: [] })).exitCode).toBe(0);
        expect(PortNumbering.recorded(root)).toBe(true);
    });

    test("a project with names that only the new numbers have gets its record after a question", async () => {
        const root = withoutRecord('            "10g-0": { description: "Server" },', "QFX5100-48S-6Q", "junos");
        expect((await circuit(root, ["validate"])).exitCode).toBe(1);
        expect((await circuit(root, ["validate"], { answers: [false] })).exitCode).toBe(1);
        expect(PortNumbering.recorded(root)).toBe(false);

        expect(await circuit(root, ["validate"], { answers: [true] })).toMatchObject({ exitCode: 0 });
        expect(PortNumbering.recorded(root)).toBe(true);
    });

    test("an error of the project shows the file of the project, and not the copy", async () => {
        const root = withoutRecord('            "10g-99": { description: "Server" },');
        const { output, exitCode } = await circuit(root, ["validate"]);
        expect(exitCode).toBe(1);
        expect(output).toContain("has no port 10g-99");
        expect(output).not.toContain("circuit-ports-");
        expect(PortNumbering.recorded(root)).toBe(false);
    });

    test("a new project has the record", async () => {
        const before = process.cwd();
        process.chdir(newFolder());
        try {
            const created = Setup.create({ folder: "network", kind: "simple", asn: 64500, git: false, openInEditor: false });
            expect(PortNumbering.recorded(await created)).toBe(true);
        } finally {
            process.chdir(before);
        }
    });
});

describe("a change of the version", () => {
    const select = async (root: string, target: string, status: number, answers?: boolean[]) => {
        Versions.pin(root, VERSION);
        const binary = join(programs({ circuit: `exit ${status}` }).split(":")[0]!, "circuit");
        const spies = [spyOn(Releases, "select").mockResolvedValue(target), spyOn(Versions, "ensure").mockResolvedValue(binary)];
        try {
            return await screen(() => Versions.updateProject(root, { confirmed: false }), answers, { CIRCUIT_HOME: newFolder() });
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
    };

    test.skipIf(process.platform === "win32")("the project keeps its version if the new version does not accept it", async () => {
        const root = oldProject();
        expect((await select(root, "1.99.0", 1)).exitCode).toBe(1);
        expect(Versions.pinned(root)).toBe(VERSION);

        expect((await select(root, "1.99.0", 0)).exitCode).toBe(0);
        expect(Versions.pinned(root)).toBe("1.99.0");
    });

    test.skipIf(process.platform === "win32")(
        "a version with the old numbers shows a warning, and Circuit removes the record",
        async () => {
            const root = oldProject();
            PortNumbering.record(root);

            const declined = await select(root, PortNumbering.LAST_BEFORE, 0, [false]);
            expect(declined.exitCode).toBe(1);
            expect(declined.output).toContain("QFX5100-48S-6Q, FG-3700D, DCS-7060CX-32S");
            expect(Versions.pinned(root)).toBe(VERSION);
            expect(PortNumbering.recorded(root)).toBe(true);

            expect((await select(root, PortNumbering.LAST_BEFORE, 0, [true])).exitCode).toBe(0);
            expect(Versions.pinned(root)).toBe(PortNumbering.LAST_BEFORE);
            expect(existsSync(join(root, PortNumbering.FILE))).toBe(false);
        }
    );
});

test("the numbers of Circuit 1.13 give the same names on the device", () => {
    const names = (platform: string, model: string) => portsOf(platform, model).map((port) => spell(platform, model, port));
    for (const [platform, model] of [
        ["junos", "QFX5100-48S-6Q"],
        ["fortios", "FG-3700D"],
        ["eos", "DCS-7060CX-32S"],
        ["routeros", "RB5009UG+S+"],
        ["vrp", "CE6855-48S6Q-HI"],
    ] as const) {
        const now = names(platform, model);
        portNumbers.from_one = true;
        try {
            expect(portsOf(platform, model).some((port) => port.endsWith("-0"))).toBe(false);
            expect(names(platform, model)).toEqual(now);
        } finally {
            portNumbers.from_one = false;
        }
    }
});
