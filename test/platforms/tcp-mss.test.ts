import { expect, test } from "bun:test";
import type { Device, TcpMssRule } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

function clamping(...rules: TcpMssRule[]): Device {
    const device = structuredClone(Fixtures.device("platforms--example-firewall"));
    device.firewall = { ...device.firewall, tcp_mss: rules };
    return device;
}

const refused = (device: Device) =>
    Platforms.get("fortios")
        .unsupported(device)
        .filter((gap) => gap.startsWith("firewall.tcp_mss"));

test("FortiOS puts the clamp on the interface that receives the SYN, and unsets it when the config does not have it", () => {
    const fortios = Platforms.get("fortios");
    const device = clamping(
        { description: "guests", if: { in_interface: "guests" }, mss: 1360 },
        { if: { in_interface: "uplink" }, mss: 1400 }
    );

    const desired = fortios.render(device);
    expect(refused(device)).toEqual([]);
    expect(desired).toMatch(/edit "guests"\n(?:(?! {4}next)[^\n]*\n)*? {8}set tcp-mss 1360\n/);
    expect(desired).toMatch(/edit "uplink"\n(?:(?! {4}next)[^\n]*\n)*? {8}set tcp-mss 1400\n/);
    expect(fortios.plan(desired, desired, options).steps).toEqual([]);

    const sent = fortios.plan(fortios.render(clamping()), desired, options).steps.flatMap((step) => step.send);
    expect(sent).toContain("unset tcp-mss");
});

test("FortiOS rejects a clamp to the path MTU, a clamp with a match other than the interface, and a clamp on a loopback", () => {
    const device = clamping(
        { if: { in_interface: "guests" }, mss: "path_mtu" },
        { if: { out_interface: "uplink" }, mss: 1400 },
        { if: { in_interface: "servers", src: "198.51.100.32/27" }, mss: 1400 },
        { if: { in_interface: "loopback" }, mss: 1400 },
        { if: { in_interface: "servers" }, mss: 1300 },
        { if: { in_interface: "servers" }, mss: 1200 }
    );

    expect(refused(device)).toEqual([
        "firewall.tcp_mss[0].mss path_mtu: FortiOS 6.2 accepts only a number of bytes. Write the number.",
        "firewall.tcp_mss[1].if: FortiOS clamps each SYN that comes in on an interface, for IPv4 and IPv6. Write only if.in_interface.",
        "firewall.tcp_mss[2].if: FortiOS clamps each SYN that comes in on an interface, for IPv4 and IPv6. Write only if.in_interface.",
        "firewall.tcp_mss[3].if.in_interface loopback: On FortiOS, Circuit clamps only on a port, a LAG, or a VLAN interface. Write one of these.",
        "firewall.tcp_mss[5].mss 1200: A rule before this one has the MSS 1300 on servers, and FortiOS accepts only one MSS for an interface. Write the same MSS.",
    ]);
});
