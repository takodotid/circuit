import { describe, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

const ORDER_ONLY: Record<string, string> = {
    "platforms--example-router": "the loopback's address comes after every VLAN interface's in /ip address",
    "regional-provider--edge-a1":
        "the loopback's and the tunnels' addresses come after every VLAN interface's in /ip address, the loopback's in /ipv6 address",
    "regional-provider--edge-a2":
        "the loopback's and the tunnels' addresses come after every VLAN interface's in /ip address, the loopback's in /ipv6 address",
    "regional-provider--edge-b1":
        "the loopback's and the tunnels' addresses come after every VLAN interface's in /ip address, the loopback's in /ipv6 address",
};

function withoutRouterAdvertisements(text: string): string {
    const lines = text.split("\n");
    const start = lines.indexOf("/ipv6 nd");
    if (start === -1) return text;

    let end = start + 1;
    while (end < lines.length && !(lines[end] ?? "").startsWith("/")) end++;
    return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
}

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

function withPrependAsAsked(text: string): string {
    return text.replace(/bgp-path-prepend (\d+)/g, (_, count: string) => `bgp-path-prepend ${Number(count) - 1}`);
}

function withoutGatewayVrf(text: string): string {
    return text.replace(/( gateway="?[^\s"@]+)@[^\s"]+/g, "$1");
}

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

function withEdgeDiscovering(text: string): string {
    return text.replaceAll(" edge=yes ", " edge=yes-discover ");
}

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

const REJECTED_SINCE: Record<string, string[]> = {
    "platforms--example-router": [
        "routing.vrfs.guests: An interface has this name, and RouterOS makes an interface with the name of each VRF. Give one of them a different name.",
    ],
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

describe("RouterOS renders each 0.x device the same as 0.x did", () => {
    const names = Fixtures.ofPlatform("routeros");

    test("Fixtures are available, and each exception for a different sequence is one of them", () => {
        expect(names.length).toBeGreaterThan(0);
        for (const name of Object.keys(ORDER_ONLY)) expect(names).toContain(name);
    });

    for (const name of names) {
        test(name, () => {
            const device = Fixtures.device(name);
            const rendered = withBuiltInGroups(platform.render(device));
            const old = withStpOffAsEdge(withEdgeDiscovering(Fixtures.render(name)));

            expect(platform.unsupported(device)).toEqual([
                ...(REJECTED_SINCE[name] ?? []),
                ...Fixtures.unsupported(name).map((message) => toV1(message, device)),
            ]);

            if (!(name in ORDER_ONLY)) {
                expect(withoutGatewayVrf(withPrependAsAsked(rendered))).toBe(old);
                return;
            }

            if (advertises(device)) expect(rendered).toContain("/ipv6 nd\nset [ find default=yes ] disabled=yes");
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

test("The platform rejects each v1 field that it does not render, and the error gives the v1 path", () => {
    const edge = Fixtures.device("edge-router--edge-01");
    const device = {
        ...edge,
        management: { ...edge.management, allow: "admins" },
        firewall: {
            address_sets: { admins: ["192.0.2.0/24"] },
            interface_sets: { uplinks: ["sfp-1"], dynamic: ["sfp-2"] },
            filter: {
                input: { rules: [{ if: { src: ["192.0.2.0/24", "198.51.100.0/24"], in_interface_set: "uplinks" }, then: "accept" }] },
            },
        },
        switching: { ...edge.switching, acls: { ...edge.switching?.acls, extra: [{ if: { vlan: ["ix", "transit"] }, then: "drop" }] } },
        routing: { ...edge.routing, policies: { ...edge.routing?.policies, TAGS: [{ communities: "import" }] } },
    } as Device;

    expect(platform.unsupported(device)).toEqual([
        "firewall.interface_sets.dynamic: The router has an interface list with this name. Give the set a different name.",
        "firewall.filter.input.rules[0].if.src with a list: Write one rule for each value.",
        "switching.acls.extra[0].if.vlan with a list: Write one rule for each value.",
        "management.allow admins: This is the name of an address set. Write its prefixes.",
        "routing.policies.TAGS[0].communities import",
    ]);
});

test("The platform rejects SNMP sha256, and does not write it as SHA1", () => {
    const edge = Fixtures.device("edge-router--edge-01");
    const user = { auth_password: { secret: "SNMP_AUTH" }, privacy: "aes128", privacy_password: { secret: "SNMP_PRIVACY" } };
    const device = {
        ...edge,
        monitoring: { ...edge.monitoring, snmp: { ...edge.monitoring?.snmp, users: { librenms: { ...user, auth: "sha256" } } } },
    } as Device;

    expect(platform.unsupported(device)).toContain(
        'monitoring.snmp.users.librenms.auth sha256: On RouterOS, Circuit writes only SHA1. RouterOS 7.26 adds SHA-2, and that version was not tested. Write auth: "sha1".'
    );
});

test("If a session in a different table has no prefix to announce, the error gives the v1 fields", () => {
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
    expect(finding?.message).toStartWith("routing.bgp.neighbors.hurricane-electric: The session has no prefix to announce");
    expect(finding?.message).toContain('routing_table: "transit" }');
    expect(finding?.message).toEndWith("in routing.static_routes.");
});

test("A passive multihop neighbor needs local_address, but a passive neighbor on a shared network does not", () => {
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
                "routing.bgp.neighbors.hurricane-electric is passive and multihop, but it has no local_address. RouterOS then listens only on one address that it selects. If 203.0.113.1 connects to a different address, RouterOS rejects it. Write local_address, the address to which 203.0.113.1 connects.",
        },
    ]);
    expect(platform.checks!(withTransit({ passive: true, multihop: true, local_address: "198.51.100.1" }))).toEqual([]);
    expect(platform.checks!(withTransit({ passive: true }))).toEqual([]);
});

test("Circuit writes 0.x paths as v1 paths", () => {
    const device = { interfaces: { lag: { members: {} } } } as unknown as Device;

    expect(toV1("ports.sfp-2.mac_limit, no limit", device)).toBe("interfaces.ethernet.sfp-2.mac_limit, no limit");
    expect(toV1("interfaces.members.ethertypes, on a LAG", device)).toBe("interfaces.lag.members.ethertypes, on a LAG");
    expect(toV1("routing.static 192.0.2.0/24 bfd, why", device)).toBe("routing.static_routes 192.0.2.0/24 bfd, why");
    expect(toV1("routing.bgp.neighbors.x.families, one", device)).toBe("routing.bgp.neighbors.x.address_families, one");
    expect(toV1("management.snmp.port", device)).toBe("monitoring.snmp.port");
});

test("The platform rejects hardware_offload where RouterOS cannot set it", () => {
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
    expect(found).toContain("interfaces.loopback.lo0.hardware_offload: Write it on a VLAN interface.");
    expect(found).toContain(
        "interfaces.vlan_interface.transit.hardware_offload true: The key system.hardware_offload is off. Write system.hardware_offload: true, or remove this key."
    );
});
