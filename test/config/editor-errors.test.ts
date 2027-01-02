import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditorTypes } from "../../src/cli/editor-types";

type Case = { problem: string; source: string; error: string };

const circuit = (settings: string) => `export const net = circuit({ asn: 64500, ${settings} });\n`;
const device = (fields: string, network = "as64500") =>
    [
        `import { ${network} } from "../circuit";`,
        "",
        `export default ${network}.device({`,
        '    name: "sw-01",',
        `    ${fields}`,
        '    site: "site-a",',
        '    platform: "junos",',
        '    model: "QFX5100-48S-6Q",',
        '    connection: { host: "192.0.2.1", user: "circuit" },',
        '    system: { users: { circuit: { role: "admin", password: secret("PASSWORD") } } },',
        "});",
        "",
    ].join("\n");
const part = (type: string, value: string) => `export const rules = part("${type}", ${value});\n`;
const twoParts = (first: string, second: string) =>
    device(`include: [{ "sw-01": part("device", { ${first} }) }, { "sw-01": part("device", { ${second} }) }],`);

const NETWORKS = [
    'const sites = { "site-a": { description: "A" } } as const;',
    "export const as64500 = circuit({ asn: 64500, sites });",
    "export const as64501 = circuit({ asn: 64501, sites, communities: { blackhole: { code: 1 } } });",
    `export const as64503 = circuit({ asn: 64503, sites, models: { junos: { "EX4300-24T": { ports: { rj45: 24 }, spelling: { rj45: "ge-0/0/{n-1}" } } } } });`,
    "export const as64502 = circuit({ asn: 64502, sites, communities: { groups: { transit: { value: 1 } }, blackhole: { code: 1 } } });",
    "",
].join("\n");

const ADAPTER = [
    "export const nxos = adapter({",
    '    name: "nxos",',
    '    os: "Cisco NX-OS 9.3",',
    '    models: { "N9K-C9372PX-E": { ports: { sfp: 48 }, spelling: { sfp: "Ethernet1/{n}" } } },',
    '    keys: { "vpc?": { domain: "number", "role?": "primary|secondary", "peers?": ["string"], "key?": "secret" } },',
    '    cli: { prompt: /# $/, identify: { command: "show version", answer: /NXOS/ }, refused: /^% /m, read_only: /^show \\w+$/ },',
    '    read: "show running-config",',
    "    secrets: [],",
    "    plan: { known: [] },",
    "    render: (device) => `vpc domain ${device.nxos?.vpc?.domain}`,",
    "});",
    'export const as64504 = circuit({ asn: 64504, sites: { "site-a": { description: "A" } }, adapters: [nxos] });',
    'export const peers = { parts: { "sw-02": as64504.part("device", { nxos: { vpc: { peers: ["192.0.2.2"] } } }) } };',
    "export const sw02 = as64504.device({",
    '    name: "sw-02", include: [peers.parts], site: "site-a", platform: "nxos", model: "N9K-C9372PX-E",',
    '    connection: { host: "192.0.2.1", user: "circuit" },',
    '    system: { users: { circuit: { role: "admin", password: secret("PASSWORD") } } },',
    "    nxos: { vpc: { domain: 10 } },",
    "});",
    "",
].join("\n");
const adapted = (fields: string) =>
    device(fields, "as64504").replace("../circuit", "../adapter").replace('"junos"', '"nxos"').replace("QFX5100-48S-6Q", "N9K-C9372PX-E");

