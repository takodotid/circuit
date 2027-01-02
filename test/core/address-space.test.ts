import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AddressSpace } from "../../src/core/address-space";
import type { Device } from "../../src/model";
import { Project } from "../../src/project";

const colocation = await Project.read(join(import.meta.dir, "..", "..", "examples", "colocation"));
const [network] = colocation.networks;
if (!network) throw new Error("the colocation example has no network");
const devices = Object.values(network.devices);

test("the address space of the network comes from circuit.ts and from the originated prefixes, and each prefix shows its source", () => {
    const report = AddressSpace.report(devices, network.settings.prefixes);
    const [tenant, v4, v6] = report.spaces;

    expect(tenant?.prefix).toBe("10.20.0.0/24");
    expect(tenant?.owner).toBe("BGP origin on edge-01");
    expect(v4?.prefix).toBe("198.51.100.0/24");
    expect(v4?.owner).toBe("prefixes ours.v4 in circuit.ts, BGP origin on edge-01");
    expect(v4?.segments.map((segment) => [segment.prefix, segment.free, segment.next])).toEqual([
        ["198.51.100.8/29", "4", "198.51.100.11"],
        ["198.51.100.64/27", "3", "198.51.100.67"],
        ["198.51.100.96/31", "1", "198.51.100.97"],
        ["198.51.100.98/31", "1", "198.51.100.99"],
        ["198.51.100.112/31", "0", undefined],
        ["198.51.100.248/30", "0", undefined],
    ]);
    expect(v4?.free).toEqual([
        "198.51.100.0/29",
        "198.51.100.16/28",
        "198.51.100.32/27",
        "198.51.100.100/30",
        "198.51.100.104/29",
        "198.51.100.114/31",
        "198.51.100.116/30",
        "198.51.100.120/29",
        "198.51.100.128/26",
        "198.51.100.192/27",
        "198.51.100.224/28",
        "198.51.100.240/29",
        "198.51.100.252/30",
    ]);
    expect(v6?.prefix).toBe("2001:db8:100::/48");
});

test("the report shows the prefixes out of the address space in a different list, with each use", () => {
    const { elsewhere } = AddressSpace.report(devices, network.settings.prefixes);
    const transit = elsewhere.segments.find((segment) => segment.prefix === "203.0.113.0/30");

    expect(transit?.free).toBe("0");
    expect(transit?.uses).toEqual([
        { address: "203.0.113.1", what: "BGP neighbor hurricane-electric of edge-01" },
        { address: "203.0.113.2", what: "edge-01 transit" },
    ]);
});

test("the report can show only one prefix, and it can show the free prefixes of one length", () => {
    const report = AddressSpace.report(devices, network.settings.prefixes, "198.51.100.0/24");
    expect(report.spaces.map((space) => space.owner)).toEqual(["prefixes ours.v4 in circuit.ts, BGP origin on edge-01"]);
    expect(report.elsewhere).toEqual({ segments: [], blocks: [] });

    const asked = AddressSpace.report(devices, {}, "10.9.0.0/16");
    expect(asked.spaces[0]?.owner).toBe("the prefix that you gave");

    const [space] = report.spaces;
    expect(AddressSpace.text(report, 26)).toContain("  free /26: 198.51.100.128/26\n");
    expect(AddressSpace.freeOfLength(space?.free ?? [], 28, 2)).toEqual({ prefixes: ["198.51.100.16/28", "198.51.100.32/28"], total: 10n });
});

const scratch = mkdtempSync(join(tmpdir(), "circuit-address-space-"));
cpSync(join(import.meta.dir, "..", "..", "examples", "edge-router"), scratch, { recursive: true });
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const edgeRouter = await Project.read(scratch);
const [access] = edgeRouter.networks;
if (!access) throw new Error("the edge-router example has no network");

