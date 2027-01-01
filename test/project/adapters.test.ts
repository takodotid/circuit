import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Checks } from "../../src/checks";
import { Platforms } from "../../src/platforms";
import { Project, ProjectError } from "../../src/project";
import { Fixtures } from "../fixtures";

const ADAPTER = "adapters/frr/index.ts";
const DEVICE = "sites/ix-1/rs-01.ts";
const example = join(import.meta.dir, "..", "..", "examples", "route-server");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "circuit-adapters-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Change = readonly [from: string, to: string];
const READ = `read: 'vtysh -c "show running-config"',`;
let copies = 0;

/** A copy of the example, because Bun keeps each file that it imports. */
function copy(changes: Readonly<Record<string, readonly Change[]>>): string {
    const folder = join(scratch, String(copies++));
    cpSync(example, folder, { recursive: true });
    for (const [file, edits] of Object.entries(changes)) {
        const path = join(folder, file);
        let text = readFileSync(path, "utf8");
        for (const [from, to] of edits) {
            if (!text.includes(from)) throw new Error(`${file} does not have this text: ${from}`);
            text = text.replace(from, () => to);
        }
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
    }
    return folder;
}

async function problems(changes: Readonly<Record<string, readonly Change[]>>): Promise<readonly string[]> {
    try {
        await Project.read(copy(changes));
        return [];
    } catch (error) {
        if (error instanceof ProjectError) return error.lines;
        throw error;
    }
}

const inAdapter = (from: string, to: string) => problems({ [ADAPTER]: [[from, to]] });
const inKeys = (type: string) => inAdapter('"route_server_clients?": ["string"]', `"route_server_clients?": ["string"], ${type}`);

