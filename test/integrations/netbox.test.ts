import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyncCommand } from "../../src/cli/sync";
import { NetBox } from "../../src/integrations/netbox";
import type { SyncNetwork } from "../../src/integrations/sync";
import type { Device } from "../../src/model";
import { ProjectError, Project } from "../../src/project";
import type { ProjectNetwork } from "../../src/project";
import { Fixtures } from "../fixtures";

type Json = Record<string, any>;

class FakeNetBox {
    private static readonly REFERENCES: Record<string, string> = {
        device: "dcim/devices",
        site: "dcim/sites",
        manufacturer: "dcim/manufacturers",
        platform: "dcim/platforms",
        device_type: "dcim/device-types",
        vrf: "ipam/vrfs",
        lag: "dcim/interfaces",
        bridge: "dcim/interfaces",
        untagged_vlan: "ipam/vlans",
        vlan: "ipam/vlans",
        primary_ip4: "ipam/ip-addresses",
        primary_ip6: "ipam/ip-addresses",
        tagged_vlans: "ipam/vlans",
        tags: "extras/tags",
    };

    private static readonly CHOICES = new Set(["status", "mode", "type"]);

    readonly objects = new Map<string, Map<number, Json>>();
    readonly sent: { method: string; path: string; body?: Json }[] = [];
    readonly headers: string[] = [];
    private nextId = 1;

    add(path: string, object: Json): number {
        const id = this.nextId++;
        this.kind(path).set(id, { ...object, id });
        return id;
    }

    tagId(): number {
        return [...this.kind("extras/tags").values()].find((tag) => tag.slug === "circuit")!.id;
    }

    find(path: string, match: (object: Json) => boolean): Json | undefined {
        return [...this.kind(path).values()].find(match);
    }

    handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = new URL(String(input));
        if (url.host !== "netbox.example.com") throw new Error(`the test connected to ${url.host}`);

        const method = init?.method ?? "GET";
        const path = url.pathname.replace(/^\/api\//, "").replace(/\/$/, "");
        const body = init?.body ? (JSON.parse(init.body as string) as Json) : undefined;
        this.headers.push(String((init?.headers as Record<string, string>)?.Authorization));
        if (method !== "GET") this.sent.push({ method, path, ...(body ? { body } : {}) });

        const [kind, id] = /^(.+?)(?:\/(\d+))?$/.exec(path)!.slice(1) as [string, string | undefined];

        if (method === "GET") {
            const results = [...this.kind(kind).values()].map((object) => this.expand(kind, object, 2));
            return Response.json({ count: results.length, next: null, previous: null, results });
        }

        if (method === "POST") return Response.json(this.expand(kind, this.kind(kind).get(this.add(kind, body!))!, 2), { status: 201 });

        if (method === "PATCH") {
            const object = this.kind(kind).get(Number(id))!;
            Object.assign(object, body);
            return Response.json(this.expand(kind, object, 2));
        }

        if (!this.kind(kind).delete(Number(id))) return new Response("not found", { status: 404 });
        return new Response(null, { status: 204 });
    };

    private kind(path: string): Map<number, Json> {
        if (!this.objects.has(path)) this.objects.set(path, new Map());
        return this.objects.get(path)!;
    }

    private nested(path: string, id: unknown, depth: number): Json | null {
        const object = typeof id === "number" ? this.kind(path).get(id) : undefined;
        return object ? (depth > 0 ? this.expand(path, object, depth - 1) : { id: object.id }) : null;
    }

