import { describe, expect, test } from "bun:test";
import { CrossChecks } from "../../src/checks/cross";
import type { Device, IP, Port, Prefix } from "../../src/model";

const router = (n: 1 | 2, port: Port): Device => ({
    name: `r${n}`,
    site: "lab",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: `192.0.2.${n}`, user: "admin" },
    switching: { vlans: { office: { id: 10 }, guests: { id: 20 } } },
    interfaces: { ethernet: { "sfp-1": { ...port, link: { device: `r${3 - n}`, port: "sfp-1" } } } },
});

const errors = (first: Port, second: Port) =>
    CrossChecks.run([router(1, first), router(2, second)]).map((finding) => `${finding.device}: ${finding.message}`);

test("a point-to-point address must give an address that the far end has", () => {
    const end = (address: Prefix, peer_address: IP): Port => ({ addresses: [{ address, peer_address }] });

    expect(errors(end("10.0.0.1/32", "10.0.0.2"), end("10.0.0.2/32", "10.0.0.1"))).toEqual([]);
    expect(errors(end("10.0.0.1/32", "10.0.0.3"), end("10.0.0.2/32", "10.0.0.1"))).toEqual([
        "r1: interfaces.ethernet.sfp-1.link: interfaces.ethernet.sfp-1 10.0.0.1/32 gives peer 10.0.0.3, but r2 interfaces.ethernet.sfp-1 does not have it. Write the address of the far end in peer_address.",
    ]);
});

test("the two ends of a trunk must have the same native VLAN", () => {
    expect(errors({ trunk_vlans: ["office"], native_vlan: "guests" }, { trunk_vlans: ["office"] })).toEqual([
        "r1: interfaces.ethernet.sfp-1.link: interfaces.ethernet.sfp-1 has VLAN 10 tagged and VLAN 20 untagged as native, but r2 interfaces.ethernet.sfp-1 has VLAN 10 tagged. Write the same VLANs at the two ends.",
        "r2: interfaces.ethernet.sfp-1.link: interfaces.ethernet.sfp-1 has VLAN 10 tagged, but r1 interfaces.ethernet.sfp-1 has VLAN 10 tagged and VLAN 20 untagged as native. Write the same VLANs at the two ends.",
    ]);
});

test("an access port can go to a port with an address, because the two ends send untagged frames", () => {
    expect(errors({ access_vlan: "office" }, { addresses: ["10.0.10.1/24"] })).toEqual([]);
    expect(errors({ addresses: ["10.0.10.1/24"] }, { access_vlan: "office" })).toEqual([]);
    expect(errors({ trunk_vlans: ["office"] }, { addresses: ["10.0.10.1/24"] })).toHaveLength(2);
    expect(errors({ access_vlan: "office" }, {})).toHaveLength(2);
});

describe("a trunk from a switch to a firewall that only routes", () => {
    const VLANS = { office: { id: 10 }, parked: { id: 992 } };
    const firewall = (end: "lag" | "port"): Device => ({
        name: "fw-01",
        site: "lab",
        platform: "fortios",
        model: "FG-3700D",
        connection: { host: "192.0.2.1", user: "admin" },
        switching: { vlans: { office: { id: 10 } } },
        interfaces: {
            ethernet: { "qsfp-1": { ...(end === "lag" ? { in_lag: "to-sw" } : TAGGED), link: { device: "sw-01", port: "qsfp-1" } } },
            ...(end === "lag" ? { lag: { "to-sw": { mode: "lacp", ...TAGGED } } } : {}),
            vlan_interface: { office: { vlan: "office", addresses: ["10.0.10.1/24"] } },
        },
    });
    const TAGGED = { trunk_vlans: ["office"] };
    const TRUNK = { ...TAGGED, native_vlan: "parked" };

    const eosSwitch = (end: "lag" | "port", more: Device["interfaces"] = {}): Device => ({
        name: "sw-01",
        site: "lab",
        platform: "eos",
        model: "DCS-7060CX-32S",
        connection: { host: "192.0.2.2", user: "admin" },
        switching: { vlans: VLANS },
        interfaces: {
            ...more,
            ethernet: {
                ...more.ethernet,
                "qsfp-1": { ...(end === "lag" ? { in_lag: "to-fw" } : TRUNK), link: { device: "fw-01", port: "qsfp-1" } },
            },
            ...(end === "lag" ? { lag: { "to-fw": { mode: "lacp", ...TRUNK } } } : {}),
        },
    });
    const found = (...devices: Device[]) => CrossChecks.run(devices).map((finding) => `${finding.device}: ${finding.message}`);

    test.each(["lag", "port"] as const)("a %s can have a native VLAN that no other port of the switch uses", (end) => {
        expect(found(eosSwitch(end), firewall(end))).toEqual([]);
    });

    test.each([
        ["an access port", { ethernet: { "qsfp-2": { access_vlan: "parked" } } }],
        ["a trunk", { ethernet: { "qsfp-2": { trunk_vlans: ["parked"] } } }],
        ["a VLAN interface", { vlan_interface: { parked: { vlan: "parked", addresses: ["10.0.99.1/24"] } } }],
    ] as const)("the native VLAN is an error if %s of the switch uses it", (_, more) => {
        const errors = found(eosSwitch("lag", more), firewall("lag"));

        expect(errors).toHaveLength(2);
        expect(errors[0]).toBe(
            "sw-01: interfaces.ethernet.qsfp-1.link: interfaces.lag.to-fw has VLAN 10 tagged and VLAN 992 untagged as native, but fw-01 interfaces.lag.to-sw has VLAN 10 tagged. fw-01 cannot have a native VLAN there, thus it discards the untagged frames of VLAN 992. On sw-01, write a native_vlan that no other port, LAG, or interface uses, or remove native_vlan."
        );
    });

    test("the tagged VLANs must be the same at the two ends", () => {
        const fewer = eosSwitch("lag");
        const lag = { "to-fw": { mode: "lacp" as const, trunk_vlans: [], native_vlan: "parked" } };
        expect(found({ ...fewer, interfaces: { ...fewer.interfaces, lag } }, firewall("lag"))[0]).toContain(
            "Write the same VLANs at the two ends."
        );
    });
});