describe("circuit() shows a problem in an adapter", () => {
    test.each<[problem: string, from: string, to: string, line: string]>([
        ["a name that Circuit has", 'name: "frr"', 'name: "eos"', "adapters.eos.name: Circuit has this platform. Write a different name."],
        [
            "the name of a field",
            'name: "frr"',
            'name: "system"',
            "adapters.system.name: A device has a field with this name. Write a different name.",
        ],
        ["an incorrect name", 'name: "frr"', 'name: "FRR"', "adapters.FRR.name: Use lowercase letters, numbers, and -, such as nxos."],
        ["a missing field", READ, "", "adapters.frr.read: Write a text."],
        [
            "an unknown field",
            READ,
            `${READ} raed: 1,`,
            "adapters.frr.raed: An adapter has no field with this name. The nearest name is read.",
        ],
        [
            "a pattern that keeps its position",
            "command not found)/m",
            "command not found)/gm",
            "adapters.frr.cli.refused: Write a pattern, such as /^% /m, without the flags g and y.",
        ],
        [
            "a prompt in the middle of the output",
            ":\\S*\\$ )$/m",
            ":\\S*\\$ )/m",
            "adapters.frr.cli.prompt: Write $ at the end of the pattern, such as /# $/.",
        ],
        [
            "a console without a field",
            "password: /Password: $/, logout",
            "logout",
            "adapters.frr.cli.console.password: Write a pattern, such as /^% /m, without the flags g and y.",
        ],
        [
            "a question for a password in the middle of the output",
            "cli: {",
            'cli: { enable: { command: "enable", password: /Password: / },',
            "adapters.frr.cli.enable.password: Write $ at the end of the pattern, such as /Password: $/.",
        ],
        [
            "a pattern that agrees with a part of a command",
            '+"$/',
            "+/",
            "adapters.frr.cli.read_only: Write ^ at the start of the pattern and $ at its end, and do not use the flag m. Then it agrees with the full command.",
        ],
        ["an apply without a field", 'leave: ["end", "exit"],', "", "adapters.frr.apply.leave: Write a list of commands."],
        [
            "an apply with an unknown field",
            "apply: {",
            "apply: { exit: [],",
            "adapters.frr.apply.exit: An adapter has no field with this name. The permitted names are enter, leave, save, rollback.",
        ],
        ["a rollback that cannot stop", "disarm: [", "// disarm: [", "adapters.frr.apply.rollback.disarm: Write a list of commands."],
        [
            "a model without port names",
            'spelling: { "10g": "enp1s0f{n-1}" }',
            "spelling: {}",
            "adapters.frr.models.Linux server.ports.10g: spelling does not have this class. Write the port name of the platform there.",
        ],
    ])("%s", async (_, from, to, line) => {
        expect(await inAdapter(from, to)).toEqual([expect.stringMatching(/^circuit\.ts:\d+: /)]);
        expect((await inAdapter(from, to))[0]).toEndWith(`: ${line}`);
    });

    test.each<[problem: string, type: string, line: string]>([
        ["an unknown type", '"area?": "integer"', 'adapters.frr.keys.area?: "integer" is not a type of a key.'],
        [
            "a list with two types",
            '"area?": ["string", "number"]',
            'adapters.frr.keys.area?: A list has one type for all its items, such as ["string"].',
        ],
        [
            "a map with `*` and a key",
            '"area?": { "*": "number", id: "number" }',
            "adapters.frr.keys.area?.*: A map with `*` cannot have other keys.",
        ],
        ["a key with capital letters", '"areaId?": "number"', "adapters.frr.keys.areaId?: Write the name of a key with lowercase letters"],
        [
            "a key that is there two times",
            '"area?": "number", area: "number"',
            "adapters.frr.keys.area: The map also has area?. Remove one of the two.",
        ],
        ["a type that is a number", '"area?": 1', "adapters.frr.keys.area?: Write"],
    ])("in the type of a key: %s", async (_, type, line) => {
        expect(await inKeys(type)).toEqual([expect.stringContaining(line)]);
    });

    test("keys that are not a map", async () => {
        const [first] = await problems({
            [ADAPTER]: [
                ["keys: {", "keys: [{"],
                ['informational" },\n    },', 'informational" },\n    }],'],
            ],
        });
        expect(first).toContain('adapters.frr.keys: Write a map of keys with their types, such as { "vpc?": { domain: "number" } }.');
    });

    test("adapters that are not a list, and an item that is not an adapter", async () => {
        const list = (text: string) => problems({ "circuit.ts": [["adapters: [frr]", text]] });
        expect(await list("adapters: frr")).toEqual([expect.stringContaining("adapters: Write a list, such as [nxos].")]);
        expect(await list('adapters: ["frr"]')).toEqual([
            expect.stringContaining("adapters.0: Write the result of adapter(), such as nxos."),
        ]);
    });

    test("two different adapters with one name", async () => {
        const found = await problems({ "circuit.ts": [["adapters: [frr]", "adapters: [frr, { ...frr }]"]] });
        expect(found).toEqual([expect.stringContaining("adapters.frr.name: A different adapter of this project has this name.")]);
    });
});

