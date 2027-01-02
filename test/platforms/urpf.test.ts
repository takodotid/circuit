import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { Derive } from "../../src/core/derive";
import type { Device, Family, Routed } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

type Urpf = NonNullable<Routed["urpf"]>;

const options = { secrets: false, rollback: 10 };

function checked(fixture: string, urpf: Urpf, skip: readonly string[] = []): Device {
    const device = structuredClone(Fixtures.device(fixture));
    for (const { name, kind, settings } of Derive.holders(device)) {
        if (kind === "loopback" || skip.includes(name)) continue;
        const own = Object.fromEntries(Object.entries(urpf).filter(([family]) => Derive.hasFamily(settings, family as Family)));
        if (Object.keys(own).length) settings.urpf = own;
    }
    return device;
}

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

test("RouterOS sets one mode for all of the router, and sets the default again after the config drops it", () => {
    const routeros = Platforms.get("routeros");
    const strict = routeros.render(checked("edge-router--edge-01", { ipv4: "strict" }));
    const none = routeros.render(Fixtures.device("edge-router--edge-01"));

    expect(strict).toContain("set rp-filter=strict send-redirects=no");
    expect(sent("routeros", strict, strict)).toEqual([]);
    expect(sent("routeros", none, strict)).toEqual(["/ip settings set rp-filter=no"]);
});

test("RouterOS rejects IPv6, and rejects IPv4 when some interfaces with an IPv4 address do not have the same mode", () => {
    const routeros = Platforms.get("routeros");
    const device = checked("edge-router--edge-01", { ipv4: "strict", ipv6: "strict" }, ["mgmt-1"]);

    expect(routeros.unsupported(device).filter((field) => field.includes("urpf"))).toEqual([
        "interfaces.vlan_interface.ix.urpf.ipv6: RouterOS checks only IPv4 sources. Remove urpf.ipv6.",
        "interfaces.vlan_interface.transit.urpf.ipv4: RouterOS has one mode for the full router. Write the same mode on each interface with an IPv4 address (missing on mgmt-1).",
        "interfaces.vlan_interface.ix.urpf.ipv4: RouterOS has one mode for the full router. Write the same mode on each interface with an IPv4 address (missing on mgmt-1).",
    ]);
});

test("Junos checks the sources of each family in strict mode, as the switch prints it, and rejects loose", () => {
    const junos = Platforms.get("junos");
    const device = checked("platforms--example-aggregation-switch", { ipv4: "strict", ipv6: "strict" }, ["mgmt-1", "tunnel"]);
    const desired = junos.render(device);

    expect(desired).toContain("set interfaces irb unit 10 family inet rpf-check");
    expect(desired).toContain("set interfaces irb unit 10 family inet6 rpf-check");
    expect(desired).toContain("set interfaces xe-0/0/47 unit 0 family inet6 rpf-check");

    const lines = desired.split("\n");
    const printed = [...lines.filter((line) => line.includes("rpf-check")), ...lines.filter((line) => !line.includes("rpf-check"))];
    expect(sent("junos", desired, printed.join("\n"))).toEqual([]);
    expect(sent("junos", junos.render(Fixtures.device("platforms--example-aggregation-switch")), desired)).toContain(
        "delete interfaces irb unit 10 family inet rpf-check"
    );

    const loose = checked("platforms--example-aggregation-switch", { ipv4: "loose" }, ["mgmt-0", "tunnel"]);
    expect(junos.unsupported(loose)).toContain(
        "interfaces.vlan_interface.management.urpf.ipv4 loose: Juniper does not give this mode to the QFX5100. Write strict."
    );
    expect(junos.unsupported(checked("platforms--example-aggregation-switch", { ipv4: "strict" }))).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.mgmt-0.urpf: Circuit does not build uRPF on a management port. Remove it.",
            "interfaces.gre.tunnel.urpf: Circuit does not build uRPF on a tunnel. Remove it.",
        ])
    );
});

