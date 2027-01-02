import { expect, test } from "bun:test";
import { AddressSpace } from "../../src/core/address-space";
import { Topology } from "../../src/core/topology";
import type { Layer } from "../../src/core/topology";
import type { Device, IP, Prefix, WireGuardPeer } from "../../src/model";

const device = (name: string, settings: Partial<Device>): Device => ({
    name,
    site: "lab",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { console: { port: "COM3", baud: 9600 }, user: "admin" },
    ...settings,
});

const peer = (name: string, address: Prefix) => ({ name, public_key: "key", allowed_addresses: [address] });

const edge = device("edge-01", {
    interfaces: {
        ethernet: {
            "sfp-1": { link: { device: "edge-09", port: "sfp-1" } },
            "sfp-2": { addresses: ["198.51.100.1/24"], vrrp: [{ id: 7, address: "198.51.100.254" }] },
        },
        loopback: { lo: { addresses: ["10.255.0.1/32"] } },
        gre: { office: { local_address: "10.255.0.1", remote_address: "10.255.0.2" } },
        wireguard: {
            vpn: {
                listen_port: 51820,
                private_key: { secret: "WG" },
                peers: [peer("laptop", "10.9.0.2/32"), peer("phone", "10.9.0.3/32")],
            },
        },
    },
    routing: {
        bgp: {
            asn: 64500,
            neighbors: {
                far: { address: "198.51.100.9", remote_as: 64500 },
                unknown: { address: "198.51.100.10" },
            },
        },
    },
});
const second = device("edge-02", {
    interfaces: { ethernet: { "sfp-2": { addresses: ["198.51.100.2/24"] } }, loopback: { lo: { addresses: ["10.255.0.2/32"] } } },
});

test("the graph tells which part of a connection the network does not have", () => {
    const graph = Topology.of([edge, second]);
    const details = [...graph.nodes, ...graph.edges].flatMap((item) => item.detail);

    expect(details).toEqual(
        expect.arrayContaining([
            "connection through the console",
            "a link gives this device, but the network does not have it",
            "VRRP 7 198.51.100.254 on edge-01, priority 100",
            "a BGP neighbor without a remote AS",
            "internal, but no device in the network has the address",
            "edge-02 has no tunnel to edge-01",
            "peers that connect to edge-01 vpn",
        ])
    );
});

test("the report of the addresses tells which service uses each address", () => {
    const router = device("edge-01", {
        interfaces: {
            ethernet: { "sfp-1": { addresses: ["198.51.100.1/24"] } },
            vlan_interface: { office: { vlan: "office", addresses: ["192.0.2.1/24"], proxy_arp: ["192.0.2.200"] } },
            wireguard: {
                vpn: {
                    listen_port: 51820,
                    private_key: { secret: "WG" },
                    addresses: ["10.9.0.1/24"],
                    peers: [peer("laptop", "10.9.0.2/32")],
                },
            },
        },
        services: {
            dhcp_server: {
                office: {
                    interface: "office",
                    network: "192.0.2.0/24",
                    gateway: "192.0.2.1",
                    pool: ["192.0.2.100", "192.0.2.150"],
                    reservations: [{ mac: "02:00:00:00:00:01", address: "192.0.2.10", description: "Printer" }],
                },
            },
        },
        firewall: {
            nat: {
                source: [
                    {
                        description: "Subscribers",
                        if: { src: "100.64.0.0/24" },
                        then: "snat",
                        to_pool: "203.0.113.0/28",
                        port_allocation: "deterministic",
                        port_set_size: 512,
                    },
                ],
            },
        },
        routing: { static_routes: [{ prefix: "10.20.0.0/16", next_hop: "198.51.100.9" }] },
    });
    const { elsewhere } = AddressSpace.report([router], {});

    expect(elsewhere.segments.flatMap((segment) => segment.uses.map((use) => use.what))).toEqual(
        expect.arrayContaining([
            "DHCP pool office on edge-01",
            "reservation for Printer on edge-01",
            "proxy ARP on edge-01 office",
            "WireGuard peer laptop on edge-01 vpn",
            "next hop for 10.20.0.0/16 on edge-01",
        ])
    );
    expect(elsewhere.blocks.map((block) => block.what)).toEqual(
        expect.arrayContaining(["NAT pool for 100.64.0.0/24 on edge-01", "subscribers of NAT pool 203.0.113.0/28 on edge-01"])
    );
});

const edgesOf = (layer: Layer, ...devices: Device[]) =>
    Topology.of(devices)
        .edges.filter((edge) => edge.layer === layer)
        .map(({ from, to, label, detail, oneSided }) => ({ ends: `${from} ${to}`, label, detail, ...(oneSided ? { oneSided } : {}) }));

const pair = (settings: (n: 1 | 2) => Partial<Device>): [Device, Device] => [device("r1", settings(1)), device("r2", settings(2))];