describe("circuit validate shows a problem in the keys of an adapter", () => {
    test.each<[problem: string, from: string, to: string, line: string]>([
        ["an unknown key", "log: {", "lgo: {", "frr.lgo: Circuit has no field with this name. The nearest name is log."],
        [
            "a choice that is not there",
            '"informational"',
            '"debug"',
            'frr.log.level: The value cannot be "debug". It can be errors, warnings, notifications, informational.',
        ],
        ["a missing key", '{ level: "informational" }', "{}", "frr.log: The key level is mandatory. Write it."],
        ["a value in the position of a map", '{ level: "informational" }', "true", "frr.log: Write a map, and not true."],
        ["an unknown model", '"Linux server"', '"Linux servr"', "To add a model, write its ports in models of the adapter frr."],
        ["the keys on a different platform", 'platform: "frr"', 'platform: "routeros"', "frr: Circuit has no field with this name."],
    ])("%s", async (_, from, to, line) => {
        const found = await problems({ [DEVICE]: [[from, to]] });
        expect(found.filter((each) => each.includes(line))).toEqual([expect.stringMatching(/^sites\/ix-1\/rs-01\.ts:\d+: rs-01: /)]);
    });

    test("an incorrect type in a part of a different file", async () => {
        const found = await problems({ "members/cloudflare.ts": [['clients: ["cloudflare"]', "clients: [1]"]] });
        expect(found).toEqual([
            expect.stringMatching(/^members\/cloudflare\.ts:\d+: .*frr\.route_server_clients\[0\]: Write a string, and not 1\./),
        ]);
    });

    test("a mandatory key, a map with names, and a secret in plain text", async () => {
        const keys = (device: string) =>
            problems({
                [ADAPTER]: [
                    [
                        '"route_server_clients?"',
                        'area: "number", "peers?": { "*": "number" }, "key?": "secret", "names?": ["string"], "route_server_clients?"',
                    ],
                ],
                [DEVICE]: [["frr: {", `frr: { ${device}`]],
            });
        expect(await keys("")).toEqual([expect.stringContaining("frr: The key area is mandatory. Write it.")]);
        expect(await keys('area: 1, peers: { a: 1 }, key: secret("KEY"),')).toEqual([]);
        expect(await keys('area: 1, peers: { a: "1" },')).toEqual([expect.stringContaining('frr.peers.a: Write a number, and not "1".')]);
        expect(await keys('area: 1, names: "a",')).toEqual([expect.stringContaining('frr.names: Write a list, and not "a".')]);
        expect(await keys('area: 1, key: "text",')).toEqual([expect.stringContaining("frr.key")]);
        expect(await keys("area: 1, key: {},")).toEqual([expect.stringContaining('frr.key: Write secret("NAME") or secretFile("path").')]);
    });
});

test("the adapters of a project are not there for the next project", async () => {
    await Project.read(copy({}));
    expect(Platforms.find("frr")?.os.name).toBe("FRRouting 8.4");

    await Fixtures.example("single-site");
    expect(Platforms.find("frr")).toBeUndefined();
});

describe("circuit validate runs render, and shows", () => {
    const findings = async (changes: Readonly<Record<string, readonly Change[]>>) => {
        const [network] = (await Project.read(copy(changes))).networks;
        return Checks.run(Object.values(network!.devices), undefined).map(({ message }) => message);
    };

    test("each field that render does not read", async () => {
        const found = await findings({
            [DEVICE]: [
                ['addresses: ["203.0.113.1/24"]', 'addresses: ["203.0.113.1/24"], mtu: 9000'],
                ["bgp: {},", "bgp: { aggregates: [{ prefix: presets.default_routes.ipv4 }] },"],
            ],
        });
        expect(found).toEqual(["frr cannot use interfaces.ethernet.10g-1.mtu", "frr cannot use routing.bgp.aggregates[0].prefix"]);
    });

    test("the error of render", async () => {
        const changes = { [ADAPTER]: [["return [\n", 'throw new Error("FRR needs a router ID");\n        return [\n']] } as const;
        expect(await findings(changes)).toEqual(["the adapter frr: render stopped: FRR needs a router ID"]);
    });

    test("a result of render that is not text", async () => {
        expect(await findings({ [ADAPTER]: [['].join("\\n");', "] as never;"]] })).toEqual([
            "the adapter frr: render stopped: render must give the config as text. Join its lines with a line break.",
        ]);
    });

    test("a secret that no pattern finds", async () => {
        const found = await findings({ [ADAPTER]: [["secrets: [/^neighbor \\S+ password /]", "secrets: []"]] });
        expect(found).toHaveLength(2);
        expect(found[0]).toContain(
            "no pattern in secrets finds the secret of this line: neighbor 203.0.113.11 password <secret:CLOUDFLARE_BGP_PASSWORD>."
        );
    });
});
