import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PortNumbering } from "../../src/cli/port-numbering";
import { Releases } from "../../src/cli/releases";
import { Setup } from "../../src/cli/setup";
import { VERSION } from "../../src/cli/version";
import { Versions } from "../../src/cli/versions";
import { PreviousModels } from "../../src/cli/previous-models";
import { portNamesOf, specOf } from "../../src/config/models";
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
    test("each name gets the type and the number of the port, also at the far end of a link", async () => {
        const root = oldProject();
        const { output, exitCode } = await circuit(root, ["validate"], { answers: [true] });

        expect(exitCode).toBe(0);
        expect(output).toContain("QFX5100-48S-6Q: 40g-1 to 40g-6 → qsfp-48 to qsfp-53, 10g-1 to 10g-48 → sfp-0 to sfp-47");
        expect(output).toContain("10g-1 to 10g-28 → sfp-5 to sfp-32, 1g-1 to 1g-2 → mgmt-1 to mgmt-2");

        expect(textOf(root, "edge-01")).toContain('"sfp-0": { description: "fw-01 port5"');
        expect(textOf(root, "edge-01")).toContain('link: { device: "fw-01", port: "sfp-5" }');
        expect(textOf(root, "edge-01")).toContain('"sfp-1": { description: "sw-01 10GE1/0/1"');
        expect(textOf(root, "edge-01")).toContain('link: { device: "sw-01", port: "sfp-1" }');
        expect(textOf(root, "edge-01")).toContain('interfaces: { "sfp-0": {} }');
        expect(textOf(root, "fw-01")).toContain('"sfp-5": { description: "edge-01 xe-0/0/0"');
        expect(textOf(root, "fw-01")).toContain('link: { device: "edge-01", port: "sfp-0" }');
        expect(textOf(root, "sw-01")).toContain('"sfp-1": { description: "edge-01 xe-0/0/1"');
        expect(textOf(root, "sw-01")).toContain('link: { device: "edge-01", port: "sfp-1" }');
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
        expect(declined.output).toContain(`circuit update ${PortNumbering.LAST_VERSION["1.13"]}`);
        expect(unchanged(root)).toBe(true);

        for (const args of [["validate"], ["diff", "edge-01"], ["apply", "edge-01", "--confirm"], ["studio", "--no-open"], ["setup"]]) {
            const stopped = await circuit(root, args);
            expect(stopped.exitCode, args[0]).toBe(1);
            expect(stopped.output, args[0]).toContain("add `--confirm`");
        }
        expect(unchanged(root)).toBe(true);
    });

    test("a name that Circuit cannot find in the files stops the change, until a person writes the name in full", async () => {
        const computed = FILES["sites/site-a/fw-01.ts"].replace('"10g-1": { description', "[`10g-${1}`]: { description");
        const root = oldProject({ "sites/site-a/fw-01.ts": computed });

        const stopped = await circuit(root, ["renumber", "--confirm"]);
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain("Change the names manually, and then run `circuit renumber` again.");
        expect(textOf(root, "fw-01")).toBe(computed);
        expect(textOf(root, "edge-01")).toBe(FILES["sites/site-a/edge-01.ts"]);

        writeFileSync(join(root, "sites/site-a/fw-01.ts"), computed.replace("`10g-${1}`", '"10g-1"'));
        const accepted = await circuit(root, ["renumber", "--confirm"]);
        expect(accepted.exitCode).toBe(0);
        expect(PortNumbering.recorded(root)).toBe(true);
    });

    test("a shared file changes only if its name has the same new name on all devices", async () => {
        const shared = 'export const uplink = { "10g-3": { description: "Spare", addresses: ["192.0.2.9/31"] } };\n';
        const one = {
            "circuit.ts": FILES["circuit.ts"],
            "lib/uplink.ts": shared,
            "sites/site-a/fw-01.ts": `import { uplink } from "../../lib/uplink";\n${device("fw-01", "fortios", "FG-3700D", "            ...uplink,")}`,
        };
        const alone = newFolder(one);
        expect((await circuit(alone, ["renumber", "--confirm"])).exitCode).toBe(0);
        expect(readFileSync(join(alone, "lib/uplink.ts"), "utf8")).toBe(shared.replace("10g-3", "sfp-7"));

        const mixed = newFolder({
            ...one,
            "sites/site-a/sw-01.ts": `import { uplink } from "../../lib/uplink";\n${device("sw-01", "vrp", "CE6855-48S6Q-HI", "            ...uplink,")}`,
        });
        const stopped = await circuit(mixed, ["renumber", "--confirm"]);
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain("each port name of fw-01, sw-01 in the files");
        expect(readFileSync(join(mixed, "lib/uplink.ts"), "utf8")).toBe(shared);
    });

    test("a shared file with the settings of each device below its name changes for each device", async () => {
        const tenant = (fw: string, sw: string) =>
            `export const tenant = {\n    "fw-01": { "${fw}": { description: "Server 1" } },\n    "sw-01": { "${sw}": { description: "Server 2" } },\n};\n`;
        const file = (name: string, platform: string, model: string) =>
            `import { tenant } from "../../lib/tenant";\n${device(name, platform, model, `            ...tenant["${name}"],`)}`;
        const root = newFolder({
            "circuit.ts": FILES["circuit.ts"],
            "lib/tenant.ts": tenant("10g-3", "10g-3"),
            "sites/site-a/fw-01.ts": file("fw-01", "fortios", "FG-3700D"),
            "sites/site-a/sw-01.ts": file("sw-01", "vrp", "CE6855-48S6Q-HI"),
        });

        expect((await circuit(root, ["renumber", "--confirm"])).exitCode).toBe(0);
        expect(readFileSync(join(root, "lib/tenant.ts"), "utf8")).toBe(tenant("sfp-7", "sfp-3"));
    });

    test("in a shared file, a name follows only the devices that have the port", async () => {
        const root = newFolder({
            "circuit.ts": FILES["circuit.ts"],
            "lib/uplink.ts": 'export const uplink = { "10g-3": { description: "Spare" } };\n',
            "sites/site-a/fw-01.ts": `import { uplink } from "../../lib/uplink";\n${device("fw-01", "fortios", "FG-3700D", "            ...uplink,")}`,
            "sites/site-a/sw-01.ts": FILES["sites/site-a/sw-01.ts"].replace(/, link: \{[^}]*\}/, ""),
        });
        expect((await circuit(root, ["renumber", "--confirm"])).exitCode).toBe(0);
        expect(readFileSync(join(root, "lib/uplink.ts"), "utf8")).toContain('"sfp-7"');
    });
});

