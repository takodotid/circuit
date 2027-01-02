import { as64500 } from "../../circuit";

const radius = literal([
    {
        address: "10.0.0.11",
        secret_key: secret("RADIUS_KEY"),
        source_address: "10.0.0.2",
        vrf: "management",
        auth_port: 1645,
        acct_port: 1646,
    },
    {
        address: "10.0.0.12",
        secret_key: secret("RADIUS_KEY"),
        source_address: "10.0.0.2",
        vrf: "management",
        auth_port: 1645,
        acct_port: 1646,
    },
]);

export default as64500.device({
    name: "bng-01",
    site: "pop-1",
    role: "Broadband gateway",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.0.2", user: "operator" },

    system: {
        timezone: "Asia/Jakarta",
        ntp: { servers: ["pool.ntp.org"] },
        users: { operator: { role: "admin", password: secret("BNG_01_PASSWORD") } },
        certificates: {
            "bng-01": { certificate_file: "certificates/bng-01.pem", private_key: secretFile("certificates/bng-01.key") },
        },
    },
    management: { allow: ["10.0.0.0/24"], ssh: { vrf: "management" } },
    monitoring: {
        probes: {
            "radius-1": { target: "10.0.0.11", interval: 10, source_address: "10.0.0.2", vrf: "management" },
            "radius-2": { target: "10.0.0.12", interval: 10, source_address: "10.0.0.2", vrf: "management" },
            "edge-01": { target: "198.51.100.1", interval: 10 },
        },
    },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.0.0.2/24"], vrf: "management" },
            "sfp-1": { description: "edge-01", addresses: ["198.51.100.2/30", "2001:db8:100:ffff::2/64"] },
            "sfp-2": { description: "OLT", trunk_vlans: ["olt-1", "olt-2", "olt-3"], tpid: "0x88a8" },
            "sfp-3": { description: "Broadband line of a local provider" },
            "sfp-4": { description: "acc-01", addresses: ["198.51.100.109/30"] },
        },
        pppoe_client: {
            oob: {
                interface: "sfp-3",
                description: "Out of band",
                user: "bng-01-oob",
                password: secret("BNG_01_OOB_PASSWORD"),
                mtu: 1492,
                prefix_delegation: { prefix_length: 60, interfaces: { "mgmt-1": "::1" } },
                vrf: "management",
            },
        },
        vlan_interface: {
            "vlan-olt-1": { vlan: "olt-1" },
            "vlan-olt-2": { vlan: "olt-2", addresses: ["100.64.64.1/18", "2001:db8:100:10::1/64"], ipv6_ra: true },
            "biz-1001": {
                vlan: "olt-3",
                inner_vlan_id: 1001,
                description: "Business on the OLT's third PON port",
                addresses: ["198.51.100.105/30"],
            },
        },
    },
    switching: {
        vlans: {
            "olt-1": { id: 101, description: "Homes on the OLT's first PON port" },
            "olt-2": { id: 102, description: "Homes on the OLT's second PON port" },
            "olt-3": { id: 103, description: "Businesses on the OLT's third PON port, each in a VLAN of its own inside it" },
        },
    },

    services: {
        dhcp_server: {
            "olt-2": {
                interface: "vlan-olt-2",
                network: "100.64.64.0/18",
                gateway: "100.64.64.1",
                dns: ["198.51.100.53", "198.51.100.54"],
                pool: ["100.64.64.2", "100.64.127.254"],
                radius,
                acct_interim_interval: 300,
            },
            "block-a": {
                interface: "sfp-4",
                relay: "100.64.128.1",
                network: "100.64.128.0/24",
                gateway: "100.64.128.1",
                dns: ["198.51.100.53", "198.51.100.54"],
                pool: ["100.64.128.2", "100.64.128.254"],
                radius,
                acct_interim_interval: 300,
            },
        },
        dhcpv6_server: {
            "olt-2": {
                interface: "vlan-olt-2",
                prefix_delegation: { pool: "2001:db8:100:2000::/51", prefix_length: 56 },
                radius,
                acct_interim_interval: 300,
            },
        },
        pppoe_server: {
            "olt-1": {
                interfaces: ["vlan-olt-1"],
                service_name: "as64500",
                local_address: "100.64.0.1",
                pool: ["100.64.0.2", "100.64.63.254"],
                dns: ["198.51.100.53", "198.51.100.54"],
                mtu: 1492,
                radius,
                acct_interim_interval: 300,
                dynamic_authorization: true,
                prefix_delegation: { pool: "2001:db8:100:4000::/50", prefix_length: 56 },
                slaac: { pool: "2001:db8:100:1000::/52" },
                interface_set: "homes",
            },
        },
        ipsec_remote_access: {
            support: {
                description: "The support team",
                local_address: "198.51.100.2",
                pool: ["10.0.8.10", "10.0.8.250"],
                dns: ["198.51.100.53", "198.51.100.54"],
                traffic_selectors: [{ local_prefix: "100.64.0.0/16" }],
                certificate: "bng-01",
                radius,
                ike: { ...presets.ipsec_rfc8247, lifetime: 28800 },
                esp: { encryption: "aes-256-gcm", pfs_group: 19, lifetime: 3600 },
            },
        },
    },

    routing: {
        vrfs: { management: { description: "Out-of-band management and the RADIUS servers" } },
        static_routes: [
            { prefix: presets.default_routes.ipv4, next_hop: "198.51.100.1", description: "edge-01" },
            { prefix: presets.default_routes.ipv6, next_hop: "2001:db8:100:ffff::1", description: "edge-01" },
            { prefix: presets.default_routes.ipv4, interface: "oob", vrf: "management", description: "Out of band" },
            { prefix: presets.default_routes.ipv6, interface: "oob", vrf: "management", description: "Out of band" },
            { prefix: "100.64.128.0/24", next_hop: "198.51.100.110", description: "acc-01" },
        ],
    },
    firewall: {
        interface_sets: { homes: ["vlan-olt-2"] },
        filter: {
            input: {
                rules: [
                    { description: "Ping from homes", if: { in_interface_set: "homes", protocol: "icmp" }, then: "accept" },
                    {
                        description: "DHCP from homes",
                        if: { in_interface_set: "homes", protocol: "udp", dst_port: presets.ports.dhcp_server },
                        then: "accept",
                    },
                    {
                        description: "A prefix for a home's router (DHCPv6)",
                        if: { in_interface_set: "homes", protocol: "udp", dst_port: 547 },
                        then: "accept",
                    },
                    { description: "Nothing else from homes", if: { in_interface_set: "homes" }, then: "drop" },
                ],
            },
        },
        nat: {
            source: [
                {
                    description: "Homes to the internet",
                    if: { src: ["100.64.0.0/17", "100.64.128.0/24"], out_interface: "sfp-1" },
                    then: "masquerade",
                },
            ],
        },
    },
});