test("a NAT pool, its subscribers, and the pools of a PPPoE server are used address space, and each has its device", () => {
    const report = AddressSpace.report(Object.values(access.devices), access.settings.prefixes);
    const ours = report.spaces.find((space) => space.prefix === "198.51.100.0/24");

    expect(ours?.blocks).toContainEqual({ prefix: "198.51.100.0/27", what: "NAT pool for 100.64.0.0/22 on edge-01" });
    expect(ours?.free).not.toContain("198.51.100.0/27");
    expect(ours?.free).toContain("198.51.100.32/27");

    expect(report.elsewhere.blocks).toContainEqual({ prefix: "100.64.0.0/22", what: "subscribers of NAT pool 198.51.100.0/27 on edge-01" });
    expect(report.elsewhere.blocks).toContainEqual({
        prefix: "100.64.0.0/18",
        range: "100.64.0.2-100.64.63.254",
        what: "PPPoE pool olt-1 on bng-01",
    });
    expect(report.elsewhere.blocks).toContainEqual({ prefix: "100.64.0.1/32", what: "PPPoE server olt-1 on bng-01" });

    const ours6 = report.spaces.find((space) => space.prefix === "2001:db8:100::/48");
    expect(ours6?.blocks).toContainEqual({ prefix: "2001:db8:100:4000::/50", what: "delegated prefixes of PPPoE server olt-1 on bng-01" });
    expect(ours6?.free).not.toContain("2001:db8:100:4000::/50");
    expect(ours6?.blocks).toContainEqual({
        prefix: "2001:db8:100:1000::/52",
        what: "/64 session prefixes of PPPoE server olt-1 on bng-01",
    });
});

test("an IPsec remote access pool is used address space, and the prefix that contains the range gives its position", () => {
    const report = AddressSpace.report(Object.values(access.devices), access.settings.prefixes);

    expect(report.elsewhere.blocks).toContainEqual({
        prefix: "10.0.8.0/24",
        range: "10.0.8.10-10.0.8.250",
        what: "IPsec remote access pool support on bng-01",
    });
});

test("the text prints a pool as its range, and a report for the prefix of the pool shows its use", () => {
    const text = AddressSpace.text(AddressSpace.report(Object.values(access.devices), access.settings.prefixes));
    expect(text).toContain("  100.64.0.2-100.64.63.254  PPPoE pool olt-1 on bng-01");

    const asked = AddressSpace.report(Object.values(access.devices), access.settings.prefixes, "100.64.0.0/18");
    expect(asked.spaces[0]?.blocks.map((block) => block.what)).toEqual([
        "PPPoE pool olt-1 on bng-01",
        "subscribers of NAT pool 198.51.100.0/27 on edge-01",
        "PPPoE server olt-1 on bng-01",
    ]);
});

test("the report gives a loopback, a virtual address, a remote network, and each type of static route", () => {
    const router = (n: 1 | 2, more: Partial<Device>): Device => ({
        name: `edge-0${n}`,
        site: "lab",
        platform: "routeros",
        model: "CCR2216-1G-12XS-2XQ",
        connection: { host: `192.0.2.${n}`, user: "admin" },
        ...more,
        interfaces: {
            ethernet: { "sfp-1": { addresses: [`192.0.2.${n}/29`], vrrp: [{ id: 5, address: "192.0.2.6" }] } },
            ...more.interfaces,
        },
    });
    const first = router(1, {
        interfaces: {
            loopback: { lo: { addresses: ["10.255.0.1/32"] } },
            wireguard: {
                vpn: {
                    listen_port: 51820,
                    private_key: { secret: "WG" },
                    peers: [{ name: "branch", public_key: "key", allowed_addresses: ["10.30.0.0/24"] }],
                },
            },
        },
        routing: {
            static_routes: [
                { prefix: "10.40.0.0/16", blackhole: true },
                { prefix: "10.50.0.0/16", next_hop: "192.0.2.3" },
                { prefix: "10.60.0.0/16", interface: "sfp-1" },
            ],
        },
    });
    const { elsewhere } = AddressSpace.report([first, router(2, {})]);

    expect(elsewhere.segments).toEqual([
        {
            prefix: "192.0.2.0/29",
            uses: [
                { address: "192.0.2.1", what: "edge-01 sfp-1" },
                { address: "192.0.2.2", what: "edge-02 sfp-1" },
                { address: "192.0.2.3", what: "next hop for 10.50.0.0/16 on edge-01" },
                { address: "192.0.2.6", what: "VRRP 5 on edge-01, edge-02" },
            ],
            free: "2",
            next: "192.0.2.4",
        },
    ]);
    expect(elsewhere.blocks).toEqual([
        { prefix: "10.30.0.0/24", what: "WireGuard peer branch on edge-01 vpn" },
        { prefix: "10.40.0.0/16", what: "blackhole on edge-01" },
        { prefix: "10.50.0.0/16", what: "route to 192.0.2.3 on edge-01" },
        { prefix: "10.60.0.0/16", what: "route through sfp-1 on edge-01" },
        { prefix: "10.255.0.1/32", what: "edge-01 lo" },
    ]);
});
