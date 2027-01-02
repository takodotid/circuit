import { as64500 } from "../../circuit";

export default as64500.device({
    name: "core-02",
    site: "south",
    role: "Core router",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "10.0.2.1", user: "netops" },

    system: {
        users: {
            netops: { role: "admin", password: secret("CORE_02_PASSWORD") },
        },
        certificates: {
            "as64500-ipsec-ca": { certificate_file: "certificates/as64500-ipsec-ca.pem" },
            "core-02": { certificate_file: "certificates/core-02.pem", private_key: secretFile("certificates/core-02.key") },
        },
    },
    management: { allow: ["10.0.0.0/16"], ssh: {} },
    monitoring: { syslog: [{ address: "10.0.0.10", level: "info" }] },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.0.2.1/24"] },
            "qsfp-1": { description: "core-01 et-0/0/48", addresses: ["10.0.12.2/30"], link: { device: "core-01", port: "qsfp-48" } },
            "sfp-5": { description: "Cogent", addresses: ["203.0.113.6/30"] },
            "sfp-6": { description: "Office internet line, behind the office router's NAT", addresses: ["192.168.10.2/24"] },
        },
        loopback: { loopback: { addresses: ["10.255.2.1/32"] } },
        ipsec: {
            "ipsec-branch-1": {
                description: "Branch office 1",
                addresses: [{ address: "10.255.12.1/30", peer_address: "10.255.12.2" }, "2001:db8:100:1201::1/64"],
                local_address: "203.0.113.6",
                remote_address: "192.0.2.20",
                certificate: "core-02",
                ca_certificate: "as64500-ipsec-ca",
                remote_identity: { distinguished_name: "CN=branch-1" },
                ike: { encryption: "aes-256-gcm", prf: "hmac-sha2-256", dh_group: 19, lifetime: 86400 },
                esp: { encryption: "aes-256-gcm", pfs_group: 19, lifetime: 3600 },
                liveness_check: { interval: 10, retries: 3 },
            },
            "ipsec-branch-2": {
                description: "Branch office 2",
                addresses: [{ address: "10.255.12.5/30", peer_address: "10.255.12.6" }],
                local_address: "203.0.113.6",
                remote_address: "192.0.2.30",
                pre_shared_key: secret("IPSEC_BRANCH_2"),
                ike: { ...presets.ipsec_rfc8247, lifetime: 28800 },
                esp: { encryption: "aes-256-cbc", integrity: "hmac-sha2-256-128", lifetime: 3600 },
                liveness_check: { interval: 10, retries: 3 },
                nat_traversal: "always",
            },
            "ipsec-oob": {
                description: "Out-of-band, to the jump host",
                addresses: [{ address: "10.255.12.9/30", peer_address: "10.255.12.10" }],
                vrf: "oob",
                local_address: "192.168.10.2",
                remote_address: "192.0.2.40",
                pre_shared_key: secret("IPSEC_OOB"),
                ike: { encryption: "aes-256-gcm", prf: "hmac-sha2-256", dh_group: 19, lifetime: 86400 },
                esp: { encryption: "aes-256-gcm", pfs_group: 19, lifetime: 3600 },
                liveness_check: false,
                nat_keepalive: 20,
            },
        },
    },

    routing: {
        router_id: "10.255.2.1",
        vrfs: { oob: {} },
        static_routes: [
            { prefix: as64500.prefixes.ours.v4, blackhole: true },
            { prefix: "10.21.0.0/16", interface: "ipsec-branch-1", description: "Branch office 1" },
            { prefix: "2001:db8:100:2100::/56", interface: "ipsec-branch-1", description: "Branch office 1" },
            { prefix: "10.22.0.0/16", interface: "ipsec-branch-2", description: "Branch office 2" },
            { prefix: "192.0.2.40/32", next_hop: "192.168.10.1", description: "The jump host, over the office line" },
        ],
        isis: {
            net: "49.0001.0102.5500.2001.00",
            level_capability: "level-1-2",
            address_families: ["ipv4"],
            levels: {
                1: { authentication: { algorithm: "hmac-md5", key: secret("ISIS_KEY") } },
                2: { authentication: { algorithm: "hmac-md5", key: secret("ISIS_KEY") } },
            },
            interfaces: {
                loopback: {},
                "qsfp-1": { network: "point-to-point", metric: 100 },
            },
            overload_bit: true,
        },
        bgp: {
            asn: 65002,
            confederation: { identifier: 64500, member_as: [65001] },
            originated_prefixes: [as64500.prefixes.ours.v4],
            neighbors: {
                "core-01": { address: "10.0.12.1", remote_as: 65001, import_policy: "backbone", export_policy: "backbone" },
                "edge-21": {
                    address: "10.255.2.21",
                    remote_as: 65002,
                    local_address: "10.255.2.1",
                    import_policy: "backbone",
                    export_policy: "backbone",
                },
                cogent: {
                    address: "203.0.113.5",
                    remote_as: 174,
                    description: "Cogent, IP transit",
                    import_policy: "transit-import",
                    export_policy: "transit-export",
                },
            },
        },
        prefix_sets: {
            "ours-v4": { prefixes: [as64500.prefixes.ours.v4] },
            "bogons-v4": { prefixes: presets.bogons.ipv4 },
        },
        policies: {
            backbone: [{ then: "accept" }],
            "transit-import": [
                { description: "Bogons", if: { prefix_set: "bogons-v4" }, then: "reject" },
                { if: { prefix_set: "ours-v4" }, then: "reject" },
                { then: "accept" },
            ],
            "transit-export": [
                { description: "Our own space", if: { prefix_set: "ours-v4" }, then: "accept" },
                { description: "Nothing else leaves", then: "reject" },
            ],
        },
    },

    firewall: {
        // #region cgnat-dynamic
        nat: {
            source: [
                {
                    description: "Branch offices to the internet",
                    if: { src: "10.20.0.0/14", out_interface: "sfp-5" },
                    then: "snat",
                    to_pool: "198.51.100.240/28",
                    port_allocation: "dynamic",
                    port_set_size: 512,
                    port_sets_per_subscriber: 4,
                    port_set_timeout: 120,
                },
            ],
        },
        // #endregion cgnat-dynamic
        // #region flood-limits
        address_sets: {
            "dns-servers": ["198.51.100.53", "198.51.100.54"],
            "uptime-monitors": ["192.0.2.64/28", "192.0.2.96/28"],
        },
        interface_sets: { internet: ["sfp-5"] },
        flood_limits: [
            {
                description: "The uptime monitors' probes",
                if: { in_interface_set: "internet", src_address_set: "uptime-monitors" },
                limits: { new_icmp_sessions_from_source: { per_second: 1000, then: "log" } },
            },
            {
                description: "Our DNS servers answer many queries",
                if: { in_interface: "sfp-5", dst_address_set: "dns-servers", protocol: "udp" },
                limits: { udp: { pps: 200000, then: "drop" } },
            },
            {
                description: "Toward each of our addresses",
                if: { in_interface: "sfp-5", dst: as64500.prefixes.ours.v4 },
                limits: {
                    tcp_syn: { pps: 2000, then: "drop" },
                    udp: { pps: 20000, then: "drop" },
                    icmp: { pps: 500, then: "drop" },
                    sctp: { pps: 2000, then: "drop" },
                    sessions_to_destination: { max: 50000, then: "log" },
                    tcp_sessions_to_destination: { max: 40000, then: "log" },
                    udp_sessions_to_destination: { max: 20000, then: "log" },
                    icmp_sessions_to_destination: { max: 1000, then: "log" },
                    sctp_sessions_to_destination: { max: 5000, then: "log" },
                },
            },
            {
                description: "From each address on the internet",
                if: { in_interface: "sfp-5", src: "0.0.0.0/0" },
                limits: {
                    tcp_syn_from_source: { pps: 1000, then: "drop" },
                    new_udp_sessions_from_source: { per_second: 2000, then: "drop" },
                    new_icmp_sessions_from_source: { per_second: 100, then: "drop" },
                    new_sctp_sessions_from_source: { per_second: 1000, then: "drop" },
                    sessions_from_source: { max: 5000, then: "log" },
                    tcp_sessions_from_source: { max: 5000, then: "log" },
                    udp_sessions_from_source: { max: 5000, then: "log" },
                    icmp_sessions_from_source: { max: 300, then: "log" },
                    sctp_sessions_from_source: { max: 5000, then: "log" },
                },
            },
        ],
        // #endregion flood-limits
    },
});