    private expand(path: string, object: Json, depth: number): Json {
        const out: Json = {};

        for (const [field, value] of Object.entries(object)) {
            const target = field === "role" && path === "dcim/devices" ? "dcim/device-roles" : FakeNetBox.REFERENCES[field];

            if (field.endsWith("_terminations")) {
                out[field] = (value as Json[]).map((end) => ({ ...end, object: this.nested("dcim/interfaces", end.object_id, depth) }));
            } else if (target && Array.isArray(value)) {
                out[field] = value.map((id) => this.nested(target, id, depth));
            } else if (target) {
                out[field] = this.nested(target, value, depth);
            } else if ((FakeNetBox.CHOICES.has(field) || (field === "role" && path === "ipam/ip-addresses")) && value !== null) {
                out[field] = { value, label: String(value) };
            } else {
                out[field] = value;
            }
        }

        if (object.assigned_object_type === "dcim.interface") {
            out.assigned_object = this.nested("dcim/interfaces", object.assigned_object_id, depth);
        }

        return out;
    }
}

const SITES = { "dc-1": { description: "The data center" } };
const edge: Device = { ...Fixtures.device("colocation--edge-01"), site: "dc-1", role: "Edge router" };
const tor: Device = { ...Fixtures.device("colocation--tor-01"), site: "dc-1", role: "Top-of-rack switch" };

const SETTINGS = { netbox: { url: "https://netbox.example.com/" as const, api_token: { secret: "NETBOX_API_TOKEN" } } };

function network(devices: Device[], name = "as64500"): SyncNetwork {
    return { name, asn: 64500, sites: SITES, integrations: SETTINGS, devices, reveal: () => "nbt_abc.def" };
}

let fake: FakeNetBox;
const realFetch = globalThis.fetch;

