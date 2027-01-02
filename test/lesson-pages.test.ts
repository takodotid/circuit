import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diff, edge, example, project, root, switches, trunkTo, validate } from "./lesson-projects";

const ACADEMY = join(root, "docs/academy");
const page = (name: string) => readFileSync(join(ACADEMY, `${name}.md`), "utf8");

const OUTPUT_OF_CIRCUIT = /^ {2}(?:error|warn) {2}|\.ts:\d+: |command\(s\) in|error\(s\)\.|^VLAN \w+ has \d IDs|^ {4}[+~-] /m;
const outputsIn = (text: string) =>
    [...text.matchAll(/^```\w*\n([\s\S]*?)^```$/gm)].map((match) => match[1]!).filter((block) => OUTPUT_OF_CIRCUIT.test(block));

const linesOf = (text: string) =>
    text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !/^(?:\$ circuit|warn )/.test(line));

type Change = [file: string, from: string, to: string];

function changed(name: string, ...changes: Change[]): string {
    const files: Record<string, string> = {};
    for (const [file, from, to] of changes) {
        const text = files[file] ?? example(`${name}/${file}`);
        if (!text.includes(from)) throw new Error(`examples/${name}/${file} does not have this text: ${from}`);
        files[file] = text.replace(from, to);
    }
    return project(files, name);
}

const home = (...changes: Change[]) => changed("single-site", ...changes);
const ROUTER = "sites/home/router.ts";
const SWITCH = "sites/home/switch.ts";

const router = (name: string, body: string) =>
    `import { as64500 } from "../../circuit";\nexport default as64500.device({ name: "${name}", site: "office", platform: "routeros", model: "CCR2216-1G-12XS-2XQ", connection: { host: "10.0.0.1", user: "operator" }, system: { users: { operator: { role: "admin", password: secret("PASSWORD") } } }, management: { allow: ["10.0.0.0/24"], ssh: {} },\n${body}\n});\n`;
const network = (checks: string) =>
    `export const as64500 = circuit({ asn: 64500, sites: { office: { description: "Office" } }, checks: { ${checks} } });\n`;
const routers = (first: string, second: string) =>
    project({
        "circuit.ts": network(""),
        "sites/office/edge-01.ts": router("edge-01", first),
        "sites/office/edge-02.ts": router("edge-02", second),
    });
const cable = (address: string, far: string, settings: string) =>
    `interfaces: { ethernet: { "qsfp-1": { description: "${far} qsfp28-1-1", addresses: ["${address}/31"], ${settings} link: { device: "${far}", port: "qsfp-1" } } } },`;
const session = (name: string, address: string, source: string) =>
    `interfaces: { loopback: { loopback: { description: "iBGP", addresses: ["${source}/32"] } }, ethernet: { "qsfp-1": { description: "Link", addresses: ["${source === "10.255.0.1" ? "192.0.2.96" : "192.0.2.97"}/31"] } } }, routing: { router_id: "${source}", static_routes: [{ prefix: "10.255.0.0/24", next_hop: "${source === "10.255.0.1" ? "192.0.2.97" : "192.0.2.96"}" }], policies: { all: [{ then: "accept" }] }, bgp: { neighbors: { "${name}": { address: "${address}", remote_as: 64500, local_address: "${source}", import_policy: "all", export_policy: "all" } } } },`;

const TUNNEL = `interfaces: {
    loopback: { loopback: { description: "Our own space", addresses: ["198.51.100.1/32"] } },
    ethernet: { "sfp-1": { description: "Transit", addresses: ["203.0.113.2/30"] } },
    gre: { terramix: { description: "Terramix", local_address: "198.51.100.1", remote_address: "203.0.113.200", addresses: ["203.0.113.253/30"] } },
},
routing: {
    static_routes: [{ prefix: presets.default_routes.ipv4, next_hop: "203.0.113.1" }],
    bgp: { neighbors: { terramix: { address: "203.0.113.254", remote_as: 274016, role: "customer", max_prefixes: 100, import_policy: "terramix-import", export_policy: "terramix-export" } } },
    policies: {
        "terramix-import": [{ then: "reject" }],
        "terramix-export": [{ description: "Our own space", if: { prefix: "198.51.100.0/24" }, then: "accept" }, { description: "Nothing else", then: "reject" }],
    },
},`;

