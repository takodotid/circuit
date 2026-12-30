import { afterEach, expect, test } from "bun:test";
import { Address } from "../../src/core/address";
import { PeeringDb } from "../../src/integrations/peeringdb";
import type { SyncNetwork } from "../../src/integrations/sync";
import type { Device } from "../../src/model";

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    PeeringDb.publishable = Address.isGlobal;
});

type Sent = { method: string; url: string; key?: string; body?: Record<string, unknown> };

function fakePeeringDb(records: Record<string, unknown>[]): Sent[] {
    const sent: Sent[] = [];

    globalThis.fetch = Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            if (!url.startsWith(`${PeeringDb.API}/`)) throw new Error(`the test connected to ${url}`);

            const method = init?.method ?? "GET";
            const key = (init?.headers as Record<string, string>)?.Authorization;
            if (method !== "GET") {
                sent.push({ method, url, ...(key ? { key } : {}), body: JSON.parse(init!.body as string) });
                return Response.json({ data: [] });
            }

            if (key) throw new Error("a read request contained the key");
            if (url.endsWith("/netixlan?asn=64500")) return Response.json({ data: records });
            if (url.endsWith("/net?asn=64500")) return Response.json({ data: [{ id: 777, asn: 64500 }] });
            return new Response("not found", { status: 404 });
        },
        { preconnect: realFetch.preconnect }
    );

    return sent;
}

const router = {
    name: "edge-01",
    site: "dc-1",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.0.1", user: "admin" },
    interfaces: {
        vlan_interface: {
            "de-cix": {
                vlan: "de-cix",
                addresses: ["192.0.2.10/24", "2001:db8:ffff::10/64"],
                exchange: { name: "DE-CIX Frankfurt", speed: 25_000, peeringdb_ixlan: 31 },
            },
            "ams-ix": {
                vlan: "ams-ix",
                addresses: ["198.51.100.20/24"],
                exchange: { name: "AMS-IX", speed: 100_000, peeringdb_ixlan: 26 },
            },
            local: { vlan: "local", addresses: ["203.0.113.5/24"], exchange: { name: "A local exchange", speed: 1000 } },
        },
    },
    routing: {
        bgp: {
            neighbor_groups: { "route-servers": { role: "rs" } },
            neighbors: { "de-cix-rs": { address: "192.0.2.1", remote_as: 6695, neighbor_group: "route-servers" } },
        },
    },
} as unknown as Device;

function network(devices: Device[] = [router]): SyncNetwork {
    return {
        name: "as64500",
        asn: 64500,
        sites: { "dc-1": {} },
        integrations: { peeringdb: { api_key: { secret: "PEERINGDB_API_KEY" } } },
        devices,
        reveal: () => "the-key",
    };
}

const amsIx = {
    id: 5,
    net_id: 777,
    ixlan_id: 26,
    name: "AMS-IX",
    speed: 10_000,
    ipaddr4: "198.51.100.20",
    ipaddr6: null,
    is_rs_peer: false,
    operational: false,
};
const linx = {
    id: 6,
    net_id: 777,
    ixlan_id: 18,
    name: "LINX LON1",
    speed: 10_000,
    ipaddr4: "203.0.113.99",
    ipaddr6: null,
    is_rs_peer: false,
    operational: true,
};