describe("a project with the port names of Circuit 1.14", () => {
    const RAX = {
        "circuit.ts": FILES["circuit.ts"],
        ".circuit/port-numbers": "device\n",
        "sites/site-a/mmr-01.ts": device(
            "mmr-01",
            "raisecom-ros",
            "RAX721-C-6C48",
            '            "25g-1": { description: "edge-01 xe-0/0/1", link: { device: "edge-01", port: "10g-1" } },\n            "10g-1": { description: "Server" },'
        ),
        "sites/site-a/edge-01.ts": device(
            "edge-01",
            "junos",
            "QFX5100-48S-6Q",
            '            "10g-1": { description: "mmr-01 twenty-fivegige 1/2/1", link: { device: "mmr-01", port: "25g-1" } },'
        ),
    };

    test("the numbers stay, but the 25G ports of a RAX721 get the numbers of its front", async () => {
        const root = newFolder(RAX);
        const stopped = await circuit(root, ["validate"]);
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain("25g-1 to 25g-24 → sfp-25 to sfp-48, 10g-1 to 10g-24 → sfp-1 to sfp-24");
        expect(stopped.output).toContain("10g-0 to 10g-47 → sfp-0 to sfp-47");
        expect(stopped.output).toContain("circuit update 1.14.1");
        expect(textOf(root, "mmr-01")).toBe(RAX["sites/site-a/mmr-01.ts"]);

        expect((await circuit(root, ["renumber", "--confirm"])).exitCode).toBe(0);
        const renamed = (text: string) => text.replaceAll('"25g-1"', '"sfp-25"').replaceAll('"10g-1"', '"sfp-1"');
        expect(textOf(root, "mmr-01")).toBe(renamed(RAX["sites/site-a/mmr-01.ts"]));
        expect(textOf(root, "edge-01")).toBe(renamed(RAX["sites/site-a/edge-01.ts"]));
        expect(PortNumbering.recorded(root)).toBe(true);
    });
});