const TERRAMIX_AND_ELEMECH = ["terramix]", "terramix, elemech]"] as const;
const ELEMECH_WITH_ONE_VLAN = `const vlans = literal({ "elemech-internet": { id: 1002, description: "Tenant elemech internet" } });
export const elemech = { parts: {
    "edge-01": part("device", { switching: { vlans }, interfaces: { ethernet: { "qsfp-1": { trunk_vlans: ["elemech-internet"] } }, vlan_interface: { "elemech-internet": { vlan: "elemech-internet", description: "Tenant elemech", addresses: ["198.51.100.17/29", "2001:db8:100:3::1/64"] } } } }),
    "tor-01": part("device", { switching: { vlans }, interfaces: { ethernet: { "qsfp-1": { trunk_vlans: ["elemech-internet"] }, "sfp-3": { description: "elemech server 1", access_vlan: "elemech-internet" } } } }),
} };\n`;
const tenants = (...list: [string, string]) =>
    project(
        {
            "tenants/elemech.ts": ELEMECH_WITH_ONE_VLAN,
            "tenants/index.ts": `import { elemech } from "./elemech";\n${example("colocation/tenants/index.ts").replace(...list)}`,
        },
        "colocation"
    );

const pages: Record<string, (() => Promise<string>)[]> = {
    "elementary/dhcp": [() => validate(home([ROUTER, '"192.168.20.200"', '"192.168.21.5"']))],
    "elementary/firewall": [
        () =>
            diff("router", home([ROUTER, 'forward: {\n                default_action: "drop",', "forward: {"]), project({}, "single-site")),
    ],
    "elementary/management": [
        () =>
            diff(
                "router",
                home([ROUTER, "users: {", 'users: { intern: { role: "admin", password: secret("INTERN_PASSWORD") },']),
                project({}, "single-site")
            ),
        () => diff("router", home(), project({}, "single-site"), true),
        () => validate(home([SWITCH, 'access_vlan: "guests"', 'access_vlan: "mgmt"'])),
        () => validate(home([ROUTER, "users: { operator", "users: { admin"])),
        () => diff("router", home(), home([ROUTER, ", ssh: {} }", " }"])),
    ],
    "elementary/trunks": [
        () =>
            validate(
                switches({
                    "switch-a": trunkTo("switch-b", '"home", "guests", "cameras"'),
                    "switch-b": trunkTo("switch-a", '"home", "cameras"'),
                })
            ),
    ],
    "elementary/vlans": [() => validate(home([SWITCH, 'access_vlan: "guests"', 'access_vlan: "guest"']))],
    "intermediate/project-edge-router": [
        () =>
            diff(
                "edge-01",
                edge((text) => text),
                edge((text) => text.replace("max_prefixes: 100_000", "max_prefixes: 150_000"))
            ),
    ],
    "practices/links": [() => validate(home([SWITCH, '["mgmt", "home", "guests"]', '["mgmt", "home"]']))],
    "practices/native-vlans": [
        () =>
            validate(
                home(
                    ["circuit.ts", "same_vlan_ids: true,", "same_vlan_ids: true, native_vlans_are_dead_ends: true,"],
                    [
                        "sites/home/site.ts",
                        "    vlans: {",
                        '    vlans: { internet: { id: 40, description: "Internet" }, iptv: { id: 50, description: "IPTV" },',
                    ],
                    [ROUTER, 'addresses: ["203.0.113.2/30"]', 'trunk_vlans: ["iptv"], native_vlan: "internet"'],
                    [ROUTER, '["mgmt", "home", "guests"]', '["mgmt", "home", "guests", "internet"]'],
                    [ROUTER, "vlan_interface: {", 'vlan_interface: { internet: { vlan: "internet", addresses: ["203.0.113.2/30"] },'],
                    [ROUTER, 'out_interface: "mgmt-1"', 'out_interface: "internet"'],
                    [ROUTER, 'out_interface: "mgmt-1"', 'out_interface: "internet"'],
                    [ROUTER, 'out_interface: "mgmt-1"', 'out_interface: "internet"'],
                    [SWITCH, '["mgmt", "home", "guests"]', '["mgmt", "home", "guests", "internet"]']
                )
            ),
    ],
    "practices/tunnel-sources": [
        () =>
            validate(
                project({
                    "circuit.ts": network("tunnels_outside_offered: true"),
                    "sites/office/edge-01.ts": router("edge-01", TUNNEL),
                })
            ),
    ],
    "practices/vlan-ids": [
        () => validate(home([SWITCH, "vlans: home.vlans,", 'vlans: { ...home.vlans, guests: { id: 31, description: "Guests" } },'])),
    ],
    "professional/choosing-hardware": [
        () => validate(edge((text) => text.replace('"sfp-1": {', '"sfp-13": {').replace('["sfp-1", "sfp-2"]', '["sfp-2"]'))),
        () => validate(routers(cable("192.0.2.96", "edge-02", 'speed: "40g",'), cable("192.0.2.97", "edge-01", 'speed: "100g",'))),
    ],
    "professional/ibgp-at-scale": [
        () => validate(routers(session("edge-02", "10.255.0.2", "10.255.0.1"), session("edge-01", "192.0.2.96", "10.255.0.2"))),
        () => validate(routers(cable("192.0.2.96", "edge-02", "mtu: 9000,"), cable("192.0.2.97", "edge-01", ""))),
    ],
    "professional/monitoring": [
        () =>
            validate(
                changed("colocation", [
                    "sites/dc-1/edge-01.ts",
                    'community: secret("SNMP_COMMUNITY")',
                    'users: { monitor: { auth: "sha256", auth_password: secret("AUTH"), privacy: "aes128", privacy_password: secret("PRIVACY") } }',
                ])
            ),
    ],
    "professional/project-colocation": [() => diff("tor-01", tenants(...TERRAMIX_AND_ELEMECH), tenants("terramix]", "elemech]"))],
    "professional/project-internet-exchange": [
        () =>
            diff(
                "ix-sw-01",
                project({}, "internet-exchange"),
                changed("internet-exchange", ["members/index.ts", "cloudflare, google]", "google]"])
            ),
    ],
};

