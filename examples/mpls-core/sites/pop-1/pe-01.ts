import { as64500 } from "../../circuit";

export default as64500.device({
    name: "pe-01",
    site: "pop-1",
    role: "Provider edge router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.1.1", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("PE_01_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/16"], ssh: {} },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.0.1.1/24"] },
            "sfp-1": {
                description: "Bank, office 1",
                vrf: "bank",
                addresses: ["172.16.1.1/30", "2001:db8:b1:ff01::1/64"],
            },
            "sfp-2": { description: "Clinic, site 1", access_vlan: "clinic" },
            "sfp-3": { description: "Museum, site 1", access_vlan: "museum" },
            "sfp-4": { description: "Library, branch 1", access_vlan: "library" },
            "sfp-5": { description: "ISP, handoff 1", qinq_vlan: "isp" },
            "qsfp-1": {
                description: "pe-02 qsfp28-1-1",
                addresses: ["10.0.12.1/30", "2001:db8:100:12::1/64"],
                link: { device: "pe-02", port: "qsfp-1" },
            },
        },
        loopback: { loopback: { addresses: ["10.255.0.1/32", "2001:db8:100:ffff::1/128"] } },
        pseudowire: {
            "pw-clinic": {
                description: "Clinic, to site 2 at pe-02",
                peer: "10.255.0.2",
                pw_id: 201,
                access_vlan: "clinic",
                mtu: 1500,
                control_word: true,
            },
            "pw-isp": { description: "ISP, to handoff 2 at pe-02", peer: "10.255.0.2", pw_id: 500, qinq_vlan: "isp" },
        },
    },

    switching: {
        vlans: {
            clinic: { id: 201, description: "Clinic, sites 1 and 2" },
            isp: { id: 500, description: "ISP, handoffs 1 and 2" },
            museum: {
                id: 303,
                description: "Museum, sites 1 and 2",
                vpls: { route_distinguisher: "64500:303", route_targets: { import: ["64500:303"], export: ["64500:303"] }, site_id: 1 },
            },
            library: {
                id: 302,
                description: "Library, branches 1 and 2",
                vpls: {
                    route_distinguisher: "64500:302",
                    route_targets: { import: ["64500:302"], export: ["64500:302"] },
                    vpls_id: "64500:302",
                },
            },
        },
    },

    routing: {
        router_id: "10.255.0.1",
        vrfs: {
            bank: {
                description: "Bank, offices 1 and 2",
                route_distinguisher: "64500:101",
                route_targets: { import: ["64500:101"], export: ["64500:101"] },
                import_policy: "bank-offices",
                export_policy: "bank-offices",
            },
        },
        static_routes: [
            { prefix: "10.1.1.0/24", next_hop: "172.16.1.2", vrf: "bank", description: "Bank, office 1's network" },
            { prefix: "2001:db8:b1:1::/64", next_hop: "2001:db8:b1:ff01::2", vrf: "bank", description: "Bank, office 1's IPv6 network" },
        ],
        isis: {
            net: "49.0001.0102.5500.0001.00",
            level_capability: "level-2",
            address_families: ["ipv4", "ipv6"],
            interfaces: {
                loopback: { passive: true },
                "qsfp-1": { network: "point-to-point", metric: 10 },
            },
        },
        mpls: {
            ldp: {
                lsr_id: "10.255.0.1",
                address_families: ["ipv4", "ipv6"],
                ipv6_transport_address: "2001:db8:100:ffff::1",
                prefer_ipv4_transport: true,
                interfaces: ["qsfp-1"],
                targets: ["10.255.0.3"],
                import_policy: "loopbacks",
                export_policy: "loopbacks",
                neighbors: { "10.255.0.3": { import_policy: "pe-03-loopback", export_policy: "own-loopback" } },
            },
        },
        bgp: {
            neighbors: {
                "pe-02": {
                    description: "pe-02, VPN routes",
                    address: "10.255.0.2",
                    remote_as: 64500,
                    local_address: "10.255.0.1",
                    address_families: ["vpnv4", "l2vpn-vpls"],
                },
                "pe-03": {
                    description: "pe-03, VPLS routes",
                    address: "10.255.0.3",
                    remote_as: 64500,
                    local_address: "10.255.0.1",
                    address_families: ["l2vpn-vpls"],
                },
                "pe-02-v6": {
                    description: "pe-02, IPv6 VPN routes",
                    address: "2001:db8:100:ffff::2",
                    remote_as: 64500,
                    local_address: "2001:db8:100:ffff::1",
                    address_families: ["vpnv6"],
                },
            },
        },
        prefix_sets: {
            "bank-offices": { prefixes: ["10.1.0.0/16", "2001:db8:b1::/56"] },
            loopbacks: { prefixes: ["10.255.0.0/24", "2001:db8:100:ffff::/64"] },
        },
        policies: {
            "bank-offices": [{ if: { prefix_set: "bank-offices" }, then: "accept" }, { then: "reject" }],
            loopbacks: [{ if: { prefix_set: "loopbacks" }, then: "accept" }, { then: "reject" }],
            "own-loopback": [{ if: { prefix: "10.255.0.1/32" }, then: "accept" }, { then: "reject" }],
            "pe-03-loopback": [{ if: { prefix: "10.255.0.3/32" }, then: "accept" }, { then: "reject" }],
        },
    },
});