test("the sync adds an exchange connection, changes a connection with incorrect data, and shows the connections that it does not change", async () => {
    PeeringDb.publishable = () => true;
    const sent = fakePeeringDb([amsIx, linx]);
    const peeringdb = new PeeringDb([network()]);
    const plan = await peeringdb.plan();

    expect(peeringdb.heading).toBe("PeeringDB (AS64500)");
    expect(plan.changes.map((change) => [change.sign, change.what, change.details])).toEqual([
        ["+", "DE-CIX Frankfurt: 25000 Mbit/s, route server yes, 192.0.2.10, 2001:db8:ffff::10", []],
        ["~", "AMS-IX (edge-01 ams-ix)", ["speed: 10000 to 100000 Mbit/s"]],
    ]);
    expect(plan.leftAlone).toEqual([
        "edge-01 local: Circuit does not send A local exchange to PeeringDB, because it has no `exchange.peeringdb_ixlan`.",
        "LINX LON1 (203.0.113.99) is on PeeringDB, but not in the project. If you do not use this exchange, remove the record there manually.",
    ]);

    await peeringdb.send(plan);

    expect(sent).toEqual([
        {
            method: "POST",
            url: `${PeeringDb.API}/netixlan`,
            key: "Api-Key the-key",
            body: {
                net_id: 777,
                ixlan_id: 31,
                asn: 64500,
                speed: 25_000,
                ipaddr4: "192.0.2.10",
                ipaddr6: "2001:db8:ffff::10",
                is_rs_peer: true,
                operational: true,
            },
        },
        {
            method: "PUT",
            url: `${PeeringDb.API}/netixlan/5`,
            key: "Api-Key the-key",
            body: {
                net_id: 777,
                ixlan_id: 26,
                asn: 64500,
                speed: 100_000,
                ipaddr4: "198.51.100.20",
                ipaddr6: null,
                is_rs_peer: false,
                operational: false,
            },
        },
    ]);
});

test("the sync shows but does not publish an address that is not global, and does not send a connection without an address", async () => {
    PeeringDb.publishable = (address) => address === "2001:db8:ffff::10";
    fakePeeringDb([amsIx]);
    const plan = await new PeeringDb([network()]).plan();

    expect(plan.changes.map((change) => change.what)).toEqual(["DE-CIX Frankfurt: 25000 Mbit/s, route server yes, 2001:db8:ffff::10"]);
    expect(plan.leftAlone).toEqual([
        "edge-01 de-cix: Circuit does not publish 192.0.2.10, because it is not a global address.",
        "edge-01 ams-ix: Circuit does not publish 198.51.100.20, because it is not a global address.",
        "edge-01 local: Circuit does not send A local exchange to PeeringDB, because it has no `exchange.peeringdb_ixlan`.",
        "edge-01 ams-ix: Circuit does not send AMS-IX to PeeringDB, because the interface has no global address.",
    ]);
});

test("a network without asn cannot sync to PeeringDB", () => {
    const { asn: _, ...withoutAsn } = network();
    expect(() => new PeeringDb([withoutAsn])).toThrow("as64500: `asn` in `circuit.ts` is necessary for `integrations.peeringdb`.");
});

test("the sync stops if PeeringDB does not know the AS, or if it rejects a request", async () => {
    PeeringDb.publishable = () => true;
    const answer = (records: unknown[], status = 200) => {
        globalThis.fetch = Object.assign(async () => Response.json({ data: records, meta: { error: "limit" } }, { status }), {
            preconnect: realFetch.preconnect,
        });
    };

    answer([]);
    await expect(new PeeringDb([network()]).plan()).rejects.toThrow(
        "PeeringDB has no network record for AS64500. First create the record at peeringdb.com."
    );

    answer([], 429);
    await expect(new PeeringDb([network()]).plan()).rejects.toThrow("PeeringDB sent the status 429 for netixlan?asn=64500");

    fakePeeringDb([amsIx]);
    const plan = await new PeeringDb([network()]).plan();
    answer([], 400);
    await expect(new PeeringDb([network()]).send(plan)).rejects.toThrow(
        'route server yes, 192.0.2.10, 2001:db8:ffff::10: PeeringDB sent the status 400: {"data":[],"meta":{"error":"limit"}}'
    );
});

test("the sync has no changes if PeeringDB has the same data", async () => {
    PeeringDb.publishable = () => true;
    fakePeeringDb([{ ...amsIx, speed: 100_000 }]);
    const plan = await new PeeringDb([network()]).plan();
    expect(plan.changes.map((change) => change.what)).not.toContain("AMS-IX (edge-01 ams-ix)");
});

test("the plan shows if the use of the route server changes", async () => {
    PeeringDb.publishable = () => true;
    fakePeeringDb([{ ...amsIx, speed: 100_000, is_rs_peer: true }]);
    const plan = await new PeeringDb([network()]).plan();
    expect(plan.changes.at(-1)!.details).toEqual(["route server: yes to no"]);
});