test("each lesson that shows the output of Circuit has a test of that output", () => {
    const counts = [...new Bun.Glob("**/*.md").scanSync(ACADEMY)]
        .map((file): [string, number] => [file.replace(/\.md$/, ""), outputsIn(page(file.replace(/\.md$/, ""))).length])
        .filter(([, count]) => count > 0);
    expect(Object.fromEntries(counts)).toEqual(Object.fromEntries(Object.entries(pages).map(([name, outputs]) => [name, outputs.length])));
});

for (const [name, outputs] of Object.entries(pages)) {
    for (const [index, output] of outputs.entries()) {
        test(`${name}.md shows the output of Circuit (${index + 1})`, async () => {
            const shown = linesOf(outputsIn(page(name))[index]!);
            const actual = linesOf(await output());
            const withFooter = shown.some((line) => line.endsWith("error(s)."));
            const expected = withFooter ? actual : actual.filter((line) => !line.endsWith("error(s)."));

            if (name === "elementary/firewall") return expect(expected.join("\n")).toContain(shown.join("\n"));
            expect(shown).toEqual(expected);
        });
    }
}

test("project-edge-router.md shows the result for the site of the lesson", async () => {
    const otherSites = /^ {8}"(?:pop-2|pop-3|office-1)": \{[\s\S]*?^ {8}\},\n/gm;
    const folder = project({
        "circuit.ts": example("edge-router/circuit.ts").replaceAll(otherSites, ""),
        "sites/pop-1/edge-01.ts": example("edge-router/sites/pop-1/edge-01.ts"),
        "lib/checks.ts": example("edge-router/lib/checks.ts"),
    });
    const result = (await validate(folder)).split("\n").at(-1)!;
    expect(result).toStartWith("✔");
    expect(page("intermediate/project-edge-router")).toContain(`\`${result}\``);
});

test("project-colocation.md tells the number of commands that remove a tenant", async () => {
    const [before, after] = [tenants(...TERRAMIX_AND_ELEMECH), tenants("terramix]", "elemech]")];
    const [onRouter, onSwitch] = [await diff("edge-01", before, after), await diff("tor-01", before, after)].map(
        (plan) => /: (\d+) command/.exec(plan)![1]!
    );
    expect(page("professional/project-colocation")).toContain(`plans ${onRouter} commands for the router and ${onSwitch} for the switch`);
});