describe("a project in the folder of a different project", () => {
    const SHOP = "customers/shop";
    const cpe = (ports: readonly string[]) =>
        device("cpe-01", "routeros", "RB5009UG+S+", ports.map((port) => `            "${port}": { description: "Server" },`).join("\n"));
    const nested = () =>
        oldProject({
            [`${SHOP}/circuit.ts`]: FILES["circuit.ts"],
            [`${SHOP}/.circuit/version`]: `${VERSION}\n`,
            [`${SHOP}/sites/site-a/cpe-01.ts`]: cpe(["2.5g-1", "1g-1", "1g-2"]),
        });
    const shopText = (root: string) => readFileSync(join(root, SHOP, "sites/site-a/cpe-01.ts"), "utf8");

    test("`circuit renumber` changes only its project, and shows the other project", async () => {
        const root = nested();
        const outer = await circuit(root, ["renumber", "--confirm"]);

        expect(outer.exitCode).toBe(0);
        expect(outer.output).toContain("Circuit did not change the project in customers/shop");
        expect(textOf(root, "fw-01")).toContain('"sfp-5"');
        expect(shopText(root)).toBe(cpe(["2.5g-1", "1g-1", "1g-2"]));
        expect(PortNumbering.recorded(join(root, SHOP))).toBe(false);

        const inner = await circuit(join(root, SHOP), ["renumber", "--confirm"]);
        expect(inner.exitCode).toBe(0);
        expect(shopText(root)).toBe(cpe(["rj45-1", "rj45-2", "rj45-3"]));

        const again = await circuit(root, ["renumber", "--confirm"]);
        expect(again.output).not.toContain(SHOP);
    });
});

describe("a project that imports a file from the folder around it", () => {
    const sharing = (
        library: Readonly<Record<string, string>>,
        specifier = "../../../lib/labels",
        ethernet = '"10g-1": { description: label }'
    ) => {
        const folder = newFolder({
            ...library,
            "shop/circuit.ts": FILES["circuit.ts"],
            "shop/sites/site-a/sw-01.ts": `import { label } from "${specifier}";\n${device("sw-01", "vrp", "CE6855-48S6Q-HI", `            ${ethernet},`)}`,
        });
        return join(folder, "shop");
    };
    const LABELS = { "lib/labels.ts": 'import { company } from "./names/company";\nexport const label = `Server of ${company}`;\n' };
    const COMPANY = { "lib/names/company.ts": 'export const company = "Aluxis";\n' };

    test("`circuit renumber` and `circuit validate` read the file and its imports", async () => {
        const root = sharing({ ...LABELS, ...COMPANY });

        const stopped = await circuit(root, ["validate"]);
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain("add `--confirm`");

        expect((await circuit(root, ["renumber", "--confirm"])).exitCode).toBe(0);
        expect(textOf(root, "sw-01")).toContain('"sfp-1": { description: label }');
        expect((await circuit(root, ["validate"])).exitCode).toBe(0);
    });

    test("the import can have an extension, and a package can be in the folder around the project", async () => {
        const root = sharing(
            {
                "lib/labels.ts": 'import { company } from "company";\nexport const label = `Server of ${company}`;\n',
                "node_modules/company/package.json": '{ "name": "company", "main": "index.js" }\n',
                "node_modules/company/index.js": 'export const company = "Aluxis";\n',
            },
            "../../../lib/labels.ts"
        );
        expect((await circuit(root, ["renumber", "--confirm"])).exitCode).toBe(0);
    });

    test("a file without an import that Circuit can find shows how to change the names manually", async () => {
        const root = sharing({ ...LABELS, ...COMPANY }, "../../../lib/missing");
        const { output, exitCode } = await circuit(root, ["renumber", "--confirm"]);

        expect(exitCode).toBe(1);
        expect(output).toContain("Cannot find module");
        expect(output).toContain("Circuit reads a copy of the project");
        expect(output).toContain("write 1.15 in .circuit/port-numbers");
        expect(output).not.toContain("circuit-ports-");
    });
});