const cases: Case[] = [
    {
        problem: "a port that the model of an adapter does not have",
        source: adapted('interfaces: { ethernet: { "sfp-48": {}, "sfp-49": {} } },'),
        error: "sfp-49 is not a port of N9K-C9372PX-E",
    },
    {
        problem: "a model that the adapter does not have",
        source: adapted("").replace("N9K-C9372PX-E", "N9K-C9332PQ"),
        error: `'"N9K-C9332PQ"' is not assignable to type '"N9K-C9372PX-E"'`,
    },
    {
        problem: "a value with an incorrect type in a key of an adapter",
        source: adapted('nxos: { vpc: { domain: "10", role: "primary", peers: ["192.0.2.2"], key: secret("VPC") } },'),
        error: "Type 'string' is not assignable to type 'number'",
    },
    {
        problem: "a value that is not one of the choices of a key",
        source: adapted('nxos: { vpc: { domain: 10, role: "first" } },'),
        error: `'"first"' is not assignable to type '"primary" | "secondary"`,
    },
    {
        problem: "a mandatory key of an adapter that the device does not have",
        source: adapted("nxos: { vpc: {} },"),
        error: "Property 'domain' is missing",
    },
    {
        problem: "an unknown key of an adapter",
        source: adapted("nxos: { vpc: { domain: 10 }, vpn: {} },"),
        error: "'vpn' does not exist",
    },
    {
        problem: "an unknown key of an adapter in a part of the network",
        source: 'import { as64504 } from "../adapter";\nexport const rest = as64504.part("device", { nxos: { vpn: {} } });\n',
        error: "vpn is not a field of nxos.",
    },
    {
        problem: "an incorrect value of an adapter key in a part of the network",
        source: 'import { as64504 } from "../adapter";\nexport const rest = as64504.part("device", { nxos: { vpc: { domain: "10" } } });\n',
        error: "Type 'string' is not assignable to type 'never'",
    },
    {
        problem: "the keys of an adapter in a part without a network",
        source: part("device", "{ nxos: { vpc: { domain: 10 } } }"),
        error: "nxos is not a field of a device part.",
    },
    {
        problem: "the keys of an adapter on a different platform",
        source: device("nxos: { vpc: { domain: 10 } },", "as64504").replace("../circuit", "../adapter"),
        error: "'nxos' does not exist",
    },
    {
        problem: "a platform without an adapter",
        source: device("").replace('"junos"', '"nxos"'),
        error: `'"nxos"' is not assignable to type`,
    },
    {
        problem: "a site that the network does not have",
        source: device("").replace('"site-a"', '"site-b"'),
        error: `'"site-b"' is not assignable to type '"site-a"'`,
    },
    {
        problem: "a port that the model does not have",
        source: device('interfaces: { ethernet: { "sfp-1": {}, "sfp-49": {} } },'),
        error: "sfp-49 is not a port of QFX5100-48S-6Q",
    },
    {
        problem: "a port that a model of the project does not have",
        source: device('interfaces: { ethernet: { "rj45-24": {}, "rj45-25": {} } },', "as64503").replace("QFX5100-48S-6Q", "EX4300-24T"),
        error: "rj45-25 is not a port of EX4300-24T",
    },
    {
        problem: "a model that only a different network has",
        source: device("").replace("QFX5100-48S-6Q", "EX4300-24T"),
        error: `'"EX4300-24T"' is not assignable to type '"QFX5100-48S-6Q"'`,
    },
    {
        problem: "a VLAN that the device does not declare",
        source: device(
            'switching: { vlans: { mgmt: { id: 10 } } }, interfaces: { ethernet: { "sfp-1": { trunk_vlans: merge(["mgmt", "exchange"]) } } },'
        ),
        error: `'"exchange"' is not assignable to type 'ItemOrList<"mgmt">'`,
    },
    {
        problem: "an untrusted VLAN in a network without the check for it",
        source: device("switching: { vlans: { transit: { id: 10, untrusted: true } } },"),
        error: "permitted only if circuit.ts enables the check untrusted_vlans",
    },
    {
        problem: "the communities of a neighbor in a network without communities",
        source: device('routing: { bgp: { neighbors: { "192.0.2.2": { remote_as: 64510, communities: { groups: ["transit"] } } } } },'),
        error: "permitted only if circuit.ts has communities",
    },
    {
        problem: "a communities rule in a network without communities",
        source: device('routing: { policies: { import: [{ communities: "import" }] } },'),
        error: "permitted only if circuit.ts has communities",
    },
    {
        problem: "a group of a neighbor in a network without groups",
        source: device(
            'routing: { bgp: { neighbors: { "192.0.2.2": { remote_as: 64510, communities: { groups: ["transit"] } } } } },',
            "as64501"
        ),
        error: "write communities.groups in circuit.ts",
    },
    {
        problem: "a group of a neighbor that the network does not have",
        source: device(
            'routing: { bgp: { neighbors: { "192.0.2.2": { remote_as: 64510, communities: { groups: ["peer"] } } } } },',
            "as64502"
        ),
        error: `'"peer"' is not assignable to type '"transit"'`,
    },
    {
        problem: "a request that the network does not have",
        source: device('routing: { policies: { import: [{ communities: "import", accept_requests: ["prepend"] }] } },', "as64502"),
        error: `'"prepend"' is not assignable to type '"blackhole"'`,
    },
    {
        problem: "an unknown field in a merged route policy rule",
        source: device('routing: { policies: { export: merge([{ then: "accept" }, { set: { med: 1 }, thn: "accept" }]) } },'),
        error: "thn is not a field of a route policy rule. The nearest name is then.",
    },
    {
        problem: "an unknown field in a merged static route",
        source: device('routing: { static_routes: merge([{ prefix: "0.0.0.0/0", nexthop: "192.0.2.1" }]) },'),
        error: "nexthop is not a field of an item of this list. The nearest name is next_hop.",
    },
    {
        problem: "one field with two values in the parts of a device",
        source: twoParts('interfaces: { ethernet: { "sfp-1": { mtu: 9000 } } }', 'interfaces: { ethernet: { "sfp-1": { mtu: 1500 } } }'),
        error: "interfaces.ethernet.sfp-1.mtu is written two times",
    },
    {
        problem: "one rule list in two parts of a device",
        source: twoParts(
            'routing: { policies: { export: [{ then: "accept" }] } }',
            'routing: { policies: { export: [{ then: "reject" }] } }'
        ),
        error: "routing.policies.export is a rule list written in two locations",
    },
    {
        problem: "one VLAN with two IDs in a merge of maps",
        source: "export const vlans = merge([{ mgmt: { id: 10 } }, { mgmt: { id: 20 } }]);\n",
        error: "mgmt.id is written two times",
    },
    {
        problem: "an unknown field in a device part",
        source: part("device", "{ swiching: { vlans: { mgmt: { id: 10 } } } }"),
        error: "swiching is not a field of a device part. The nearest name is switching.",
    },
    {
        problem: "an unknown field that is not near a correct name",
        source: part("device", "{ telemetry: { port: 57400 } }"),
        error: "telemetry is not a field of a device part.",
    },
    {
        problem: "an unknown condition in a filter part",
        source: part("filter", '[{ if: { protocl: "tcp" }, then: "accept" }]'),
        error: "protocl is not a field of if. The nearest name is protocol.",
    },
    {
        problem: "an unknown action in a filter part",
        source: part("filter", '[{ then: "acept" }]'),
        error: `'"acept"' is not assignable to type '"accept" | "drop" | "reject"'`,
    },
    {
        problem: "an unknown field in a filter part",
        source: part("filter", '[{ fastpath: true, then: "accept" }]'),
        error: "fastpath is not a field of a filter rule. The nearest name is fast_path.",
    },
    {
        problem: "an unknown field in a NAT part",
        source: part("nat", '[{ then: "snat", to_addres: "192.0.2.1" }]'),
        error: "to_addres is not a field of a nat rule. The nearest name is to_address.",
    },
    {
        problem: "an unknown field in an ACL part",
        source: part("acl", '[{ then: "accept", rat: "1M" }]'),
        error: "rat is not a field of an acl rule. The nearest name is rate.",
    },
    {
        problem: "an unknown field in a policy routing part",
        source: part("policy-routing", '[{ routing_tabel: "transit" }]'),
        error: "routing_tabel is not a field of a policy-routing rule. The nearest name is routing_table.",
    },
    {
        problem: "a second field in a call rule",
        source: part("policy", '[{ call: "common-sanity", description: "Sanity" }]'),
        error: "description is not a field of a call rule.",
    },
    {
        problem: "an unknown field in a communities import rule",
        source: part("policy", '[{ communities: "import", add_tag: true }]'),
        error: "add_tag is not a field of a communities import rule. The nearest name is add_tags.",
    },
    {
        problem: "an unknown field in a communities export rule",
        source: part("policy", '[{ communities: "export", keep_our: true }]'),
        error: "keep_our is not a field of a communities export rule. The nearest name is keep_ours.",
    },
    {
        problem: "an unknown option of the communities",
        source: circuit("sites: {}, communities: { learned_from_ass: { code: 1 } }"),
        error: "learned_from_ass is not an option of communities",
    },
    {
        problem: "a tag for a group in a network without groups",
        source: circuit("sites: {}, communities: { learned_from_group: { code: 1 } }"),
        error: "learned_from_group needs communities.groups",
    },
    {
        problem: "a request for a group in a network without groups",
        source: circuit("sites: {}, communities: { do_not_announce_to_group: { code: 1 } }"),
        error: "do_not_announce_to_group needs communities.groups",
    },
    {
        problem: "a tag for a site in a network without a site number",
        source: circuit('sites: { "site-a": { description: "A" } }, communities: { learned_at_site: { code: 1 } }'),
        error: "learned_at_site needs a site with a number, in sites",
    },
];