test("FortiOS sets strict for all of the VDOM only when all interfaces with an address use strict, and only with `--experimental`", () => {
    const fortios = Platforms.get("fortios");
    const device = checked("platforms--example-firewall", { ipv4: "strict", ipv6: "strict" });

    expect(fortios.unsupported(device).filter((field) => field.includes("urpf"))).toEqual([]);
    expect(fortios.render(device)).toContain("set strict-src-check enable");
    expect(fortios.experimental!(device)).toContain("interfaces.vlan_interface.servers.urpf");

    const partly = checked("platforms--example-firewall", { ipv4: "strict" });
    expect(fortios.render(partly)).not.toContain("strict-src-check");
    expect(fortios.unsupported(partly)).toContain(
        "interfaces.lag.uplink.urpf: The strict mode of FortiOS applies to all of the VDOM, for IPv4 and IPv6. Write strict for each address family of each interface in the VDOM. These do not have it: IPv6 on uplink, management, servers, partner."
    );

    const loose = checked("platforms--example-firewall", { ipv4: "loose" });
    expect(fortios.unsupported(loose)).toContain(
        "interfaces.vlan_interface.guests.urpf.ipv4 loose: FortiOS has no loose mode. If the mode is not strict, FortiOS checks the feasible paths (RFC 3704). Write strict, or remove urpf."
    );
});

test("VRP checks the sources on a VLAN interface in loose mode, as the Huawei documentation shows, and rejects all other modes", () => {
    const vrp = Platforms.get("vrp");
    const loose = checked("platforms--example-switch", { ipv4: "loose" });

    expect(vrp.render(loose)).toMatch(/interface Vlanif\d+\n(?: .*\n)* ip urpf enable/);
    expect(vrp.experimental!(loose)).toEqual([
        "interfaces.vlan_interface.management.urpf.ipv4",
        "interfaces.vlan_interface.guests.urpf.ipv4",
    ]);
    expect(vrp.unsupported(checked("platforms--example-switch", { ipv4: "strict" }))).toContain(
        "interfaces.vlan_interface.guests.urpf.ipv4 strict: The CE6855 has only the loose mode. Write loose."
    );
});

test("Raisecom ROS checks the IPv4 sources on each interface, with `--experimental`, and validate rejects uRPF for a family without an address", () => {
    const device = checked("platforms--example-core-switch", { ipv4: "strict" });
    expect(Platforms.get("raisecom-ros").unsupported(device)).toEqual([]);
    expect(Platforms.get("raisecom-ros").experimental!(device)).toEqual(["interfaces.vlan_interface.management.urpf.ipv4"]);
    expect(Platforms.get("raisecom-ros").render(device)).toMatch(/interface vlan 10\n(?:.*\n)*ip urpf strict\n/);

    const management = device.interfaces!.vlan_interface!.management!;
    const ipv6 = {
        ...device,
        interfaces: { ...device.interfaces, vlan_interface: { management: { ...management, urpf: { ipv6: "strict" } } } },
    };
    expect(Checks.run([ipv6 as Device], undefined).map(({ message }) => message)).toContain(
        "interfaces.vlan_interface.management has urpf.ipv6 but no IPv6 address. Write urpf on the interface that has the address."
    );
});

test("RouterOS strict `rp-filter` with a routing table is experimental, and loose is not", () => {
    const routeros = Platforms.get("routeros");
    const withTable = (device: Device): Device => ({ ...device, routing: { ...device.routing, tables: { "circuit-test": {} } } });

    expect(routeros.experimental?.(withTable(checked("edge-router--edge-01", { ipv4: "strict" }))).length).toBeGreaterThan(0);
    expect(routeros.experimental?.(withTable(checked("edge-router--edge-01", { ipv4: "loose" })))).toEqual([]);
    expect(routeros.experimental?.(checked("edge-router--edge-01", { ipv4: "strict" }))).toEqual([]);
});
