// Every RouterOS device of Circuit 0.x's examples, templates, and use cases, in the v1 model, renders what 0.x rendered and is refused for what 0.x refused.

import { describe, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

/**
 * Fixtures whose render differs from 0.x's only in order, inside menus the plan treats as unordered. v1 groups interfaces by kind, so the loopback's addresses move down `/ip address` and `/ipv6 address`.
 */
const ORDER_ONLY: Record<string, string> = {
    "platforms--example-router": "the loopback's address comes after every VLAN interface's in /ip address",
    "regional-provider--edge-a1":
        "the loopback's and the tunnels' addresses come after every VLAN interface's in /ip address, the loopback's in /ipv6 address",
    "regional-provider--edge-a2":
        "the loopback's and the tunnels' addresses come after every VLAN interface's in /ip address, the loopback's in /ipv6 address",
    "regional-provider--edge-b1":
        "the loopback's and the tunnels' addresses come after every VLAN interface's in /ip address, the loopback's in /ipv6 address",
};

/**
 * v1 turns the platform's default router advertisement entry off, and gives each interface that sets `ipv6_ra` its own. 0.x left the default entry, which sends them on every interface. That menu is left out of the comparison.
 */
function withoutRouterAdvertisements(text: string): string {
    const lines = text.split("\n");
    const start = lines.indexOf("/ipv6 nd");
    if (start === -1) return text;

    let end = start + 1;
    while (end < lines.length && !(lines[end] ?? "").startsWith("/")) end++;
    return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
}

/** What v1 writes that 0.x didn't, by menu: a BGP neighbor's description, a WireGuard interface's endpoint, and `disabled=no` on a DHCP relay, which RouterOS adds disabled. It is left out of the comparison. */
const NEW_IN_V1: Record<string, string> = {
    "/routing bgp connection": "comment",
    "/interface wireguard peers": "client-endpoint",
    "/ip dhcp-relay": "disabled",
};

function withoutNewInV1(text: string): string {
    let menu = "";
    return text
        .split("\n")
        .map((line) => {
            if (line.startsWith("/")) menu = line;
            const property = NEW_IN_V1[menu];
            return property ? line.replace(new RegExp(` ${property}=("(\\\\.|[^"\\\\])*"|\\S+)`), "") : line;
        })
        .join("\n");
}

/** 0.x sent one AS fewer than each prepend asked for: `bgp-path-prepend` counts the AS the router always sends (TRAPS.md). */
function withPrependAsAsked(text: string): string {
    return text.replace(/bgp-path-prepend (\d+)/g, (_, count: string) => `bgp-path-prepend ${Number(count) - 1}`);
}

/** 0.x wrote the gateway of a route in a VRF without the VRF, which RouterOS keeps inactive (TRAPS.md). It is left out of the comparison. */
function withoutGatewayVrf(text: string): string {
    return text.replace(/( gateway="?[^\s"@]+)@[^\s"]+/g, "$1");
}

/** 0.x took a port out of spanning tree with bridge filter rules that drop BPDUs, which the bridge's own BPDUs pass. v1 makes the port an edge port, which sends none (TRAPS.md). So 0.x's render is read with the port an edge port, and without those rules. */
function withStpOffAsEdge(text: string): string {
    const out = new Set([...text.matchAll(/ comment="(\S+) out of spanning tree" /g)].map(([, port]) => port));
    const lines = text.split("\n").filter((line) => !line.includes(' out of spanning tree" '));
    return lines
        .filter((line, index) => line !== "/interface bridge filter" || (lines[index + 1] ?? "/").startsWith("add "))
        .map((line) => {
            const port = / interface=(\S+)/.exec(line)?.[1];
            return port && out.has(port) && line.startsWith("add bridge=bridge ")
                ? line.replace("bridge=bridge ", "bridge=bridge edge=yes ")
                : line;
        })
        .join("\n");
}

/** 0.x wrote an edge port as one without discovery, `edge=yes`, which sends no BPDUs and ignores those it gets. v1 writes one with discovery, which does both, as IEEE 802.1Q's edge port does (TRAPS.md). */
function withEdgeDiscovering(text: string): string {
    return text.replaceAll(" edge=yes ", " edge=yes-discover ");
}

/** v1 gives read-only and operator users groups of Circuit's own, as RouterOS's `read` and `write` also reboot and see secrets (#467). 0.x gave them `read` and `write`, so v1's render is read with those, and without its groups. */
function withBuiltInGroups(text: string): string {
    let menu = "";
    return text
        .split("\n")
        .filter((line) => {
            if (line.startsWith("/")) menu = line;
            return menu !== "/user group";
        })
        .join("\n")
        .replaceAll(" group=circuit-read-only ", " group=read ")
        .replaceAll(" group=circuit-operator ", " group=write ");
}

function advertises(device: Device): boolean {
    return Object.values(device.interfaces ?? {}).some((group) =>
        Object.values(group ?? {}).some((settings) => typeof settings === "object" && settings !== null && "ipv6_ra" in settings)
    );
}

/** A 0.x path in an unsupported message and its v1 path, first match wins. `$<kind>` is the group of `interfaces` the named interface is in. */
const PATHS: [RegExp, string][] = [
    [/^ports\./, "interfaces.ethernet."],
    [/^interfaces\.([^.,\s]+)/, "interfaces.$<kind>.$1"],
    [/^management\.snmp\./, "monitoring.snmp."],
    [/^system\.transceiver_monitoring/, "monitoring.transceivers"],
    [/^flow_export\./, "monitoring.flow_export."],
    [/^vdoms/, "system.vdoms"],
    [/^routing\.static (\S+) table/, "routing.static_routes $1 routing_table"],
    [/^routing\.static /, "routing.static_routes "],
    [/^routing\.rules/, "routing.policy_routing"],
    [/^routing\.bgp\.groups\.([^.]+)\.table/, "routing.bgp.neighbor_groups.$1.routing_table"],
    [/^routing\.bgp\.neighbors\.([^.]+)\.table/, "routing.bgp.neighbors.$1.routing_table"],
    [/^routing\.bgp\.neighbors\.([^.]+)\.families/, "routing.bgp.neighbors.$1.address_families"],
];

/** What v1 refuses and 0.x rendered, since a device refused it: a VRF with the name of an interface (TRAPS.md). */
const REFUSED_SINCE: Record<string, string[]> = {
    "platforms--example-router": ["routing.vrfs.guests, the name of an interface: RouterOS makes an interface named after each VRF"],
};

function toV1(message: string, device: Device): string {
    for (const [old, now] of PATHS) {
        const match = old.exec(message);
        if (!match) continue;

        const name = match[1] ?? "";
        const kind = Object.entries(device.interfaces ?? {}).find(
            ([group, members]) => group !== "ethernet" && name in (members ?? {})
        )?.[0];
        return message.replace(old, now.replace("$<kind>", kind ?? "?"));
    }

    return message;
}

describe("RouterOS renders each 0.x device as 0.x did", () => {
    const names = Fixtures.ofPlatform("routeros");

    test("there are fixtures, and each order-only exception is one of them", () => {
        expect(names.length).toBeGreaterThan(0);
        for (const name of Object.keys(ORDER_ONLY)) expect(names).toContain(name);
    });

    for (const name of names) {
        test(name, () => {
            const device = Fixtures.device(name);
            const rendered = withBuiltInGroups(platform.render(device));
            const old = withStpOffAsEdge(withEdgeDiscovering(Fixtures.render(name)));

            expect(platform.unsupported(device)).toEqual([
                ...(REFUSED_SINCE[name] ?? []),
                ...Fixtures.unsupported(name).map((message) => toV1(message, device)),
            ]);

            if (!(name in ORDER_ONLY)) {
                expect(withoutGatewayVrf(withPrependAsAsked(rendered))).toBe(old);
                return;
            }

            // The same lines, and nothing for the plan to do between the two, router advertisements aside.
            if (advertises(device)) expect(rendered).toContain("/ipv6 nd\nset [ find default=yes ] disabled=yes");
            // A user with a key keeps its password for SSH too, which Circuit logs in by. 0.x left the platform's default.
            const keys = Object.values(device.system?.users ?? {}).some((user) => user?.ssh_keys?.length);
            if (keys) expect(rendered).toContain("/ip ssh\nset password-authentication=yes ");
            const compared = withoutGatewayVrf(withPrependAsAsked(withoutNewInV1(withoutRouterAdvertisements(rendered)))).replace(
                "set password-authentication=yes ",
                "set "
            );
            expect(rendered).not.toBe(old);
            expect(compared.split("\n").sort()).toEqual(old.split("\n").sort());

            const plan = platform.plan(compared, old, options);
            expect(plan.steps).toEqual([]);
            expect(plan.problems).toEqual([]);
        });
    }
});

test("what v1 writes and the platform does not render is refused, by its v1 path", () => {
    const edge = Fixtures.device("edge-router--edge-01");
    const device = {
        ...edge,
        management: { ...edge.management, allow: "admins" },
        firewall: {
            address_sets: { admins: ["192.0.2.0/24"] },
            interface_sets: { uplinks: ["25g-1"], dynamic: ["25g-2"] },
            filter: {
                input: { rules: [{ if: { src: ["192.0.2.0/24", "198.51.100.0/24"], in_interface_set: "uplinks" }, then: "accept" }] },
            },
        },
        switching: { ...edge.switching, acls: { ...edge.switching?.acls, extra: [{ if: { vlan: ["ix", "transit"] }, then: "drop" }] } },
        routing: { ...edge.routing, policies: { ...edge.routing?.policies, TAGS: [{ communities: "import" }] } },
    } as Device;

    expect(platform.unsupported(device)).toEqual([
        "firewall.interface_sets.dynamic, an interface list RouterOS has: give the set another name",
        "firewall.filter.input.rules[0].if.src, a list: write one rule for each",
        "switching.acls.extra[0].if.vlan, a list: write one rule for each",
        "management.allow admins, an address set by name: write its prefixes",
        "routing.policies.TAGS[0].communities import",
    ]);
});

test("SNMP sha256 is refused, never written as SHA1", () => {
    const edge = Fixtures.device("edge-router--edge-01");
    const user = { auth_password: { secret: "SNMP_AUTH" }, privacy: "aes128", privacy_password: { secret: "SNMP_PRIVACY" } };
    const device = {
        ...edge,
        monitoring: { ...edge.monitoring, snmp: { ...edge.monitoring?.snmp, users: { librenms: { ...user, auth: "sha256" } } } },
    } as Device;

    expect(platform.unsupported(device)).toContain(
        "monitoring.snmp.users.librenms.auth sha256: Circuit writes SHA1 only on RouterOS (SHA-2 comes with RouterOS 7.26, not tested yet)"
    );
});

test("a session in its own table that would announce nothing names v1's fields", () => {
    const edge = Fixtures.device("edge-router--edge-01");
    const bgp = edge.routing!.bgp!;
    const device: Device = {
        ...edge,
        routing: {
            ...edge.routing,
            tables: { transit: {} },
            bgp: { ...bgp, neighbors: { "hurricane-electric": { ...bgp.neighbors!["hurricane-electric"]!, routing_table: "transit" } } },
        },
    };

    const [finding, ...rest] = platform.checks!(device);
    expect(rest).toEqual([]);
    expect(finding?.level).toBe("error");
    expect(finding?.message).toStartWith("routing.bgp.neighbors.hurricane-electric would announce nothing");
    expect(finding?.message).toContain('routing_table: "transit" }');
    expect(finding?.message).toEndWith("in routing.static_routes");
});

// On two CHRs (7.24.6), a passive multihop connection listened only on the router's loopback, and refused its peer on the link address.
test("a passive multihop neighbor needs local_address; a passive one on a shared network does not", () => {
    const edge = Fixtures.device("edge-router--edge-01");
    const bgp = edge.routing!.bgp!;
    const transit = bgp.neighbors!["hurricane-electric"]!;
    const withTransit = (settings: object): Device => ({
        ...edge,
        routing: { ...edge.routing, bgp: { ...bgp, neighbors: { "hurricane-electric": { ...transit, ...settings } } } },
    });

    expect(platform.checks!(withTransit({ passive: true, multihop: true }))).toEqual([
        {
            level: "error",
            device: edge.name,
            message:
                "routing.bgp.neighbors.hurricane-electric is passive and multihop without local_address: RouterOS then listens only on one address it picks, and refuses 203.0.113.1 if it connects to another. Write local_address, the address 203.0.113.1 connects to",
        },
    ]);
    expect(platform.checks!(withTransit({ passive: true, multihop: true, local_address: "198.51.100.1" }))).toEqual([]);
    expect(platform.checks!(withTransit({ passive: true }))).toEqual([]);
});

test("0.x paths are written as v1's", () => {
    const device = { interfaces: { lag: { members: {} } } } as unknown as Device;

    expect(toV1("ports.25g-2.mac_limit, no limit", device)).toBe("interfaces.ethernet.25g-2.mac_limit, no limit");
    expect(toV1("interfaces.members.ethertypes, on a LAG", device)).toBe("interfaces.lag.members.ethertypes, on a LAG");
    expect(toV1("routing.static 192.0.2.0/24 bfd, why", device)).toBe("routing.static_routes 192.0.2.0/24 bfd, why");
    expect(toV1("routing.bgp.neighbors.x.families, one", device)).toBe("routing.bgp.neighbors.x.address_families, one");
    expect(toV1("management.snmp.port", device)).toBe("monitoring.snmp.port");
});

test("hardware_offload is refused where RouterOS can't set it", () => {
    const edge = Fixtures.device("edge-router--edge-01");
    const device = {
        ...edge,
        system: { ...edge.system, hardware_offload: false },
        interfaces: {
            ...edge.interfaces,
            loopback: { lo0: { addresses: ["192.0.2.1/32"], hardware_offload: false } },
            vlan_interface: {
                ...edge.interfaces?.vlan_interface,
                transit: { ...edge.interfaces?.vlan_interface?.transit, hardware_offload: true },
            },
        },
    } as Device;

    const found = platform.unsupported(device);
    expect(found).toContain("interfaces.loopback.lo0.hardware_offload, set on a VLAN interface");
    expect(found).toContain("interfaces.vlan_interface.transit.hardware_offload true while system.hardware_offload is off");
});
