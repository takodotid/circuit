import { expect, test } from "bun:test";
import { Cabling } from "../../src/core/cabling";
import type { Neighbor } from "../../src/core/cabling";
import type { Device, Port } from "../../src/model";

const device = (name: string, ethernet: Record<string, Port>): Device => ({
    name,
    site: "lab",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "192.0.2.1", user: "admin" },
    switching: { lldp: true },
    interfaces: { ethernet },
});

const linked = [
    device("edge-01", { "25g-1": { link: { device: "edge-02", port: "25g-1" } } }),
    device("edge-02", { "25g-1": { link: { device: "edge-01", port: "25g-1" } } }),
];

const compared = (devices: Device[], neighbors: Neighbor[]) =>
    Cabling.compare(devices, new Map([["edge-01", neighbors]])).map((finding) => finding.message);

test("no warning occurs when LLDP and the links show the same cable", () => {
    expect(compared(linked, [{ port: "25g-1", system: "edge-02.example.net", remote_port: "25g-1" }])).toEqual([]);
});

test("a warning shows each cable that is different from the links", () => {
    expect(compared(linked, [])).toEqual([
        "port 25g-1: link gives edge-02 25g-1, but LLDP finds no device. Make sure that the cable is connected and that the port is up.",
    ]);
    expect(compared(linked, [{ port: "25g-1", system: "edge-02", remote_port: "25g-2" }])).toEqual([
        "port 25g-1: LLDP finds edge-02 25g-2, but link gives edge-02 25g-1. Correct the cable or the link.",
    ]);
    expect(
        compared([device("edge-01", { "25g-1": {} }), device("edge-02", {})], [{ port: "25g-1", system: "edge-02", remote_port: "25g-1" }])
    ).toEqual(["port 25g-1: LLDP finds edge-02 25g-1, but the port has no link. Write link on the port."]);
});

test("Circuit compares the port as LLDP gives it, when the model does not have the port or Circuit does not have the model", () => {
    const cable = (port: string) => device("edge-01", { "25g-1": { link: { device: "edge-02", port } } });
    const virtual = { ...device("edge-02", { ether1: {} }), model: "CHR" };

    expect(compared([cable("ether1"), virtual], [{ port: "25g-1", system: "edge-02", remote_port: "ether2" }])).toEqual([
        "port 25g-1: LLDP finds edge-02 ether2, but link gives edge-02 ether1. Correct the cable or the link.",
    ]);
    expect(
        compared(
            [device("edge-01", { "25g-1": {} }), { ...virtual, model: "unknown" }],
            [{ port: "25g-1", system: "edge-02", remote_port: "ether1" }]
        )
    ).toEqual(["port 25g-1: LLDP finds edge-02 ether1, but the port has no link. Write link on the port."]);
});
