import { afterAll, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";
import { addFiles, circuit, copyOf, removeFolders } from "./terminal";

afterAll(removeFolders);

const savedConfig = async () => {
    const device = (await Fixtures.example("route-server"))["rs-01"]!;
    return `frr version 8.4.4\n${Platforms.get("frr").render(device)}`.replace(/<secret:\w+>/g, "lab-password").replaceAll("\n", "\r\n");
};

test("diff --file compares a device with a saved config (the AS of Cloudflare), without a connection", async () => {
    const config = await savedConfig();
    const diff = (file: string) =>
        circuit(
            copyOf("route-server", {
                "saved.txt": config,
                "other.txt": config.replace("remote-as 13335", "remote-as 64511"),
            }),
            ["diff", "rs-01", "--file", file]
        );

    const same = await diff("saved.txt");
    expect(same.exitCode).toBe(0);

    const other = await diff("other.txt");
    expect(other.output).toContain("+ neighbor 203.0.113.11 remote-as 13335");
    expect(other.output).not.toContain("lab-password");
    expect(other.exitCode).toBe(1);

    expect((await diff("missing.txt")).output).toContain("There is no file missing.txt.");
});

test("diff --file is only for an adapter of the project", async () => {
    const project = copyOf("single-site", { "saved.txt": "" });
    const [name] = Object.keys(await Fixtures.example("single-site"));
    const { output, exitCode } = await circuit(project, ["diff", name!, "--file", "saved.txt"]);
    expect(output).toContain("`--file` is only for a device with an adapter of the project");
    expect(exitCode).toBe(1);
});

test("share-adapter writes the text of an issue, and does not send it", async () => {
    const project = copyOf("route-server");
    const { output, exitCode } = await circuit(project, ["share-adapter", "frr"]);
    const text = readFileSync(join(project, ".circuit/cache/share/frr.md"), "utf8");

    expect(exitCode).toBe(0);
    expect(output).toContain("Circuit wrote the text of an issue in .circuit/cache/share/frr.md. Circuit did not send it.");
    expect(output).toContain("https://github.com/takodotid/circuit/issues/new?title=Add%20FRRouting%208.4");
    expect(text).toStartWith("This is an adapter for FRRouting 8.4, from a project that uses it.\n\n## Models\n\n- Linux server\n");
    expect(text).toContain('"route_server_clients?": [');
    for (const file of ["bgp", "index", "policies"]) expect(text).toContain(`### adapters/frr/${file}.ts\n\n\`\`\`ts\n`);
    expect(text).not.toContain("members/");
});

test("share-adapter tells you if the text is too long, and if it cannot find the adapter", async () => {
    const long = copyOf("route-server", { "adapters/frr/long.ts": `// ${"a".repeat(70_000)}\n` });
    expect((await circuit(long, ["share-adapter", "frr"])).output).toContain("The text is too long for one issue.");
    expect((await circuit(copyOf("route-server"), ["share-adapter", "nxos"])).output).toContain(
        "The project has no adapter nxos. Its adapters are: frr"
    );
    expect((await circuit(copyOf("single-site"), ["share-adapter", "nxos"])).output).toContain("It has no adapters.");

    const project = copyOf("route-server");
    const index = readFileSync(join(project, "adapters/frr/index.ts"), "utf8");
    addFiles(project, {
        "lib/index.ts": index,
        "lib/bgp.ts": readFileSync(join(project, "adapters/frr/bgp.ts"), "utf8"),
        "lib/policies.ts": readFileSync(join(project, "adapters/frr/policies.ts"), "utf8"),
        "circuit.ts": readFileSync(join(project, "circuit.ts"), "utf8").replace("./adapters/frr", "./lib"),
    });
    rmSync(join(project, "adapters"), { recursive: true });
    expect((await circuit(project, ["share-adapter", "frr"])).output).toContain("Circuit reads an adapter from adapters/frr/.");
});
