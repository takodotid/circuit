import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, Neighbor } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

function withVrf(fixture: string, settings: Partial<Neighbor> = {}): Device {
    const device = Fixtures.device(fixture);
    const neighbor: Neighbor = { address: "192.0.2.2", remote_as: 274016, vrf: "terramix", ...settings };
    return {
        ...device,
        interfaces: {
            ...device.interfaces,
            loopback: { ...device.interfaces?.loopback, "terramix-loopback": { addresses: ["192.0.2.1/32"], vrf: "terramix" } },
        },
        routing: {
            ...device.routing,
            vrfs: { terramix: {} },
            bgp: { ...device.routing!.bgp!, neighbors: { ...device.routing!.bgp!.neighbors, "terramix-private": neighbor } },
        },
    };
}

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

test("RouterOS puts a session in its VRF and in the table of the VRF, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const desired = routeros.render(withVrf("edge-router--edge-01"));

    expect(desired).toContain(
        "add as=64500 input.filter=REJECT-ALL-V4 instance=default local.role=ebgp name=terramix-private output.filter-chain=REJECT-ALL-V4 output.network=bgp-networks-v4 remote.address=192.0.2.2/32 remote.as=274016 routing-table=terramix vrf=terramix"
    );

    const printed = desired.replace(
        "output.filter-chain=REJECT-ALL-V4 output.network=bgp-networks-v4 remote.address=192.0.2.2/32 remote.as=274016",
        "output.filter-chain=REJECT-ALL-V4 .network=bgp-networks-v4 remote.address=192.0.2.2/32 .as=274016"
    );
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("RouterOS waits for the table of a new VRF before it adds a session, because the router makes the table after the VRF", () => {
    const routeros = Platforms.get("routeros");
    const without = routeros.render(Fixtures.device("edge-router--edge-01"));
    const lines = sent("routeros", routeros.render(withVrf("edge-router--edge-01")), without);

    const vrf = lines.indexOf("/ip vrf add interfaces=terramix-loopback name=terramix");
    const wait = lines.findIndex((line) => line.includes("[/routing table find name=terramix]"));
    const session = lines.findIndex((line) => line.startsWith("/routing bgp connection add") && line.includes("vrf=terramix"));
    expect(vrf).toBeGreaterThan(-1);
    expect(wait).toBe(vrf + 1);
    expect(session).toBeGreaterThan(wait);
});

test("RouterOS identifies two sessions to one address in two VRFs as different sessions", () => {
    const routeros = Platforms.get("routeros");
    const device = withVrf("edge-router--edge-01", { address: "203.0.113.1" });
    const before = routeros.render(Fixtures.device("edge-router--edge-01"));

    expect(sent("routeros", routeros.render(device), before)).toContainEqual(
        expect.stringMatching(/^\/routing bgp connection add .*remote.address=203.0.113.1\/32 .*vrf=terramix$/)
    );
    expect(sent("routeros", before, routeros.render(device))).toContain(
        '/routing bgp connection remove [ find remote.address="203.0.113.1/32" and vrf=terramix ]'
    );
});

test("RouterOS rejects a VRF with the name of an interface, because a VRF is also an interface", () => {
    const device = withVrf("edge-router--edge-01");
    const named = { ...device, routing: { ...device.routing, vrfs: { "terramix-loopback": {} } } };
    expect(Platforms.get("routeros").unsupported(named)).toContain(
        "routing.vrfs.terramix-loopback: An interface has this name, and RouterOS makes an interface with the name of each VRF. Give one of them a different name."
    );
});

test("Junos puts a session in the routing instance of the VRF, with the router ID, as the switch printed it", () => {
    const junos = Platforms.get("junos");
    const device = withVrf("platforms--example-aggregation-switch", { send_default_route: true });
    const desired = junos.render(device);

    for (const line of [
        "set routing-instances terramix instance-type virtual-router",
        "set routing-instances terramix routing-options aggregate route 0.0.0.0/0 preference 4294967295",
        "set routing-instances terramix routing-options aggregate route 0.0.0.0/0 passive",
        "set routing-instances terramix protocols bgp group terramix-private type external",
        "set routing-instances terramix protocols bgp group terramix-private import circuit-reject-all",
        "set routing-instances terramix protocols bgp group terramix-private family inet unicast",
        "set routing-instances terramix protocols bgp group terramix-private export circuit-default-route",
        "set routing-instances terramix protocols bgp group terramix-private export circuit-reject-all",
        "set routing-instances terramix protocols bgp group terramix-private peer-as 274016",
        "set routing-instances terramix protocols bgp group terramix-private neighbor 192.0.2.2",
        `set routing-instances terramix routing-options router-id ${device.routing!.router_id}`,
    ])
        expect(desired).toContain(line);
    expect(desired).not.toContain("set protocols bgp group terramix-private");
});

test("Junos rejects a VRF session with an RPKI match, because Circuit queries the validators only in the primary instance", () => {
    const device = withVrf("platforms--example-aggregation-switch", { import_policy: "checked" });
    const checked = {
        ...device,
        routing: {
            ...device.routing,
            policies: { ...device.routing!.policies, checked: [{ if: { rpki: "invalid" as const }, then: "reject" as const }] },
        },
    };
    expect(Platforms.get("junos").unsupported(checked)).toContain(
        "routing.bgp.neighbors.terramix-private.vrf: The policy checked matches rpki. Circuit configures route validation only in the main routing instance."
    );
});

test("FortiOS rejects a session in a VRF, because version 6.2 runs BGP only in the default VRF", () => {
    expect(Platforms.get("fortios").unsupported(withVrf("platforms--example-firewall"))).toContain(
        "routing.bgp.neighbors.terramix-private.vrf: FortiOS 6.2 has BGP only in the default VRF. FortiOS 6.4 adds BGP in a VRF."
    );
});

test("a session with a VRF and a table is an error, because the session is in only one of them", () => {
    const device = withVrf("edge-router--edge-01", { routing_table: "block-b" });
    const tabled = { ...device, routing: { ...device.routing, tables: { "block-b": {} } } };
    const messages = Checks.run([tabled], undefined).map((finding) => finding.message);
    expect(messages).toContain(
        "routing.bgp.neighbors.terramix-private has vrf and routing_table. A session is in only one of them. Remove one."
    );
});