test("the graph shows a LAG as one cable, with the VLANs of the LAG", () => {
    const vlans = { office: { id: 10 }, guests: { id: 20 }, voice: { id: 30 }, printers: { id: 40 } };
    const lagged = (trunk_vlans: string[], native_vlan?: string) =>
        pair((n) => {
            const member = (port: string) => ({ in_lag: "core", link: { device: `r${3 - n}`, port, through: "panel 7" } });
            return {
                switching: { vlans },
                interfaces: {
                    ethernet: { "sfp-1": member("sfp-1"), "sfp-2": member("sfp-2") },
                    lag: { core: { trunk_vlans, ...(native_vlan ? { native_vlan } : {}) } },
                },
            };
        });
    const labels = (devices: Device[]) => edgesOf("l2", ...devices).map((edge) => edge.label);

    expect(edgesOf("l1", ...lagged(["office"]))).toEqual([
        {
            ends: "device:r1 device:r2",
            label: "core to core, 2 cables, through panel 7",
            detail: ["r1 sfp-1 to r2 sfp-1, through panel 7", "r1 sfp-2 to r2 sfp-2, through panel 7"],
        },
    ]);
    expect(edgesOf("l2", ...lagged(["guests", "office"], "voice"))).toEqual([
        {
            ends: "device:r1 device:r2",
            label: "office, guests, voice",
            detail: ["r1 core", "office, VLAN 10", "guests, VLAN 20", "voice, VLAN 30, untagged"],
        },
    ]);
    expect(labels(lagged(["office"]))).toEqual(["office"]);
    expect(labels(lagged(["office", "guests", "voice", "printers"]))).toEqual(["4 VLANs"]);
});

test("the graph connects two routers by their point-to-point addresses, and three routers through their network", () => {
    const point = pair((n) => ({
        interfaces: { ethernet: { "sfp-1": { addresses: [{ address: `10.0.0.${n}/32`, peer_address: `10.0.0.${3 - n}` }] } } },
    }));
    expect(edgesOf("l3", ...point)).toEqual([
        { ends: "device:r1 device:r2", label: "10.0.0.1 to 10.0.0.2", detail: ["r1 sfp-1 10.0.0.1/32", "r2 sfp-1 10.0.0.2/32"] },
    ]);

    const shared = ["r1", "r2", "r3"].map((name, index) =>
        device(name, { interfaces: { ethernet: { "sfp-1": { addresses: [`192.0.2.${index + 1}/29`] } } } })
    );
    const members = ["r1 sfp-1 192.0.2.1/29", "r2 sfp-1 192.0.2.2/29", "r3 sfp-1 192.0.2.3/29"];
    expect(Topology.of(shared).nodes.at(-1)).toEqual({
        id: "segment:192.0.2.0/29",
        kind: "segment",
        label: "192.0.2.0/29",
        detail: members,
    });
    expect(edgesOf("l3", ...shared).map((edge) => [edge.ends, edge.label])).toEqual([
        ["device:r1 segment:192.0.2.0/29", "sfp-1 192.0.2.1"],
        ["device:r2 segment:192.0.2.0/29", "sfp-1 192.0.2.2"],
        ["device:r3 segment:192.0.2.0/29", "sfp-1 192.0.2.3"],
    ]);
});

const link = (n: 1 | 2) => ({ ethernet: { "sfp-1": { addresses: [`10.0.12.${n}/30`] as Prefix[] } } });

test("the graph shows the two ends of a BGP session as one line, and an external AS as one node", () => {
    const [r1, r2] = pair((n) => ({
        interfaces: link(n),
        routing: {
            bgp: {
                asn: 64500,
                neighbor_groups: { transit: { remote_as: 64511, role: "customer", import_policy: "in", export_policy: "out" } },
                neighbors: {
                    core: { address: `10.0.12.${3 - n}` as IP, remote_as: 64500 },
                    upstream: { address: `198.51.100.${n}` as IP, neighbor_group: "transit", description: `Transit ${n}` },
                },
            },
        },
    }));

    expect(edgesOf("bgp", r1, r2)).toEqual([
        {
            ends: "device:r1 device:r2",
            label: "iBGP",
            detail: [
                "r1 core: 10.0.12.2, AS64500, no import policy, no export policy",
                "r2 core: 10.0.12.1, AS64500, no import policy, no export policy",
            ],
        },
        {
            ends: "device:r1 as:64511",
            label: "upstream, customer",
            detail: ["r1 upstream: 198.51.100.1, AS64511, customer, import in, export out"],
        },
        {
            ends: "device:r2 as:64511",
            label: "upstream, customer",
            detail: ["r2 upstream: 198.51.100.2, AS64511, customer, import in, export out"],
        },
    ]);
    expect(Topology.of([r1, r2]).nodes.find((node) => node.id === "as:64511")?.detail).toEqual(["Transit 1", "Transit 2"]);
    expect(edgesOf("bgp", r1, { ...r2, routing: { bgp: { asn: 64501 } } })[0]).toEqual({
        ends: "device:r1 device:r2",
        label: "iBGP",
        detail: ["r1 core: 10.0.12.2, AS64500, no import policy, no export policy", "r2 has no session to r1"],
        oneSided: true,
    });
});

