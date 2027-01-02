import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Rename } from "../../src/cli/rename";
import { circuit, copyOf, removeFolders } from "./terminal";

let root = "";

function project(): string {
    root = mkdtempSync(join(tmpdir(), "circuit-rename-"));

    const files: Record<string, string> = {
        "circuit.ts":
            'export const as64500 = circuit({ asn: 64500, sites: { "site-a": {} }, checks: { untrusted_vlans: { filtering_devices: ["edge-01"] } } });\n',
        "sites/site-a/tor-01.ts":
            'import { as64500 } from "../../circuit";\n\nexport default as64500.device({\n    name: "tor-01",\n    interfaces: { ethernet: { "sfp-1": { description: "edge-01 sfp28-1", link: { device: "edge-01", port: "sfp28-1" } } } },\n});\n',
        "sites/site-a/edge-01.ts":
            'import { as64500 } from "../../circuit";\nimport { uplink } from "./tor-01";\n\nexport default as64500.device({\n    name: \'edge-01\',\n    interfaces: { ethernet: { "sfp28-1": { description: "tor-01 10GE1/0/1", link: { device: \'tor-01\', port: "sfp-1" } } } },\n});\n',
        "lib/ports.ts": 'export const ports = { [`tor-01`]: ["sfp-2"] };\n',
        "node_modules/other/index.ts": 'export const name = "tor-01";\n',
    };

    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
    }

    return root;
}

afterEach(() => rmSync(root, { recursive: true, force: true }));
afterAll(removeFolders);

const slashes = (path: string) => path.replaceAll("\\", "/");

test("each string that is only the name gets the new name, but not in `node_modules`", () => {
    const plan = Rename.plan(project(), "tor-01", "rack-a-01", { declaring: join("sites", "site-a", "tor-01.ts"), file: false });

    expect(plan.changes.map((change) => [slashes(change.file), change.line])).toEqual([
        ["lib/ports.ts", 1],
        ["sites/site-a/edge-01.ts", 6],
        ["sites/site-a/tor-01.ts", 4],
    ]);
    expect(plan.changes[1]!.after).toContain("link: { device: 'rack-a-01', port: \"sfp-1\" }");
    expect(plan.changes[1]!.after).toContain('description: "tor-01 10GE1/0/1"');
    expect(plan.moves).toEqual([]);

    expect(plan.mentions.map((mention) => [slashes(mention.file), mention.line])).toEqual([
        ["sites/site-a/edge-01.ts", 2],
        ["sites/site-a/edge-01.ts", 6],
    ]);
});

test.each(["circuit.ts", ".circuit/version"])("the rename does not change a project in the folder that has the file %s", (marker) => {
    const shop = join(project(), "customers", "shop");
    mkdirSync(join(shop, ".circuit"), { recursive: true });
    writeFileSync(join(shop, marker), "");
    writeFileSync(join(shop, "names.ts"), 'export const name = "tor-01";\n');

    const plan = Rename.plan(root, "tor-01", "rack-a-01", { declaring: join("sites", "site-a", "tor-01.ts"), file: false });
    expect([...plan.changes, ...plan.mentions].filter((line) => slashes(line.file).startsWith("customers/"))).toEqual([]);
});

test("the file of the device and the imports of that file can also get the new name", () => {
    const plan = Rename.plan(project(), "tor-01", "rack-a-01", { declaring: join("sites", "site-a", "tor-01.ts"), file: true });

    expect(plan.moves.map((move) => [slashes(move.from), slashes(move.to)])).toEqual([
        ["sites/site-a/tor-01.ts", "sites/site-a/rack-a-01.ts"],
    ]);

    Rename.apply(root, plan);

    expect(existsSync(join(root, "sites/site-a/tor-01.ts"))).toBe(false);
    expect(readFileSync(join(root, "sites/site-a/rack-a-01.ts"), "utf8")).toContain('name: "rack-a-01"');
    expect(readFileSync(join(root, "sites/site-a/edge-01.ts"), "utf8")).toContain('import { uplink } from "./rack-a-01";');
    expect(readFileSync(join(root, "node_modules/other/index.ts"), "utf8")).toBe('export const name = "tor-01";\n');
});

