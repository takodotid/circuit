import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Project, ProjectError } from "../../src/project";

type Case = { problem: string; files: Record<string, string>; lines: string[] };

const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-incorrect-projects-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const circuit = (settings = "", sites = 'home: { description: "Home" }') =>
    `export const as64500 = circuit({ asn: 64500, sites: { ${sites} }, ${settings} });\n`;
const router = (name: string, settings = "", site = "home") =>
    [
        'import { as64500 } from "../../circuit";',
        "",
        "export default as64500.device({",
        `    name: "${name}",`,
        `    site: "${site}",`,
        '    platform: "routeros",',
        '    model: "RB5009UG+S+",',
        '    connection: { host: "192.0.2.1", user: "admin" },',
        '    system: { users: { admin: { role: "admin", password: secret("ADMIN") } } },',
        `    ${settings}`,
        "});",
        "",
    ].join("\n");
const r1 = "sites/home/r1.ts";
const r2 = "sites/home/r2.ts";
const one = (settings: string, network = circuit()) => ({ "circuit.ts": network, [r1]: router("r1", settings) });
const two = (first: string, second: string, network = circuit()) => ({
    "circuit.ts": network,
    [r1]: router("r1", first),
    [r2]: router("r2", second),
});
const link = (device: string, port: string, more = "") =>
    `interfaces: { ethernet: { "rj45-2": { link: { device: "${device}", port: "${port}"${more} } } } },`;
const vlan = (settings: string) => `switching: { vlans: { guests: { ${settings} } } },`;
const forward = (rule: string) => `firewall: { filter: { forward: { rules: [{ ${rule} }] } } },`;

