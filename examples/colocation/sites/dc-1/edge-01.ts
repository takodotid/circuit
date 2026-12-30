// The router: the transit, the exchange, and each tenant's gateway, which comes from the tenant's own file.

import { as64500 } from "../../circuit";
import { tenants } from "../../tenants";
import { dc_1 } from "./site";

// #region include
export default as64500.device({
    name: "edge-01",
    include: [tenants.parts],
    // #endregion include
    site: "dc-1",
    role: "Edge router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.0.1", user: "operator" },

    // Managed in a VRF of its own, so no route learned from the internet carries management traffic.
    system: {
        timezone: dc_1.timezone,
        ntp: { servers: ["10.0.5.123"], vrf: "services" },
        dns: { servers: ["10.0.5.53"], vrf: "services" },
        users: { operator: { role: "admin", password: secret("EDGE_01_PASSWORD") } },
        // Each engineer logs in with their own name, which the RADIUS servers check, and may look but change nothing. The servers are older ones, on the ports used before RFC 2865 assigned 1812 and 1813.
        aaa: {
            radius: [
                {
                    address: "10.0.0.11",
                    secret_key: secret("RADIUS_KEY"),
                    source_address: "10.0.0.1",
                    vrf: "management",
                    auth_port: 1645,
                    acct_port: 1646,
                },
                {
                    address: "10.0.0.12",
                    secret_key: secret("RADIUS_KEY"),
                    source_address: "10.0.0.1",
                    vrf: "management",
                    auth_port: 1645,
                    acct_port: 1646,
                },
            ],
            remote_role: "read-only",
            accounting_events: ["login"],
        },
    },
    management: { allow: [dc_1.addresses.management], ssh: { vrf: "management" } },
    monitoring: {
        snmp: { allow: ["10.0.5.0/24"], community: secret("SNMP_COMMUNITY"), vrf: "services" },
        syslog: [{ address: "10.0.5.10", level: "warning", vrf: "services" }],
    },

    interfaces: {
        ethernet: {
            "1g-1": { description: "Management", addresses: ["10.0.0.1/24"], vrf: "management" },
            "25g-1": { description: "Hurricane Electric", access_vlan: "transit", ingress_acl: "edge" },
            "25g-2": { description: "DE-CIX", access_vlan: "exchange", ingress_acl: "edge" },
            "100g-1": {
                description: "tor-01 40GE1/0/1",
                speed: "40g",
                trunk_vlans: ["mgmt"],
                link: { device: "tor-01", port: "40g-1" },
            },
            "100g-2": { description: "Routers of halls 2 and 3", addresses: ["10.0.1.1/29"] },
            "25g-3": {
                description: "tor-02 xe-0/0/47",
                speed: "10g",
                trunk_vlans: ["mgmt", "shared"],
                link: { device: "tor-02", port: "10g-48" },
            },
            "25g-8": {
                description: "tor-03 Ethernet33",
                speed: "10g",
                addresses: ["198.51.100.112/31", "2001:db8:100:4::1/64"],
                link: { device: "tor-03", port: "10g-1" },
            },
            // A small tenant's server on the router itself. It may send only from its own MAC and addresses, so it can't pose as a neighbor.
            "25g-6": {
                description: "Server of a small tenant",
                access_vlan: "shared",
                bound_to: [{ mac: "02:00:00:00:00:44", addresses: ["198.51.100.68", "2001:db8:100:2::68"] }],
            },
            // A DAC to the servers' switch, which corrects errors with RS-FEC, so this end does too.
            "25g-5": { description: "Monitoring servers", fec: "rs", addresses: ["10.0.5.1/24"], vrf: "services" },
        },
        vlan_interface: {
            mgmt: { vlan: "mgmt", addresses: [dc_1.addresses.router_on_switches], vrf: "management" },
            // The gateway of the small tenants on tor-02, which hands them their addresses.
            // A Terramix server moved from here to Terramix's own VLAN, and kept its address for the hosts here that still use it. They take it for a neighbor, so the router answers ARP for it, and routes it there.
            shared: {
                vlan: "shared",
                addresses: ["198.51.100.65/27", "2001:db8:100:2::1/64"],
                ipv6_ra: true,
                proxy_arp: ["198.51.100.66"],
            },
            transit: { vlan: "transit", addresses: ["203.0.113.2/30"] },
            exchange: { vlan: "exchange", addresses: ["192.0.2.10/24", "2001:db8:ffff::10/64"] },
        },
    },
    switching: {
        vlans: {
            mgmt: dc_1.vlans.mgmt,
            shared: dc_1.vlans.shared,
            transit: { id: 300, description: "IP transit from Hurricane Electric, AS6939" },
            exchange: { id: 200, description: "DE-CIX peering LAN" },
        },
        // #region acls
        // In the switch chip, before a packet reaches the router's CPU. Each tenant's own rules come last.
        acls: {
            edge: merge([
                { description: "Our own space", if: { vlan: ["transit", "exchange"], src: as64500.prefixes.ours.v4 }, then: "drop" },
                { description: "Private ranges", if: { vlan: ["transit", "exchange"], src: presets.rfc1918 }, then: "drop" },
                tenants.rules.edge_acl,
            ]),
        },
        // #endregion acls
    },

    services: {
        dhcp_server: {
            shared: {
                interface: "shared",
                network: "198.51.100.64/27",
                gateway: "198.51.100.65",
                pool: ["198.51.100.70", "198.51.100.94"],
            },
        },
    },

    routing: {
        router_id: "203.0.113.2",
        // Each tenant's private network takes routes from the services VRF, and gives routes to it.
        vrfs: {
            management: { description: "Out-of-band management of the router and the switches" },
            services: { description: "Our monitoring, time, and name servers" },
        },
        static_routes: [
            { prefix: as64500.prefixes.ours.v4, blackhole: true, description: "Originate" },
            { prefix: as64500.prefixes.ours.v6, blackhole: true, description: "Originate" },
            { prefix: "198.51.100.66/32", next_hop: "198.51.100.10", description: "Terramix server, moved from the shared VLAN" },
            { prefix: "198.51.100.96/28", next_hop: "198.51.100.113", description: "Routed tenants on tor-03" },
            { prefix: "2001:db8:100:10::/60", next_hop: "2001:db8:100:4::2", description: "Routed tenants on tor-03" },
        ],
        bgp: {
            originated_prefixes: [as64500.prefixes.ours.v4, as64500.prefixes.ours.v6],
            // The router ID, written out so that a second reflector for the same clients can share it.
            cluster_id: "203.0.113.2",
            neighbors: {
                // Each hall's router announces its tenants' blocks to this router, which reflects them to the other halls. As route reflector clients, the halls need no session with each other (RFC 4456).
                "hall-2": {
                    address: "10.0.1.2",
                    remote_as: 64500,
                    route_reflector_client: true,
                    import_policy: "halls",
                    export_policy: "halls",
                },
                "hall-3": {
                    address: "10.0.1.3",
                    remote_as: 64500,
                    route_reflector_client: true,
                    import_policy: "halls",
                    export_policy: "halls",
                },
                "hurricane-electric": {
                    address: "203.0.113.1",
                    remote_as: 6939,
                    description: "Hurricane Electric",
                    role: "provider",
                    max_prefixes: 1_200_000,
                    import_policy: "transit-import",
                    export_policy: "export",
                    communities: { groups: ["transit"] },
                },
                "de-cix-rs-v4": {
                    address: "192.0.2.1",
                    remote_as: 6695,
                    description: "DE-CIX route server",
                    role: "rs",
                    max_prefixes: 100_000,
                    import_policy: "exchange-import",
                    export_policy: "export",
                    communities: { groups: ["exchange"] },
                },
            },
        },
        prefix_sets: {
            ours: { prefixes: as64500.prefixes.ours },
            "bogons-v4": { prefixes: presets.bogons.ipv4 },
            "bogons-v6": { prefixes: presets.bogons.ipv6 },
        },
        policies: {
            sanity: presets.bgp_sanity,
            "transit-import": [
                { call: "sanity" },
                { description: "Bogons", if: { prefix_set: "bogons-v4" }, then: "reject" },
                { description: "Bogons", if: { prefix_set: "bogons-v6" }, then: "reject" },
                { if: { prefix_set: "ours" }, then: "reject" },
                { communities: "import" },
                { set: { local_pref: 100 }, then: "accept" },
            ],
            "exchange-import": [
                { call: "sanity" },
                { description: "Bogons", if: { prefix_set: "bogons-v4" }, then: "reject" },
                { description: "Bogons", if: { prefix_set: "bogons-v6" }, then: "reject" },
                { if: { prefix_set: "ours" }, then: "reject" },
                { communities: "import" },
                { set: { local_pref: 200 }, then: "accept" },
            ],
            export: [
                { communities: "export" },
                { description: "Our own space", if: { prefix_set: "ours" }, then: "accept" },
                { description: "Nothing else leaves", then: "reject" },
            ],
            halls: [{ description: "Tenants' blocks", if: { prefix_set: "ours" }, then: "accept" }, { then: "reject" }],
        },
    },

    firewall: {
        address_sets: {
            management: [dc_1.addresses.management],
            "bgp-neighbors": bgpNeighbors(),
        },
        filter: {
            input: {
                default_action: "drop",
                rules: [
                    { description: "Replies", if: { connection_state: ["established", "related"] }, then: "accept" },
                    { description: "Ping", if: { protocol: "icmp" }, then: "accept" },
                    { description: "Management", if: { src_address_set: "management" }, then: "accept" },
                    { description: "DHCP", if: { in_interface: "shared", protocol: "udp", dst_port: 67 }, then: "accept" },
                    {
                        description: "BGP",
                        if: { src_address_set: "bgp-neighbors", protocol: "tcp", dst_port: presets.ports.bgp },
                        then: "accept",
                    },
                ],
            },
            forward: {
                rules: presets.bad_tcp_flags,
            },
        },
    },

    // Calls to the small tenants leave on the shared VLAN, tagged toward tor-02. With EF, and PCP 5 in the tag, a switch on the way can queue them first by either.
    qos: {
        marking: [
            {
                description: "Calls to the small tenants",
                if: { out_interface: "shared", protocol: "udp", dst_port: { min: 16384, max: 32767 } },
                then: { dscp: "ef", pcp: 5 },
            },
        ],
    },
});