beforeEach(() => {
    fake = new FakeNetBox();
    globalThis.fetch = Object.assign(fake.handle, { preconnect: realFetch.preconnect });
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

test("the sync adds all objects to an empty NetBox with the tag circuit, and the second plan is empty", async () => {
    const netbox = new NetBox([network([edge, tor])]);
    const plan = await netbox.plan();

    expect(plan.updates).toEqual([]);
    expect(plan.deletes).toEqual([]);
    expect(plan.creates[0]!.key).toBe("circuit");
    expect(plan.changes.map((change) => `${change.sign} ${change.what}`)).toContain("+ dcim/cables edge-01/qsfp28-1-1 to tor-01/40GE1/0/1");
    expect(plan.summary).toContain("dcim/devices: 2 to add, 0 to change, 0 to delete");

    await netbox.send(plan);
    expect((await new NetBox([network([edge, tor])]).plan()).changes).toEqual([]);

    expect(fake.headers.every((header) => header === "Bearer nbt_abc.def")).toBe(true);

    const router = fake.find("dcim/devices", (o) => o.name === "edge-01")!;
    const uplink = fake.find("dcim/interfaces", (o) => o.name === "qsfp28-1-1")!;
    expect(uplink.label).toBe("qsfp-1");
    expect(uplink.mode).toBe("tagged");
    expect(fake.find("dcim/interfaces", (o) => o.device === router.id && o.label === "sfp-4")!.enabled).toBe(false);

    expect(fake.find("dcim/sites", (o) => o.name === "dc-1")!.description).toBe("The data center");
    expect(fake.find("dcim/device-roles", (o) => o.id === router.role)!.name).toBe("Edge router");

    expect(fake.find("ipam/ip-addresses", (o) => o.id === router.primary_ip4)!.address).toBe("10.0.0.1/24");
    expect(router.tags).toEqual([fake.tagId()]);

    expect(fake.find("ipam/ip-addresses", (o) => o.address === "203.0.113.1/30")!.description).toBe(
        "BGP neighbor hurricane-electric of edge-01"
    );
    expect(fake.find("ipam/prefixes", (o) => o.prefix === "198.51.100.0/24")!.status).toBe("container");

    const mgmt = fake.find("ipam/prefixes", (o) => o.prefix === "10.0.99.0/24")!;
    expect(fake.find("ipam/vlans", (o) => o.id === mgmt.vlan)!.vid).toBe(99);
    expect(mgmt.scope_id).toBe(fake.find("dcim/sites", (o) => o.name === "dc-1")!.id);
});

test("the sync changes or deletes only objects with the tag, and shows the other objects, which it does not change", async () => {
    await new NetBox([network([edge, tor])]).send(await new NetBox([network([edge, tor])]).plan());
    const tag = fake.tagId();

    fake.find("dcim/interfaces", (o) => o.name === "qsfp28-1-1")!.description = "edited by hand";
    const router = fake.find("dcim/devices", (o) => o.name === "edge-01")!;
    const oldRouter = fake.add("dcim/devices", { ...router, id: undefined, name: "old-router", primary_ip4: null, tags: [tag] });
    fake.add("dcim/devices", { ...router, id: undefined, name: "rack-pdu", primary_ip4: null, tags: [] });

    const torId = fake.find("dcim/devices", (o) => o.name === "tor-01")!.id;
    Object.assign(
        fake.find("dcim/devices", (o) => o.id === torId)!,
        { tags: [], status: "planned" }
    );

    const plan = await new NetBox([network([edge, tor])]).plan();

    expect(plan.creates).toEqual([]);
    expect(plan.updates.map((change) => [change.key, change.diff])).toEqual([
        ["edge-01/qsfp28-1-1", ['description: "edited by hand" to "tor-01"']],
    ]);
    expect(plan.deletes.map((change) => change.key)).toEqual(["old-router"]);
    expect(plan.leftAlone).toContain(
        "dcim/devices tor-01: Circuit uses this object, but does not change it, because it does not have the tag circuit."
    );

    fake.sent.length = 0;
    await new NetBox([network([edge, tor])]).send(plan);

    expect(fake.sent.map((request) => `${request.method} ${request.path}`)).toEqual([
        `DELETE dcim/devices/${oldRouter}`,
        `PATCH dcim/interfaces/${fake.find("dcim/interfaces", (o) => o.name === "qsfp28-1-1")!.id}`,
    ]);
    expect(fake.find("dcim/devices", (o) => o.name === "rack-pdu")).toBeDefined();
    expect(fake.find("dcim/devices", (o) => o.id === torId)!.status).toBe("planned");
});

test("two networks with the same NetBox have one plan, thus one network does not delete the objects of the other", async () => {
    const a = network([edge], "as64500");
    const b = network([tor], "lab");
    const both = new NetBox([a, b]);
    await both.send(await both.plan());

    expect((await new NetBox([a, b]).plan()).changes).toEqual([]);
    expect((await new NetBox([a]).plan()).deletes.map((change) => change.key)).toContain("tor-01");

    const projectNetwork = (name: string, url: string): ProjectNetwork => ({
        name,
        asn: 64500,
        communities: [],
        devices: {},
        files: {},
        settings: { sites: {}, integrations: { netbox: { url, api_token: { secret: "T" } } } },
    });
    const groups = SyncCommand.groups(
        {
            networks: [
                projectNetwork("as64500", "https://netbox.example.com"),
                projectNetwork("lab", "https://netbox.example.com/"),
                projectNetwork("other", "https://netbox.other.example"),
            ],
            warnings: [],
        },
        "netbox"
    );
    expect(groups.map((group) => group.map((each) => each.name))).toEqual([["as64500", "lab"], ["other"]]);
});

test("the sync shows the data that NetBox cannot have: BGP sessions, and a link to a device that is not in the project", async () => {
    const linked: Device = {
        ...edge,
        interfaces: {
            ...edge.interfaces,
            ethernet: {
                ...edge.interfaces?.ethernet,
                "sfp-1": { description: "isp-router", link: { device: "isp-router", port: "rj45-1" } },
            },
        },
    };
    const plan = await new NetBox([network([linked, tor])]).plan();

    expect(plan.leftAlone).toContain(
        "edge-01 sfp-1: Circuit does not add a cable, because isp-router is not in the networks that use this NetBox."
    );
    expect(plan.leftAlone).toContain("BGP sessions (3): NetBox cannot contain them without a plugin.");
});

const folder = mkdtempSync(join(tmpdir(), "circuit-netbox-role-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("validate stops on a device without a role when the project uses NetBox", async () => {
    writeFileSync(
        join(folder, "circuit.ts"),
        `export const net = circuit({ sites: { home: {} }, integrations: { netbox: { url: "https://netbox.example.com", api_token: secret("NETBOX_API_TOKEN") } } });\n`
    );
    mkdirSync(join(folder, "sites", "home"), { recursive: true });
    const device = {
        name: "cpe-01",
        site: "home",
        platform: "routeros",
        model: "RB5009UG+S+",
        connection: { host: "192.0.2.1", user: "admin" },
        system: { users: { admin: { role: "admin", password: { secret: "PASSWORD" } } } },
    };
    writeFileSync(
        join(folder, "sites", "home", "cpe-01.ts"),
        `import { net } from "../../circuit";\n\nexport default net.device(${JSON.stringify(device, null, 4)});\n`
    );

    const stopped = await Project.read(folder).then(
        () => [],
        (error: unknown) => (error instanceof ProjectError ? error.lines : [String(error)])
    );
    expect(stopped).toEqual([
        'sites/home/cpe-01.ts:3: cpe-01: NetBox must have a role for each device (integrations.netbox). Write role, such as role: "Edge router".',
    ]);
});

test("the sync uses the header of the token type: Bearer for a token that starts with `nbt_`, and Token for all others", async () => {
    await new NetBox([{ ...network([]), reveal: () => "0123456789abcdef" }]).plan();
    await new NetBox([{ ...network([]), reveal: () => "nbt_abc.def" }]).plan();
    expect([...new Set(fake.headers)]).toEqual(["Token 0123456789abcdef", "Bearer nbt_abc.def"]);
});

test("the sync reads each page of a list from the address in the project, also if NetBox gives a different address", async () => {
    await new NetBox([network([edge])]).send(await new NetBox([network([edge])]).plan());

    const asked: string[] = [];
    const inPages = async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        const answer = await fake.handle(input, init);
        if (init?.method !== "GET") return answer;

        asked.push(String(url));
        const { results } = (await answer.json()) as { results: Json[] };
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const next = offset + 5 < results.length ? `http://10.0.0.9:8080${url.pathname}?limit=5&offset=${offset + 5}` : null;
        return Response.json({ count: results.length, next, previous: null, results: results.slice(offset, offset + 5) });
    };
    globalThis.fetch = Object.assign(inPages, { preconnect: realFetch.preconnect });

    expect((await new NetBox([network([edge])]).plan()).changes).toEqual([]);
    expect(asked).toContain("https://netbox.example.com/api/dcim/interfaces/?limit=1000");
    expect(asked).toContain("https://netbox.example.com/api/dcim/interfaces/?limit=5&offset=5");
});

test("the sync stops with the answer of NetBox if NetBox rejects a request, but not if the object to delete is not there", async () => {
    const answer = (status: number, text: string) =>
        Object.assign(async () => new Response(text, { status }), { preconnect: realFetch.preconnect });

    globalThis.fetch = answer(403, '{"detail":"Invalid v2 token"}');
    await expect(new NetBox([network([edge])]).plan()).rejects.toThrow(
        'NetBox sent the status 403 for GET extras/tags/?limit=1000: {"detail":"Invalid v2 token"}'
    );

    globalThis.fetch = Object.assign(fake.handle, { preconnect: realFetch.preconnect });
    await new NetBox([network([edge, tor])]).send(await new NetBox([network([edge, tor])]).plan());
    const plan = await new NetBox([network([edge])]).plan();
    const cable = plan.deletes.find((change) => change.kind === "cable")!;
    fake.objects.get("dcim/cables")!.delete(cable.id!);

    await new NetBox([network([edge])]).send(plan);
    expect((await new NetBox([network([edge])]).plan()).changes).toEqual([]);
});

const cpe: Device = {
    name: "cpe-01",
    site: "dc-1",
    role: "Customer router",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "192.0.2.1", user: "netops" },
    interfaces: {
        ethernet: { "rj45-1": { access_vlan: "office" }, "rj45-2": { in_lag: "bond1" }, "rj45-3": { in_lag: "bond1" } },
        lag: { bond1: { trunk_vlans: ["office", "phones"], native_vlan: "phones" } },
        bridge: { "bridge-lan": { member_interfaces: ["eoip1"] } },
        eoip: { eoip1: { remote_address: "203.0.113.9", tunnel_id: 7 } },
    },
    switching: { vlans: { office: { id: 20 }, phones: { id: 30 } } },
} as unknown as Device;

