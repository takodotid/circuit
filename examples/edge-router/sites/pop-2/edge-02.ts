import { as64500 } from "../../circuit";

// Replace the documentation addresses with the addresses that your providers give you.
export default as64500.device({
    name: "edge-02",
    site: "pop-2",
    role: "Edge router",
    platform: "junos",
    model: "QFX5100-48S-6Q",
    connection: { host: "10.0.1.1", user: "netops" },

    system: {
        timezone: "Europe/Amsterdam",
        ntp: { servers: ["10.0.1.254"] },
        users: {
            root: { role: "admin", password: secret("EDGE_02_ROOT_PASSWORD") },
            netops: { role: "admin", password: secret("EDGE_02_PASSWORD") },
        },
        aaa: {
            tacacs: [
                { address: "10.0.0.21", secret_key: secret("TACACS_KEY"), source_address: "10.0.1.1" },
                { address: "10.0.0.22", secret_key: secret("TACACS_KEY"), source_address: "10.0.1.1" },
            ],
            remote_role: "operator",
            accounting_events: ["login", "command"],
        },
    },
    management: { allow: ["10.0.0.0/16"], ssh: {} },
    monitoring: {
        snmp: {
            allow: ["10.0.0.30/32"],
            contact: "noc@example.com",
            location: "AMS-IX, Amsterdam",
            users: {
                nms: {
                    auth: "sha1",
                    auth_password: secret("SNMP_AUTH_PASSWORD"),
                    privacy: "aes128",
                    privacy_password: secret("SNMP_PRIVACY_PASSWORD"),
                },
            },
            traps: [{ address: "10.0.0.30", user: "nms" }],
        },
        syslog: [{ address: "10.0.0.30", level: "info" }],
    },

    interfaces: {
        ethernet: {
            "mgmt-0": { description: "Management", addresses: ["10.0.1.1/24"] },
            "sfp-0": {
                description: "AMS-IX",
                addresses: ["203.0.113.130/25", "2001:db8:fffe::130/64"],
                ingress_acl: "ams-ix-in",
                link: { outside: "AMS-IX" },
            },
            // #region urpf
            "sfp-1": {
                description: "Novaram",
                addresses: ["198.51.100.129/30", "2001:db8:100:ff::1/64"],
                urpf: { ipv4: "strict", ipv6: "strict" },
            },
            "sfp-2": { description: "Servers", access_vlan: "servers", link: { outside: "Server switch" } },
            "sfp-3": { description: "Business customers", access_vlan: "business" },
        },
        vlan_interface: {
            servers: {
                vlan: "servers",
                addresses: ["198.51.100.65/27", "2001:db8:100:1::1/64"],
                urpf: { ipv4: "strict", ipv6: "strict" },
                // #endregion urpf
                // #region router-advertisement
                ipv6_ra: {
                    interval: 30,
                    lifetime: 90,
                    prefixes: [{ prefix: "2001:db8:100:1::/64", disable_autoconfiguration: true }],
                    dns_servers: ["2001:db8:100:1::53"],
                    dns_search_list: ["example.net"],
                },
                // #endregion router-advertisement
            },
            business: { vlan: "business", addresses: ["2001:db8:100:2::1/64"], ipv6_ra: { managed: true } },
        },
    },
    switching: {
        vlans: { servers: { id: 100 }, business: { id: 200 } },
        acls: {
            "ams-ix-in": [
                { description: "NTP replies", if: { protocol: "udp", src_port: 123 }, then: "accept", rate: { cir: "10M", bc: 125_000 } },
            ],
        },
    },

    // #region dhcpv6
    services: {
        dhcpv6_server: {
            business: {
                interface: "business",
                pool: ["2001:db8:100:2::100", "2001:db8:100:2::1ff"],
                prefix_delegation: { pool: "2001:db8:100:8000::/49", prefix_length: 56 },
                dns: ["2001:db8:100:1::53"],
                lease_time: 86_400,
            },
        },
    },
    // #endregion dhcpv6

    routing: {
        router_id: "203.0.113.130",
        static_routes: [
            { prefix: as64500.prefixes.ours.v4, blackhole: true },
            { prefix: as64500.prefixes.ours.v6, blackhole: true },
        ],
        bgp: {
            originated_prefixes: [as64500.prefixes.ours.v4, as64500.prefixes.ours.v6],
            aggregates: [{ prefix: as64500.prefixes.ours.v4, summary_only: true }],
            neighbors: {
                // #region prefix-limits
                "ams-ix-rs-v4": {
                    address: "203.0.113.250",
                    remote_as: 6777,
                    description: "AMS-IX route server",
                    max_prefixes: { limit: 150_000, restart_after: 1800 },
                    graceful_restart: true,
                    import_policy: "exchange-import",
                    export_policy: "export",
                    communities: { groups: ["exchange"] },
                },
                "ams-ix-rs-v6": {
                    address: "2001:db8:fffe::250",
                    remote_as: 6777,
                    description: "AMS-IX route server",
                    max_prefixes: { limit: 50_000, restart_after: 1800 },
                    graceful_restart: true,
                    import_policy: "exchange-import",
                    export_policy: "export",
                    communities: { groups: ["exchange"] },
                },
                "hurricane-electric": {
                    address: "203.0.113.140",
                    remote_as: 6939,
                    description: "Hurricane Electric, peering at AMS-IX",
                    max_prefixes: { limit: 250_000, warn_only: true },
                    graceful_restart: true,
                    import_policy: "exchange-import",
                    export_policy: "export",
                    communities: { groups: ["exchange"] },
                },
                // #endregion prefix-limits
                novaram: {
                    address: "198.51.100.130",
                    remote_as: 34165,
                    description: "Novaram, a transit customer",
                    max_prefixes: 10,
                    graceful_restart: true,
                    import_policy: "customer-import",
                    send_default_route: true,
                },
            },
        },
        prefix_sets: {
            "ours-v4": { prefixes: [as64500.prefixes.ours.v4] },
            "ours-v6": { prefixes: [as64500.prefixes.ours.v6] },
            "bogons-v4": { prefixes: presets.bogons.ipv4 },
            "bogons-v6": { prefixes: presets.bogons.ipv6 },
        },
        policies: {
            sanity: presets.bgp_sanity,
            "exchange-import": [
                { communities: "import" },
                { call: "sanity" },
                { description: "Bogons", if: { prefix_set: "bogons-v4" }, then: "reject" },
                { description: "Bogons", if: { prefix_set: "bogons-v6" }, then: "reject" },
                { if: { prefix_set: "ours-v4" }, then: "reject" },
                { if: { prefix_set: "ours-v6" }, then: "reject" },
                { description: "Novaram's customers", if: { first_as: [43023, 135975] }, then: "reject" },
                { description: "Hijacks from AS64496 to AS64499", if: { first_as: { min: 64496, max: 64499 } }, then: "reject" },
                { description: "Hijacks from AS64496 to AS64499", if: { origin_as: { min: 64496, max: 64499 } }, then: "reject" },
                { set: { local_pref: 200 }, then: "accept" },
            ],
            "customer-import": [
                {
                    description: "The block we gave it",
                    if: { prefix: "198.51.100.192/26", first_as: 34165, origin_as: [34165, 43023, 135975] },
                    then: "accept",
                },
                { then: "reject" },
            ],
            export: [
                { communities: "export" },
                { description: "Our own space", if: { prefix_set: "ours-v4" }, then: "accept" },
                { description: "Our own space", if: { prefix_set: "ours-v6" }, then: "accept" },
                { description: "Nothing else leaves", then: "reject" },
            ],
        },
    },
});
