import { describe, expect, test } from "bun:test";
import { Tools } from "../../src/studio/app/src/lib/tools";
import type { StudioData } from "../../src/studio/types";

const NO_SPACE = { spaces: [], elsewhere: { segments: [], blocks: [] } };
const project = (devices: object[], more: object = {}) =>
    ({ devices, cables: [], addressSpace: NO_SPACE, ...more }) as unknown as StudioData;

const router = (routing: object, more: object = {}) => ({
    name: "edge-01",
    interfaces: {
        ethernet: { "mgmt-1": { addresses: ["192.0.2.1/24"] } },
        loopback: { lo0: { addresses: [{ address: "198.51.100.1", peer_address: "198.51.100.2" }] } },
    },
    routing,
    ...more,
});

describe("the trace of an address", () => {
    const routesTo = (address: string, staticRoutes: object[]) =>
        Tools.trace(project([router({ static_routes: staticRoutes })]), address)!.routes.map(({ table, kind, prefix, note }) => ({
            table,
            kind,
            ...(prefix ? { prefix } : {}),
            ...(note ? { note } : {}),
        }));

    test("a text that is not one address gives no result", () => {
        expect(Tools.trace(project([]), "192.0.2.0/24")).toBeUndefined();
        expect(Tools.trace(project([]), "edge-01")).toBeUndefined();
    });

    test("the longest prefix gives the route", () => {
        expect(routesTo("192.0.2.9", [{ prefix: "192.0.2.8/29", next_hop: "192.0.2.2" }])).toEqual([
            { table: "main", kind: "static", prefix: "192.0.2.8/29" },
        ]);
    });

    test("if two prefixes are equal, the sequence is local, connected, and then static by distance", () => {
        const statics = [
            { prefix: "192.0.2.1/32", next_hop: "192.0.2.2" },
            { prefix: "192.0.2.0/24", next_hop: "192.0.2.2" },
        ];
        expect(routesTo("192.0.2.1", statics)[0]!.kind).toBe("local");
        expect(routesTo("192.0.2.7", statics)[0]!.kind).toBe("connected");
        expect(
            routesTo("203.0.113.1", [
                { prefix: "203.0.113.0/24", next_hop: "192.0.2.2", distance: 20 },
                { prefix: "203.0.113.0/24", blackhole: true, distance: 5 },
            ])
        ).toEqual([{ table: "main", kind: "static", prefix: "203.0.113.0/24", note: "A blackhole route drops the traffic." }]);
    });

    test("a static route shows its description", () => {
        expect(routesTo("203.0.113.1", [{ prefix: "203.0.113.0/24", next_hop: "192.0.2.2", description: "Office" }])).toEqual([
            { table: "main", kind: "static", prefix: "203.0.113.0/24", note: "Office" },
        ]);
    });

    test("the other end of a point-to-point address is a connected route", () => {
        expect(routesTo("198.51.100.2", [])).toEqual([
            { table: "main", kind: "connected", prefix: "198.51.100.2, the far end of 198.51.100.1" },
        ]);
    });

    test("each VRF has its route, and a device without a route shows none", () => {
        expect(
            routesTo("203.0.113.1", [
                { prefix: "0.0.0.0/0", next_hop: "192.0.2.2" },
                { prefix: "203.0.113.0/24", next_hop: "192.0.2.3", vrf: "mgmt" },
            ]).map(({ table }) => table)
        ).toEqual(["main", "VRF mgmt"]);
        expect(routesTo("203.0.113.1", [])).toEqual([{ table: "main", kind: "none" }]);
    });

    test("the trace shows each rule with the address, but Studio does not know the addresses in an external set", () => {
        const firewall = {
            address_sets: { servers: ["203.0.113.0/24"], blocklist: "external" },
            filter: {
                input: {
                    rules: [
                        { if: { src_address_set: "blocklist" }, then: "drop" },
                        { if: { src_address_set: "servers", dst: "203.0.113.1" }, then: "accept", description: "Servers" },
                    ],
                },
            },
        };
        expect(Tools.trace(project([router({}, { firewall })]), "203.0.113.1")!.rules).toEqual([
            { device: "edge-01", where: "filter input", rule: 2, then: "accept", side: "source and destination", description: "Servers" },
        ]);
    });

    test("the trace shows the segment of the address and the uses of the address", () => {
        const segment = {
            prefix: "192.0.2.0/25",
            uses: [
                { address: "192.0.2.10-192.0.2.20", what: "DHCP pool" },
                { address: "192.0.2.30", what: "server" },
            ],
            free: "200",
        };
        const data = project([], {
            addressSpace: { ...NO_SPACE, spaces: [{ prefix: "192.0.2.0/24", owner: "ours", segments: [segment], blocks: [] }] },
        });
        expect(Tools.trace(data, "192.0.2.15")!.place).toEqual({
            segment,
            space: { prefix: "192.0.2.0/24", owner: "ours" },
            uses: [segment.uses[0]!],
        });

        const block = { prefix: "192.0.2.128/25", what: "a prefix that a router announces" };
        const free = project([], {
            addressSpace: { ...NO_SPACE, spaces: [{ prefix: "192.0.2.0/24", owner: "ours", segments: [segment], blocks: [block] }] },
        });
        expect(Tools.trace(free, "192.0.2.200")!.place).toMatchObject({ block, uses: [] });
    });
});

describe("the path of a VLAN", () => {
    const trunk = { trunk_vlans: ["users"] };
    const device = (name: string, ports: object, lag: object = {}) => ({ name, interfaces: { ethernet: ports, lag } });
    const cable = (from: string, to: string) => {
        const [[deviceName, port], [farDevice, farPort]] = [from.split(" "), to.split(" ")];
        return { device: deviceName, port, farDevice, farPort };
    };
    const data = project(
        [
            device("core-01", { "sfp-1": trunk, "sfp-2": trunk, "sfp-3": trunk }),
            device("agg-01", { "sfp-1": trunk, "sfp-2": trunk }),
            device("acc-01", { "sfp-1": { in_lag: "up" }, "sfp-2": trunk, "sfp-3": {} }, { up: trunk }),
        ],
        {
            cables: [
                cable("core-01 sfp-1", "agg-01 sfp-1"),
                cable("agg-01 sfp-2", "acc-01 sfp-2"),
                cable("acc-01 sfp-1", "core-01 sfp-2"),
                cable("core-01 sfp-3", "acc-01 sfp-3"),
            ],
        }
    );

    test("the path has the smallest number of cables, and a port transmits the VLANs of its LAG", () => {
        expect(Tools.vlanPath(data, "users", "core-01", "acc-01")).toEqual([
            { device: "core-01", port: "sfp-2", farDevice: "acc-01", farPort: "sfp-1" },
        ]);
    });

    test("there is no path if one end of the cable does not transmit the VLAN", () => {
        expect(Tools.vlanPath(data, "servers", "core-01", "acc-01")).toBeUndefined();
        const oneEnd = project([device("core-01", { "sfp-3": trunk }), device("acc-01", { "sfp-3": {} })], {
            cables: [cable("core-01 sfp-3", "acc-01 sfp-3")],
        });
        expect(Tools.vlanPath(oneEnd, "users", "core-01", "acc-01")).toBeUndefined();
    });

    test("the path from a device to the same device is empty", () => {
        expect(Tools.vlanPath(data, "users", "core-01", "core-01")).toEqual([]);
    });
});
