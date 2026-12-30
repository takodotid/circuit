import { expect, test } from "bun:test";
import { CrossChecks } from "../../src/checks/cross";
import type { Device, IP, Port, Prefix } from "../../src/model";

const router = (n: 1 | 2, port: Port): Device => ({
    name: `r${n}`,
    site: "lab",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: `192.0.2.${n}`, user: "admin" },
    switching: { vlans: { office: { id: 10 }, guests: { id: 20 } } },
    interfaces: { ethernet: { "25g-1": { ...port, link: { device: `r${3 - n}`, port: "25g-1" } } } },
});

const errors = (first: Port, second: Port) =>
    CrossChecks.run([router(1, first), router(2, second)]).map((finding) => `${finding.device}: ${finding.message}`);

test("a point-to-point address must give an address that the far end has", () => {
    const end = (address: Prefix, peer_address: IP): Port => ({ addresses: [{ address, peer_address }] });

    expect(errors(end("10.0.0.1/32", "10.0.0.2"), end("10.0.0.2/32", "10.0.0.1"))).toEqual([]);
    expect(errors(end("10.0.0.1/32", "10.0.0.3"), end("10.0.0.2/32", "10.0.0.1"))).toEqual([
        "r1: interfaces.ethernet.25g-1.link: interfaces.ethernet.25g-1 10.0.0.1/32 gives peer 10.0.0.3, but r2 interfaces.ethernet.25g-1 does not have it. Write the address of the far end in peer_address.",
    ]);
});

test("the two ends of a trunk must have the same native VLAN", () => {
    expect(errors({ trunk_vlans: ["office"], native_vlan: "guests" }, { trunk_vlans: ["office"] })).toEqual([
        "r1: interfaces.ethernet.25g-1.link: interfaces.ethernet.25g-1 has VLAN 10 tagged and VLAN 20 untagged as native, but r2 interfaces.ethernet.25g-1 has VLAN 10 tagged. Write the same VLANs at the two ends.",
        "r2: interfaces.ethernet.25g-1.link: interfaces.ethernet.25g-1 has VLAN 10 tagged, but r1 interfaces.ethernet.25g-1 has VLAN 10 tagged and VLAN 20 untagged as native. Write the same VLANs at the two ends.",
    ]);
});