const folder = mkdtempSync(join(tmpdir(), "circuit-editor-errors-"));
const errors: string[][] = cases.map(() => []);

beforeAll(() => {
    mkdirSync(join(folder, "cases"));
    writeFileSync(join(folder, "circuit.ts"), NETWORKS);
    writeFileSync(join(folder, "adapter.ts"), ADAPTER);
    cases.forEach(({ source }, index) => writeFileSync(join(folder, "cases", `${index}.ts`), source));
    EditorTypes.write(folder);
    writeFileSync(join(folder, "tsconfig.json"), EditorTypes.TSCONFIG);

    const tsc = join(import.meta.dir, "..", "..", "node_modules", "typescript", "bin", "tsc");
    const run = spawnSync("bun", [tsc, "--noEmit", "--pretty", "false", "-p", folder], { encoding: "utf8" });
    expect(run.stdout.split("\n").filter((line) => /(circuit|adapter)\.ts\(/.test(line))).toEqual([]);
    for (const line of run.stdout.split("\n")) {
        const [, index, error] = /cases\/(\d+)\.ts\(\d+,\d+\): error TS\d+: (.*)$/.exec(line) ?? [];
        if (index && error) errors[Number(index)]!.push(error);
    }
}, 60_000);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test.each(cases.map((one, index) => ({ ...one, index })))("the editor shows one error for $problem", ({ index, error }) => {
    expect(errors[index]).toEqual([expect.stringContaining(error)]);
});