describe("a project without an old port name", () => {
    const withoutRecord = (ethernet: string, model = "CE6855-48S6Q-HI", platform = "vrp") =>
        newFolder({ "circuit.ts": FILES["circuit.ts"], "sites/site-a/sw-01.ts": device("sw-01", platform, model, ethernet) });

    test("a project with the names of this version gets its record without a question", async () => {
        const root = withoutRecord('            "sfp-1": { description: "Server" },');
        expect((await circuit(root, ["validate"], { answers: [] })).exitCode).toBe(0);
        expect(PortNumbering.recorded(root)).toBe(true);
    });

    test("a project without port names gets its record without a question", async () => {
        const root = withoutRecord("");
        expect((await circuit(root, ["validate"], { answers: [] })).exitCode).toBe(0);
        expect(PortNumbering.recorded(root)).toBe(true);
    });

    test("a model of the project keeps its port names", async () => {
        const models = 'models: { vrp: { "CE-LAB": { ports: { "10g": 4 }, spelling: { "10g": "10GE1/0/{n}" } } } }';
        const root = newFolder({
            "circuit.ts": FILES["circuit.ts"].replace("asn: 64500,", `asn: 64500, ${models},`),
            "sites/site-a/sw-01.ts": device("sw-01", "vrp", "CE-LAB", '            "10g-1": { description: "Server" },'),
        });
        const before = textOf(root, "sw-01");
        expect((await circuit(root, ["renumber"], { answers: [] })).exitCode).toBe(0);
        expect(textOf(root, "sw-01")).toBe(before);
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

    test.skipIf(process.platform === "win32")("a version with the old names shows a warning, and Circuit removes the record", async () => {
        const root = oldProject();
        PortNumbering.record(root);

        const declined = await select(root, PortNumbering.LAST_VERSION["1.13"], 0, [false]);
        expect(declined.exitCode).toBe(1);
        expect(declined.output).toContain("has different port names for the models of Circuit");
        expect(Versions.pinned(root)).toBe(VERSION);
        expect(PortNumbering.recorded(root)).toBe(true);

        expect((await select(root, PortNumbering.LAST_VERSION["1.13"], 0, [true])).exitCode).toBe(0);
        expect(Versions.pinned(root)).toBe(PortNumbering.LAST_VERSION["1.13"]);
        expect(existsSync(join(root, PortNumbering.FILE))).toBe(false);
    });
});

test("the record of the project agrees with the version that the project uses", () => {
    const root = newFolder();
    const numbers = () => PortNumbering.of(root);
    PortNumbering.record(root);

    PortNumbering.restore(root, "1.15.0");
    expect(numbers()).toBe("now");
    PortNumbering.restore(root, "1.14.1");
    expect(numbers()).toBe("1.14");
    PortNumbering.restore(root, "1.14.0");
    expect(numbers()).toBe("1.14");
    PortNumbering.restore(root, "1.13.1");
    expect(numbers()).toBe("1.13");
    PortNumbering.restore(root, "1.12.0");
    expect(numbers()).toBe("1.13");
});

test.each(["1.13", "1.14"] as const)("each port of each model has a name in Circuit %s and a different name in this version", (names) => {
    for (const [key, previous] of PreviousModels.of(names)) {
        const [platform = "", model = ""] = key.split(" ");
        const current = portNamesOf(specOf(platform, model)!);
        const renamed = PreviousModels.renamed(platform, model, names);

        expect([...renamed.values()].toSorted(), key).toEqual([...current.keys()].toSorted());
        for (const [port, onDevice] of portNamesOf(previous)) {
            expect(current.get(renamed.get(port)!), `${key} ${port}`).toBe(onDevice);
            expect(current.has(port), `${key} ${port}`).toBe(false);
        }
        if (names === "1.13") expect([...renamed.keys()].some((port) => port.endsWith("-0"))).toBe(false);
    }
});