test("a port gets its VLANs, its LAG, and its bridge in NetBox", async () => {
    await new NetBox([network([cpe])]).send(await new NetBox([network([cpe])]).plan());
    const vlan = (vid: number) => fake.find("ipam/vlans", (o) => o.vid === vid)!.id;
    const port = (label: string) => fake.find("dcim/interfaces", (o) => o.label === label || o.name === label)!;

    expect(port("rj45-1")).toMatchObject({ mode: "access", untagged_vlan: vlan(20), tagged_vlans: [] });
    expect(port("bond1")).toMatchObject({ mode: "tagged", untagged_vlan: vlan(30), tagged_vlans: [vlan(20)], type: "lag" });
    expect(port("rj45-2")).toMatchObject({ mode: null, lag: port("bond1").id });
    expect(port("eoip1")).toMatchObject({ bridge: port("bridge-lan").id, type: "virtual" });
});

test("the sync tells you which devices, links, and prefixes it does not add", async () => {
    const { role: _, ...withoutRole } = cpe;
    const eoipInLag = {
        ...cpe,
        interfaces: { ...cpe.interfaces, eoip: { eoip1: { in_lag: "bond1" } } },
        routing: { static_routes: [{ prefix: "198.18.5.0/24", next_hop: "192.0.2.254" }] },
    } as unknown as Device;
    const link = { device: "tor-01", port: "sfp-7", through: "a carrier" };
    const far = {
        ...edge,
        interfaces: { ...edge.interfaces, ethernet: { ...edge.interfaces?.ethernet, "sfp-12": { link } } },
    } as unknown as Device;

    const devices = [{ ...withoutRole, name: "no-role" }, { ...cpe, name: "no-model", model: "RB1" }, eoipInLag, far, tor];
    const plan = await new NetBox([network(devices as Device[])]).plan();
    expect(plan.leftAlone).toEqual([
        'no-role: Circuit does not add this device, because it has no `role`. Write a role, such as `role: "Edge router"`.',
        "no-model: Circuit does not add this device, because routeros has no model RB1.",
        "cpe-01 eoip1: NetBox does not show this interface in LAG bond1, because it accepts no virtual interface in a LAG.",
        "edge-01/sfp28-12 to tor-01/10GE1/0/7: Circuit does not add a cable, because the link goes through a carrier. In NetBox, the line of a carrier is a circuit.",
        "Circuit does not add 1 prefix(es), such as 198.18.5.0/24 (route to 192.0.2.254 on cpe-01), because they are not on an interface of the project.",
        "BGP sessions (3): NetBox cannot contain them without a plugin.",
    ]);
});

test("the addresses of a DHCP server become an IP range", async () => {
    const router: Device = { ...Fixtures.device("single-site--router"), site: "dc-1", role: "Router" };
    await new NetBox([network([router])]).send(await new NetBox([network([router])]).plan());
    expect(fake.find("ipam/ip-ranges", (o) => o.start_address === "192.168.20.100/24")).toMatchObject({
        end_address: "192.168.20.200/24",
        status: "active",
    });
    expect((await new NetBox([network([router])]).plan()).changes).toEqual([]);
});

test("a network without `integrations.netbox` cannot sync to NetBox", () => {
    expect(() => new NetBox([{ ...network([edge]), integrations: {} }])).toThrow("No network has `integrations.netbox`.");
});
