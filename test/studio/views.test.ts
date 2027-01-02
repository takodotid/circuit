import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { StudioData } from "../../src/studio/types";
import { BrowserCode } from "../browser-code";
import type { Node } from "../browser-code";

const components = "src/studio/app/src/components";
const page = globalThis as { matchMedia?: unknown };
const matchMediaBefore = page.matchMedia;
const warnings = spyOn(console, "warn");

beforeAll(() => {
    warnings.mockImplementation(() => {});
    page.matchMedia = () => ({ matches: false });
});
afterAll(() => {
    warnings.mockRestore();
    if (matchMediaBefore) page.matchMedia = matchMediaBefore;
    else delete page.matchMedia;
});

const EMPTY = {
    devices: [],
    sessions: [],
    cables: [],
    addresses: [],
    findings: [],
    rendered: {},
    ports: {},
    portNamesOnDevice: {},
    files: {},
};
const project = (more: object) => ({ ...EMPTY, graph: { nodes: [], edges: [] }, ...more }) as unknown as StudioData;
const cells = (drawn: Node) =>
    drawn.all("tr").map((row) => row.children.filter(({ tag }) => ["td", "th"].includes(tag)).map((cell) => cell.content));

describe("the table of settings", () => {
    const draw = (value: unknown) => BrowserCode.render(`${components}/SettingsTable.vue`, { value });

    test("items with fields are the rows of one table, with a column for each field", async () => {
        const drawn = await draw({ vlans: { users: { id: 10 }, servers: { id: 20, description: "Servers" } } });
        expect(cells(drawn).slice(1)).toEqual([
            ["Name", "id", "description"],
            ["users", "10", ""],
            ["servers", "20", "Servers"],
        ]);
    });

    test("a list of rules is a table with numbers", async () => {
        const drawn = await draw({ rules: [{ then: "accept" }, { then: "drop" }] });
        expect(cells(drawn).slice(1)).toEqual([
            ["#", "then"],
            ["1", "accept"],
            ["2", "drop"],
        ]);
    });

    test("a secret shows only its name", async () => {
        const drawn = await draw({ password: { secret: "EDGE_01_PASSWORD" } });
        expect(drawn.content).toContain('secret("EDGE_01_PASSWORD")');
    });
});

test("the diff shows the number of changed lines, and the number of other lines", async () => {
    const lines = Array.from({ length: 9 }, (_, index) => `line ${index}`);
    const drawn = await BrowserCode.render(`${components}/LineDiff.vue`, {
        before: lines.join("\n"),
        after: lines.with(0, "new").join("\n"),
    });
    expect(drawn.content).toContain("2 changed lines.");
    expect(drawn.content).toContain("5 unchanged lines");
});

test("a VLAN shows its gateways and its ports, and the ports of a LAG count as one port", async () => {
    const device = {
        name: "tor-01",
        switching: { vlans: { users: { id: 10 } } },
        interfaces: {
            vlan_interface: { "vlan-10": { vlan: "users", addresses: ["192.0.2.1/24"] } },
            ethernet: { "sfp-1": { in_lag: "core" }, "sfp-2": { in_lag: "core" }, "sfp-3": { access_vlan: "users" } },
            lag: { core: { trunk_vlans: ["users"] } },
        },
    };
    const drawn = await BrowserCode.render(`${components}/VlansView.vue`, { data: project({ devices: [device] }) });
    expect(cells(drawn).at(-1)).toEqual(expect.arrayContaining(["tor-01 vlan-10 192.0.2.1/24", "tor-01: 1 access, 1 trunk"]));
});

test("an address that two interfaces have in one VRF is a duplicate", async () => {
    const row = (device: string, address: string, vrf?: string) => ({
        device,
        holder: "mgmt-1",
        address,
        prefix: "192.0.2.0/24",
        family: "ipv4",
        vrf,
    });
    const addresses = [row("a", "192.0.2.1/24"), row("b", "192.0.2.1/24"), row("c", "192.0.2.1/24", "mgmt"), row("d", "192.0.2.2/24")];
    const data = project({ addresses, addressSpace: { spaces: [], elsewhere: { segments: [], blocks: [] } } });
    const drawn = await BrowserCode.render(`${components}/AddressesView.vue`, { data });
    drawn
        .all("button")
        .find((button) => button.content === "All addresses")!
        .click();
    await Bun.sleep(0);
    expect(
        cells(drawn)
            .slice(1)
            .map((shown) => shown.at(-1))
    ).toEqual(["duplicate", "duplicate", "", ""]);
});

describe("the search", () => {
    const search = (query: string, more: object) => BrowserCode.render(`${components}/SearchView.vue`, { query, data: project(more) });

    test("the search finds names, values, and lines of the config, and a secret shows only its name", async () => {
        const device = { name: "edge-01", system: { users: { operator: { password: { secret: "EDGE_01_PASSWORD" } } } } };
        const more = { devices: [device], rendered: { "edge-01": "user operator\nuser operator role\n" } };
        const texts = cells(await search("operator", more)).map((row) => row.at(-1));
        expect(texts).toEqual(["Text", "operator", "user operator · user operator role"]);
        expect((await search("edge_01_password", more)).content).toContain('secret("EDGE_01_PASSWORD")');
        expect((await search("absent", more)).content).toContain("No matches.");
    });

    test("the search stops at 200 matches", async () => {
        const devices = Array.from({ length: 250 }, (_, index) => ({ name: `edge-${index}` }));
        const drawn = await search("edge", { devices });
        expect(drawn.content).toContain("The first 200 matches.");
        expect(cells(drawn)).toHaveLength(201);
    });
});