test("the graph shows OSPF between two interfaces in one area and one network, and no OSPF on a passive interface", () => {
    const routers = (passive: boolean) =>
        pair((n) => ({
            interfaces: link(n),
            routing: { ospf: { areas: { "0.0.0.0": { interfaces: { "sfp-1": n === 1 ? { cost: 10 } : { passive } } } } } },
        }));

    expect(edgesOf("ospf", ...routers(false))).toEqual([
        { ends: "device:r1 device:r2", label: "area 0.0.0.0", detail: ["r1 sfp-1 10.0.12.1/30, cost 10", "r2 sfp-1 10.0.12.2/30"] },
    ]);
    expect(edgesOf("ospf", ...routers(true))).toEqual([]);
});

test("the graph shows the two ends of a tunnel as one line, and a far end that is not in the network as a node", () => {
    const algorithms = {
        pre_shared_key: { secret: "PSK" },
        ike: { encryption: "aes-256-gcm", prf: "hmac-sha2-256", dh_group: 19, lifetime: 86400 },
        esp: { encryption: "aes-256-gcm", lifetime: 3600 },
    } as const;
    const tunnels = pair((n) => {
        const ends = { local_address: `10.0.12.${n}`, remote_address: `10.0.12.${3 - n}` } as const;
        return {
            interfaces: {
                ...link(n),
                gre: { gre: ends },
                vxlan: { [`hall-${n}`]: { vni: n === 1 ? 100 : 200, ...ends } },
                ipsec: { routed: { ...ends, ...algorithms } },
            },
            firewall: {
                ipsec: {
                    branch: {
                        description: "Branch office",
                        local_address: `10.0.12.${n}`,
                        remote_address: "203.0.113.9",
                        traffic_selectors: [{ local_prefix: "10.1.0.0/16", remote_prefix: "10.2.0.0/16" }],
                        ...algorithms,
                    },
                },
            },
        };
    });

    expect(edgesOf("tunnels", ...tunnels)).toEqual([
        {
            ends: "device:r1 device:r2",
            label: "GRE gre to gre",
            detail: ["r1 gre: 10.0.12.1 to 10.0.12.2", "r2 gre: 10.0.12.2 to 10.0.12.1"],
        },
        {
            ends: "device:r1 device:r2",
            label: "VXLAN hall-1",
            detail: ["r1 hall-1: 10.0.12.1 to 10.0.12.2, VNI 100", "r2 has no tunnel to r1"],
            oneSided: true,
        },
        {
            ends: "device:r1 device:r2",
            label: "IPsec routed to routed",
            detail: ["r1 routed: 10.0.12.1 to 10.0.12.2", "r2 routed: 10.0.12.2 to 10.0.12.1"],
        },
        { ends: "device:r1 address:203.0.113.9", label: "IPsec branch", detail: ["r1 branch: 10.0.12.1 to 203.0.113.9"] },
        {
            ends: "device:r2 device:r1",
            label: "VXLAN hall-2",
            detail: ["r2 hall-2: 10.0.12.2 to 10.0.12.1, VNI 200", "r1 has no tunnel to r2"],
            oneSided: true,
        },
        { ends: "device:r2 address:203.0.113.9", label: "IPsec branch", detail: ["r2 branch: 10.0.12.2 to 203.0.113.9"] },
    ]);
    expect(Topology.of(tunnels).nodes.at(-1)).toEqual({
        id: "address:203.0.113.9",
        kind: "outside",
        label: "203.0.113.9",
        detail: ["Branch office"],
    });
});

test("the graph finds the far end of a WireGuard peer by its endpoint or by its tunnel address", () => {
    const tunnel = (n: 1 | 2, peers: WireGuardPeer[]) => ({
        vpn: { listen_port: 51820, private_key: { secret: "WG" }, addresses: [`10.9.0.${n}/30`] as Prefix[], peers },
    });
    const between = (one: Partial<WireGuardPeer>, two: Partial<WireGuardPeer>) =>
        pair((n) => ({
            interfaces: {
                ...link(n),
                wireguard: tunnel(n, [{ ...peer(`to-r${3 - n}`, "10.99.0.0/24"), ...(n === 1 ? one : two) }]),
            },
        }));
    const joined = [{ ends: "device:r1 device:r2", label: "WireGuard vpn to vpn", detail: ["r1 vpn peer to-r2"] }];

    expect(edgesOf("tunnels", ...between({ endpoint: "10.0.12.2:51820" }, { endpoint: "10.0.12.1:51820" }))).toEqual(joined);
    expect(edgesOf("tunnels", ...between({ allowed_addresses: ["10.9.0.2/32"] }, { allowed_addresses: ["10.9.0.1/32"] }))).toEqual(joined);

    const [r1] = between({ endpoint: "vpn.example.net:51820" }, {});
    expect(edgesOf("tunnels", r1)).toEqual([
        {
            ends: "device:r1 address:vpn.example.net",
            label: "WireGuard vpn",
            detail: ["r1 vpn peer to-r2, permitted addresses 10.99.0.0/24"],
        },
    ]);
});
