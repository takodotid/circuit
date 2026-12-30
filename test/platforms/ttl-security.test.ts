import { expect, test } from "bun:test";
import type { Device, Neighbor } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const routeros = Platforms.get("routeros");

function withNeighbor(fixture: string, name: string, settings: Partial<Neighbor>): Device {
    const device = Fixtures.device(fixture);
    const bgp = device.routing!.bgp!;
    const current = bgp.neighbors?.[name];
    const address = settings.address ?? current?.address;
    if (!address) throw new Error(`${fixture} has no neighbor ${name}`);

    const neighbors = { ...bgp.neighbors, [name]: { ...current, ...settings, address } };
    return { ...device, routing: { ...device.routing, bgp: { ...bgp, neighbors } } };
}

const transit = (ttlSecurity?: true) => withNeighbor("edge-router--edge-01", "hurricane-electric", { ttl_security: ttlSecurity });

test("RouterOS sends with TTL 255 and accepts only 255, and reads the two values as the router printed them", () => {
    const desired = routeros.render(transit(true));
    expect(desired).toContain("local.role=ebgp-customer local.ttl=255 name=hurricane-electric");
    expect(desired).toContain("remote.as=6939 remote.ttl=255");

    const printed = desired.replace(" local.ttl=255", " .ttl=255").replace("remote.as=6939 remote.ttl=255", ".as=6939 .ttl=255");
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("RouterOS disables GTSM with `remote.ttl=1`, because it cannot unset the TTLs, and enables it with `remote.ttl=255`", () => {
    const on = routeros.render(transit(true));
    const off = routeros.render(transit());
    const sent = (desired: string, current: string) => routeros.plan(desired, current, options).steps.flatMap((step) => step.send);

    expect(sent(off, on)).toEqual([
        '/routing bgp connection set [ find remote.address="203.0.113.1/32" and (vrf=main or !vrf) ] remote.ttl=1',
    ]);
    const printedOff = on.replace("remote.ttl=255", "remote.ttl=1");
    expect(sent(off, printedOff)).toEqual([]);

    expect(sent(on, off)).toEqual([
        '/routing bgp connection set [ find remote.address="203.0.113.1/32" and (vrf=main or !vrf) ] remote.ttl=255',
    ]);
    expect(sent(on, printedOff)).toEqual([
        '/routing bgp connection set [ find remote.address="203.0.113.1/32" and (vrf=main or !vrf) ] remote.ttl=255',
    ]);
});

test("RouterOS rejects GTSM on an iBGP session, because it does not check the TTL", () => {
    const internal = withNeighbor("edge-router--edge-01", "edge-02", { address: "203.0.113.5", remote_as: 64500, ttl_security: true });

    expect(routeros.unsupported(internal)).toContain(
        "routing.bgp.neighbors.edge-02.ttl_security on an iBGP session: RouterOS checks the TTL only of eBGP sessions. Remove ttl_security."
    );
});

test("Junos sends with TTL 255 and discards BGP packets with a lower TTL in the filter of the loopback, with `--experimental`", () => {
    const junos = Platforms.get("junos");
    const v4 = withNeighbor("platforms--example-aggregation-switch", "hurricane-electric", {
        address: "203.0.113.1",
        remote_as: 6939,
        ttl_security: true,
    });
    const device = withNeighbor("platforms--example-aggregation-switch", "hurricane-electric-v6", {
        address: "2001:db8:31::2",
        remote_as: 6939,
        ttl_security: true,
    });
    device.routing!.bgp!.neighbors!["hurricane-electric"] = v4.routing!.bgp!.neighbors!["hurricane-electric"]!;
    const desired = junos.render(device);

    const printed = [
        "set protocols bgp group hurricane-electric ttl 255",
        "set firewall family inet filter circuit-services term gtsm from source-address 203.0.113.1/32",
        "set firewall family inet filter circuit-services term gtsm from protocol tcp",
        "set firewall family inet filter circuit-services term gtsm from ttl-except 255",
        "set firewall family inet filter circuit-services term gtsm from port 179",
        "set firewall family inet filter circuit-services term gtsm then discard",
        "set protocols bgp group hurricane-electric-v6 ttl 255",
        "set firewall family inet6 filter circuit-services-v6 term gtsm from source-address 2001:db8:31::2/128",
        "set firewall family inet6 filter circuit-services-v6 term gtsm from next-header tcp",
        "set firewall family inet6 filter circuit-services-v6 term gtsm from port 179",
        "set firewall family inet6 filter circuit-services-v6 term gtsm from hop-limit-except 255",
        "set firewall family inet6 filter circuit-services-v6 term gtsm then discard",
    ];
    for (const line of printed) expect(desired).toContain(line);

    const terms = desired.split("\n").filter((line) => line.startsWith("set firewall family inet filter circuit-services term"));
    expect(terms[0]).toContain("term gtsm ");

    const inet = "set firewall family inet filter circuit-services term gtsm from";
    const asPrinted = desired.replace(`${inet} port 179\n${inet} ttl-except 255`, `${inet} ttl-except 255\n${inet} port 179`);
    expect(asPrinted).not.toEqual(desired);
    expect(junos.plan(desired, asPrinted, options).steps).toEqual([]);

    expect(junos.unsupported(device).filter((gap) => gap.includes("ttl_security"))).toEqual([]);
    expect(junos.experimental!(device)).toEqual(
        expect.arrayContaining([
            "routing.bgp.neighbors.hurricane-electric.ttl_security",
            "routing.bgp.neighbors.hurricane-electric-v6.ttl_security",
        ])
    );
});

test("Junos rejects GTSM on an iBGP session, because commit check on the switch rejects ttl 255 there", () => {
    const internal = withNeighbor("platforms--example-aggregation-switch", "core-02", {
        address: "203.0.113.66",
        remote_as: 64500,
        ttl_security: true,
    });

    expect(Platforms.get("junos").unsupported(internal)).toContain(
        "routing.bgp.neighbors.core-02.ttl_security: This is an iBGP session. Junos sets TTL 255 only on single-hop eBGP sessions. Remove it."
    );
});

test("FortiOS and Raisecom ROS reject GTSM", () => {
    const fortios = withNeighbor("platforms--example-firewall", "arelion", { address: "203.0.113.9", remote_as: 1299, ttl_security: true });
    expect(Platforms.get("fortios").unsupported(fortios)).toContain(
        "routing.bgp.neighbors.arelion.ttl_security: BGP on FortiOS sets only the TTL of the packets that it sends. It has no setting to drop received packets with a TTL less than 255. Remove ttl_security."
    );

    const bgp: NonNullable<Device["routing"]>["bgp"] = {
        asn: 64500,
        neighbors: { transit: { address: "203.0.113.1", remote_as: 6939, ttl_security: true } },
    };
    const coreSwitch = Fixtures.device("platforms--example-core-switch");
    expect(Platforms.get("raisecom-ros").unsupported({ ...coreSwitch, routing: { ...coreSwitch.routing, bgp } })).toContain(
        "routing.bgp.neighbors.transit.ttl_security: ROS 6.5.2 does not have this. Remove it."
    );
});