const cases: Case[] = [
    {
        problem: "that has no network",
        files: { "circuit.ts": "export const as64500 = {};\n" },
        lines: [
            "circuit.ts has no network. Write a network with its AS as the name: export const as64500 = circuit({ asn, sites, checks, integrations }).",
        ],
    },
    {
        problem: "with a model that Circuit does not have",
        files: {
            "circuit.ts": circuit(),
            [r1]: router("r1", 'interfaces: { ethernet: { "rj45-2": {} } },').replace("RB5009UG+S+", "RB5009UG+S"),
        },
        lines: [
            `${r1}:3: r1: Circuit has no routeros model RB5009UG+S. The nearest name is RB5009UG+S+. To add a model, write its ports in models.routeros of circuit.ts.`,
        ],
    },
    {
        problem: "with an incorrect model in circuit.ts",
        files: {
            "circuit.ts": circuit('models: { routeros: { RB760iGS: { ports: { rj45: 5 }, spelling: { rj45: "ether" } } } }'),
            [r1]: router("r1"),
        },
        lines: [
            "circuit.ts:1: models.routeros.RB760iGS.spelling.rj45: The name must have {n}, the number of the port. An example is `ether{n}`.",
        ],
    },
    {
        problem: "with a network that circuit.ts does not export",
        files: {
            "circuit.ts": `${circuit()}circuit({ asn: 64501, sites: {} });\n`,
            [r1]: router("r1"),
        },
        lines: [
            "circuit.ts:2: circuit.ts does not export this network. Export each network with its AS as the name: export const as64500 = circuit({ ... }).",
        ],
    },
    {
        problem: "with a secrets file that is not in the project",
        files: one("", circuit('secrets: { file: "../lab-secrets" }')),
        lines: [
            'circuit.ts:1: secrets.file must be a path in the project, such as ".circuit/lab-secrets". To use .circuit/secrets, remove secrets.',
        ],
    },
    {
        problem: "with NetBox and a device that has no role",
        files: one("", circuit('integrations: { netbox: { url: "https://netbox.example.net", api_token: secret("NETBOX") } }')),
        lines: [
            'sites/home/r1.ts:3: r1: NetBox must have a role for each device (integrations.netbox). Write role, such as role: "Edge router".',
        ],
    },
    {
        problem: "with unknown names in a management VDOM and in policy routing",
        files: one(
            'system: { users: { admin: { role: "admin", password: secret("ADMIN") } }, vdoms: { management: { name: "mgmt", interfaces: ["sfp-1"] } } }, routing: { policy_routing: [{ match: { in_interface: "sfp-2" }, routing_table: "isp" }] },'
        ),
        lines: [
            "r1: system.vdoms.management.interfaces: the device has no interface sfp-1.",
            "r1: routing.policy_routing[0].match.in_interface: the device has no interface sfp-2.",
            "r1: routing.policy_routing[0].routing_table: the device has no table isp.",
        ],
    },
    {
        problem: "with a file that has no device",
        files: { "circuit.ts": circuit(), [r1]: router("r1"), [r2]: "export {};\n" },
        lines: [
            "sites/home/r2.ts: this file has no device. Each .ts file in sites/, other than site.ts, is one device: export default as64500.device({ ... }), with the name of your network. Put the values that the devices of a site share in its site.ts.",
        ],
    },
    {
        problem: "with two devices in one file",
        files: {
            "circuit.ts": circuit(),
            [r1]: `${router("r1")}${router("r2")
                .replace(/^import.*$/m, "")
                .replace("export default ", "export const r2 = ")}`,
        },
        lines: ["sites/home/r1.ts: this file has 2 devices, r1, r2. Write one file for each device."],
    },
    {
        problem: "that has one hostname two times",
        files: { "circuit.ts": circuit(), [r1]: router("r1"), [r2]: router("r1") },
        lines: [
            "sites/home/r2.ts:3: r1 is in network as64500 two times, here and in sites/home/r1.ts:3. Give each device a different hostname.",
        ],
    },
    {
        problem: "with an incorrect site",
        files: { "circuit.ts": circuit(), [r1]: router("r1"), [r2]: router("r2", "", "hone") },
        lines: ["sites/home/r2.ts:3: r2: site hone is not a site of the network. The nearest name is home."],
    },
    {
        problem: "with a site that is not near a name",
        files: { "circuit.ts": circuit(), [r1]: router("r1"), [r2]: router("r2", "", "office-7") },
        lines: ["sites/home/r2.ts:3: r2: site office-7 is not a site of the network. The sites are home."],
    },
    {
        problem: "with a site that has no device",
        files: { "circuit.ts": circuit("", 'home: { description: "Home" }, office: { description: "Office" }'), [r1]: router("r1") },
        lines: ["sites.office: no device is at this site. Remove the site, or add a device."],
    },
    {
        problem: "without an AS for BGP",
        files: one("routing: { bgp: {} },", 'export const as64500 = circuit({ sites: { home: { description: "Home" } } });\n'),
        lines: ["sites/home/r1.ts:3: r1: routing.bgp has no asn, and circuit.ts has no asn. Write asn in one of the two files."],
    },
    {
        problem: "with an unknown check",
        files: one("", circuit("checks: { same_vlan_id: true, everything: true }")),
        lines: [
            "checks.same_vlan_id: Circuit has no check with this name. The nearest name is same_vlan_ids. A check that you write is a function.",
            "checks.everything: Circuit has no check with this name. A check that you write is a function.",
        ],
    },
    {
        problem: "with a check that stops",
        files: one("", circuit('checks: { spares: () => { throw new Error("no list of spares"); } }')),
        lines: ["checks.spares: the check stopped: no list of spares"],
    },
    {
        problem: "with an unknown device in a check",
        files: one("", circuit('checks: { untrusted_vlans: { filtering_devices: ["fw-01"], mixed_links: [["r1", "sw-01"]] } }')),
        lines: [
            "checks.untrusted_vlans.filtering_devices: the network has no device fw-01. The devices are r1.",
            "checks.untrusted_vlans.mixed_links: the network has no device sw-01. The devices are r1.",
        ],
    },
    {
        problem: "with an untrusted VLAN that no check reads",
        files: two(vlan("id: 20, untrusted: true"), vlan("id: 20")),
        lines: [
            "sites/home/r1.ts:10: VLAN guests has untrusted: true (r1), but only the check untrusted_vlans reads it. Enable this check in circuit.ts, or remove untrusted.",
            "VLAN guests is untrusted on r1 but not on r2 (sites/home/r2.ts:10). Write untrusted: true on each device that has the VLAN.",
        ],
    },
    {
        problem: "with two IDs for one VLAN",
        files: two(vlan("id: 20"), vlan("id: 30"), circuit("checks: { same_vlan_ids: true }")),
        lines: [
            "VLAN guests has 2 IDs: 20 on r1 (sites/home/r1.ts:10) and 30 on r2 (sites/home/r2.ts:10). Give the VLAN one ID in the network (check same_vlan_ids).",
        ],
    },
    {
        problem: "with an unknown field",
        files: one('routing: { router_ids: "10.255.0.1" },'),
        lines: ["sites/home/r1.ts:10: r1: routing.router_ids: Circuit has no field with this name. The nearest name is router_id."],
    },
    {
        problem: "with a rule that has no action",
        files: one(forward('description: "Web", if: { protocol: "tcp" }')),
        lines: [
            "sites/home/r1.ts:10: r1: firewall.filter.forward.rules[0].then: a filter rule must have then. It can be accept, drop, reject.",
        ],
    },
    {
        problem: "with a rule that has an unknown action",
        files: one(forward('description: "Web", if: { protocol: "tcp" }, then: "acept"')),
        lines: [
            'sites/home/r1.ts:10: r1: firewall.filter.forward.rules[0].then: then cannot be "acept" in a filter rule. The nearest value is accept.',
        ],
    },
    {
        problem: "with an ACL rule that has no action, and one that has an unknown action",
        files: one('switching: { acls: { guests: [{ if: { protocol: "tcp" } }, { if: { protocol: "udp" }, then: "dorp" }] } },'),
        lines: [
            "sites/home/r1.ts:10: r1: switching.acls.guests[0].then: an acl rule must have then. It can be accept, drop.",
            'sites/home/r1.ts:10: r1: switching.acls.guests[1].then: then cannot be "dorp" in an acl rule. The nearest value is drop.',
        ],
    },
    {
        problem: "with an interface and an interface set in one rule",
        files: one(
            `interfaces: { ethernet: { "rj45-2": {} } }, firewall: { interface_sets: { lan: ["rj45-2"] }, filter: { forward: { rules: [{ if: { in_interface: "rj45-2", in_interface_set: "lan" }, then: "accept" }] } } },`
        ),
        lines: ["r1: firewall.filter.forward.rules[0].if: in_interface and in_interface_set are together. Remove one of them."],
    },
    {
        problem: "with one name for two interfaces",
        files: one(
            'interfaces: { loopback: { home: { addresses: ["10.255.0.1/32"] } }, vlan_interface: { home: { vlan: "home" } } }, switching: { vlans: { home: { id: 10 } } },'
        ),
        lines: ["r1: interface home is in interfaces.vlan_interface and interfaces.loopback. Give each interface a different name."],
    },
    {
        problem: "with a port that the model does not have",
        files: one('interfaces: { ethernet: { "rj45-99": {} } },'),
        lines: ["sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-99: RB5009UG+S+ has no port rj45-99."],
    },
    {
        problem: "with a link to an unknown device",
        files: one(link("r9", "rj45-2")),
        lines: ["sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.link: the network has no device r9."],
    },
    {
        problem: "with a link to an unknown port",
        files: two(link("r2", "rj45-8"), ""),
        lines: ["sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.link: r2 has no port rj45-8."],
    },
    {
        problem: "with a link in one direction",
        files: two(link("r2", "rj45-2"), 'interfaces: { ethernet: { "rj45-2": {} } },'),
        lines: [
            "sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.link: r2 rj45-2 has no link to r1 rj45-2. Write a link there, or correct this link.",
        ],
    },
    {
        problem: "with a link to external equipment that is a device of the project",
        files: two('interfaces: { ethernet: { "rj45-2": { link: { outside: "r2" } } } },', ""),
        lines: [
            'sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.link.outside: r2 is a device of the network. Write link: { device: "r2", port } with its port.',
        ],
    },
    {
        problem: "with a link to external equipment without a name",
        files: one('interfaces: { ethernet: { "rj45-2": { link: { outside: "" } } } },'),
        lines: [
            'sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.link.outside: the name must not be empty. Write the name of the equipment, such as "Example ISP".',
        ],
    },
    {
        problem: "with a link to a device and to external equipment",
        files: one(link("r9", "rj45-2", ', outside: "Example ISP"')),
        lines: [
            "sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.link.outside: the link also has a device. If the far end is a device of the project, remove this field.",
        ],
    },
    {
        problem: "with a link that has two values of through",
        files: two(link("r2", "rj45-2", ', through: "patch 1"'), link("r1", "rj45-2")),
        lines: [
            "sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.link: the two ends have different values of through. Write the same value at the two ends.",
            "sites/home/r2.ts:10: r2: interfaces.ethernet.rj45-2.link: the two ends have different values of through. Write the same value at the two ends.",
        ],
    },
    {
        problem: "with a part for an unknown device",
        files: {
            "circuit.ts": circuit(),
            "lib/tenants.ts": 'export const tenants = merge([{ parts: { r9: part("device", { system: { timezone: "UTC" } }) } }]);\n',
            [r1]: router("r1", "include: [tenants.parts],").replace("import", 'import { tenants } from "../../lib/tenants";\nimport'),
        },
        lines: ["lib/tenants.ts:1: this source has a part for r9, which is not a device of the network. The devices are r1."],
    },
    {
        problem: "with a part for a list that no device has",
        files: {
            "circuit.ts": circuit(),
            [r1]: router("r1", "").replace(
                "export",
                'export const web = part("filter", [{ description: "Web", if: { protocol: "tcp" }, then: "accept" }]);\nexport'
            ),
        },
        lines: [
            'sites/home/r1.ts:3: no device has 1 of the rules that part makes here: "Web". Put them in the correct position of the ordered list with merge.',
        ],
    },
];

