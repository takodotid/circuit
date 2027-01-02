import { expect, test } from "bun:test";
import type { Device, DhcpRelay } from "../../src/model";
import { Platforms } from "../../src/platforms";

const platform = Platforms.get("eos");

const base: Device = {
    name: "lab-7060",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { host: "192.0.2.10", user: "admin" },
    system: { users: { admin: { role: "admin", password: { secret: "LAB_ADMIN_PASSWORD" } } } },
    management: { ssh: {} },
    switching: { vlans: { servers: { id: 10 }, guests: { id: 20 } }, stp: {}, lldp: true },
    interfaces: {
        ethernet: { "qsfp-1": { addresses: ["198.51.100.1/31"] }, "qsfp-2": { access_vlan: "servers" } },
        vlan_interface: {
            servers: { vlan: "servers", addresses: ["192.0.2.1/25"] },
            guests: { vlan: "guests", addresses: ["192.0.2.129/25"] },
        },
    },
};

const refused = (change: Partial<Device>): string[] => {
    const before = new Set(platform.unsupported(base));
    return platform
        .unsupported({ ...base, ...change })
        .filter((message) => !before.has(message))
        .map((message) => message.split(": ")[0]!);
};

const relay = (iface: string, option82 = false): DhcpRelay => ({
    interface: iface,
    servers: ["203.0.113.53"],
    ...(option82 && { relay_agent_information: true }),
});

const neighbor = (settings: object): Device["routing"] =>
    ({ bgp: { asn: 64500, neighbors: { peer: { address: "198.51.100.0", remote_as: 64511, ...settings } } } }) as Device["routing"];

const GAPS: Readonly<Record<string, readonly [change: Partial<Device>, keys: readonly string[]]>> = {
    "Option 82 on only one relay": [
        { services: { dhcp_relay: { servers: relay("servers", true), guests: relay("guests") } } },
        ["services.dhcp_relay"],
    ],
    "a relay on a port that switches": [
        { services: { dhcp_relay: { servers: relay("qsfp-2") } } },
        ["services.dhcp_relay.servers.interface"],
    ],
    "a relay on an interface of a VRF": [
        {
            routing: { vrfs: { guests: {} } },
            interfaces: { ...base.interfaces, ethernet: { "qsfp-1": { addresses: ["198.51.100.1/31"], vrf: "guests" } } },
            services: { dhcp_relay: { guests: relay("qsfp-1") } },
        },
        ["services.dhcp_relay.guests.interface"],
    ],
    "an address with a peer": [
        {
            interfaces: {
                ...base.interfaces,
                loopback: { core: { addresses: [{ address: "203.0.113.1/32", peer_address: "203.0.113.2" }] } },
            },
        },
        ["interfaces.loopback.core.addresses"],
    ],
    "a limit of 0 prefixes, which removes the limit on EOS": [
        { routing: neighbor({ max_prefixes: { limit: 0, warn_only: true } }) },
        ["routing.bgp.neighbors.peer.max_prefixes 0"],
    ],
    "a rule with an empty list of AS numbers": [
        { routing: { policies: { "peer-in": [{ if: { origin_as: [] }, then: "accept" }] } } },
        ["routing.policies.peer-in[0].if.origin_as"],
    ],
    "a rule with an empty list of communities": [
        { routing: { policies: { "peer-in": [{ if: { standard_community: [] }, then: "accept" }] } } },
        ["routing.policies.peer-in[0].if.standard_community"],
    ],
    "a prepend before a rule that matches the AS path": [
        {
            routing: {
                bgp: { asn: 64500 },
                policies: { "peer-out": [{ set: { prepend: 2 } }, { if: { as_path_length: { max: 3 } }, then: "accept" }] },
            },
        },
        ["routing.policies.peer-out[0].set.prepend"],
    ],
    "a filter rule with TCP flags and the protocol UDP": [
        { firewall: { filter: { input: { rules: [{ if: { protocol: "udp", tcp_flags: { set: ["syn"] } }, then: "drop" }] } } } },
        ["firewall.filter.input.rules[0].if.tcp_flags"],
    ],
    "ethertypes on a LAG that routes": [
        { interfaces: { ...base.interfaces, lag: { uplink: { mode: "lacp", addresses: ["203.0.113.1/30"], ethertypes: ["ipv4"] } } } },
        ["interfaces.lag.uplink.ethertypes"],
    ],
};

for (const [name, [change, keys]] of Object.entries(GAPS)) {
    test(`EOS rejects ${name}`, () => {
        expect(refused(change)).toEqual([...keys]);
    });
}