test("the rename stops if the project has a file with the new name", () => {
    project();
    writeFileSync(join(root, "sites/site-a/rack-a-01.ts"), "");

    expect(() => Rename.plan(root, "tor-01", "rack-a-01", { declaring: join("sites", "site-a", "tor-01.ts"), file: true })).toThrow(
        "The project has a file"
    );
});

const read = (folder: string, file: string) => readFileSync(join(folder, "sites", "home", file), "utf8");

test("`circuit rename` shows each changed line, and writes the files after you agree", async () => {
    const folder = copyOf("single-site");
    const answers = ["router", "edge 01", "switch", "edge-01", true, true];
    const { output, exitCode } = await circuit(folder, ["rename"], { answers });

    expect(output).toContain("edge 01 is not a hostname.");
    expect(output).toContain("The project has a device with the name switch. Give a different name.");
    expect(slashes(output)).toContain('sites/home/router.ts:5\n  - name: "router",\n  + name: "edge-01",\n');
    expect(slashes(output)).toContain("move sites/home/router.ts to sites/home/edge-01.ts\n");
    expect(output).toContain("These lines have router in other text. If they refer to the device, change them manually:\n");
    expect(slashes(output)).toContain('\n  sites/home/switch.ts:23  description: "router sfp28-1",\n');
    expect(output).toContain("✔ Circuit renamed router to edge-01 in the project.");
    expect(exitCode).toBe(0);

    expect(read(folder, "edge-01.ts")).toContain('name: "edge-01"');
    expect(read(folder, "switch.ts")).toContain('link: { device: "edge-01", port: "sfp-1" }');
    expect(existsSync(join(folder, "sites", "home", "router.ts"))).toBe(false);
});

test("`circuit rename` changes no file if you do not agree, or in a script without `--confirm`", async () => {
    const folder = copyOf("single-site");
    const before = read(folder, "router.ts");

    const declined = await circuit(folder, ["rename", "router", "edge-01", "--no-file"], { answers: [false] });
    expect(declined.output).toEndWith("? Rename router to edge-01?\nCircuit did not write the changes.\n");
    expect(declined.exitCode).toBe(0);
    expect(read(folder, "router.ts")).toBe(before);

    const script = copyOf("single-site");
    const stopped = await circuit(script, ["rename", "router", "edge-01"]);
    expect(stopped.output).toEndWith("Circuit did not write the changes. Without a terminal, add `--confirm`.\n");
    expect(stopped.exitCode).toBe(1);
    expect(read(script, "router.ts")).toBe(before);
});

test("in a script, `circuit rename` keeps the name of the file unless you give `--file`", async () => {
    const folder = copyOf("single-site");
    expect((await circuit(folder, ["rename", "router", "edge-01", "--confirm"])).exitCode).toBe(0);
    expect(read(folder, "router.ts")).toContain('name: "edge-01"');

    const moved = copyOf("single-site");
    expect((await circuit(moved, ["rename", "router", "edge-01", "--file", "--confirm"])).exitCode).toBe(0);
    expect(read(moved, "edge-01.ts")).toContain('name: "edge-01"');
});

test("`circuit rename` stops on an incorrect name, and on the name of a file in the project", async () => {
    const missing = await circuit(copyOf("single-site"), ["rename", "router"]);
    expect(missing.output).toContain("Give the new name of the device.");
    expect(missing.exitCode).toBe(1);

    const incorrect = await circuit(copyOf("single-site"), ["rename", "router", "edge/01"]);
    expect(incorrect.output).toContain("edge/01 is not a hostname.");
    expect(incorrect.exitCode).toBe(1);

    const site = await circuit(copyOf("single-site"), ["rename", "router", "site", "--file", "--confirm"]);
    expect(site.output).toContain("The project has a file ");
    expect(site.exitCode).toBe(1);
});