const linesOf = async (index: number, files: Record<string, string>) => {
    const project = join(folder, String(index));
    mkdirSync(project);
    for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(project, name)), { recursive: true });
        writeFileSync(join(project, name), text);
    }
    return Project.read(project).then(
        () => [],
        (error: unknown) => (error instanceof ProjectError ? error.lines : [String(error)])
    );
};

test("the error for a folder without circuit.ts tells the command that starts a project", async () => {
    expect(await linesOf(cases.length, {})).toEqual([
        `${join(folder, String(cases.length))} has no circuit.ts. Start a project with the command circuit new, or give the folder of the project.`,
    ]);
});

test.each(cases.map((one, index) => ({ ...one, index })))(
    "Circuit rejects a project $problem, and tells the correction",
    async ({ index, files, lines }) => {
        expect(await linesOf(index, files)).toEqual(lines);
    }
);

test("a description that gives a port without a link is a warning, and a link, a different port, or an unknown name is not", async () => {
    const ports = (ethernet: string) => `interfaces: { ethernet: { ${ethernet} } },`;
    const project = join(folder, "described");
    const files = two(
        ports(
            '"rj45-2": { description: "r2 ether3" }, "rj45-4": { description: "r2 ether5, a spare" }, "rj45-6": { description: "r9 ether3" }'
        ),
        ports('"rj45-3": { description: "r1 rj45-2." }')
    );
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(project, path)), { recursive: true });
        writeFileSync(join(project, path), text);
    }

    expect((await Project.read(project)).warnings.map(({ message }) => message)).toEqual([
        'sites/home/r1.ts:10: r1: interfaces.ethernet.rj45-2.description is "r2 ether3", but the port has no link. Write link: { device: "r2", port: "rj45-3" } there, and a link to r1 rj45-2 at the far end.',
        'sites/home/r2.ts:10: r2: interfaces.ethernet.rj45-3.description is "r1 rj45-2.", but the port has no link. Write link: { device: "r1", port: "rj45-2" } there, and a link to r2 rj45-3 at the far end.',
    ]);
});
