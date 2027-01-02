import { as64500 } from "../../circuit";

export default as64500.device({
    name: "pe-03",
    site: "pop-3",
    role: "Provider edge router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.3.1", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("PE_03_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/16"], ssh: {} },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.0.3.1/24"] },
            "sfp-1": { description: "School, campus 3", access_vlan: "school" },
            "sfp-2": { description: "Library, branch 2", access_vlan: "library" },
            "sfp-3": { description: "TV station, site 2", trunk_vlans: ["tv-studio", "tv-news"] },
            "qsfp-1": {
                description: "pe-02 qsfp28-2-1",
                addresses: ["10.0.23.2/30", "2001:db8:100:23::2/64"],
                link: { device: "pe-02", port: "qsfp-2" },
            },
        },
        loopback: { loopback: { addresses: ["10.255.0.3/32", "2001:db8:100:ffff::3/128"] } },
        pseudowire: {
            "pw-tv": {
                description: "TV station, to site 1 at pe-02",
                peer: "10.255.0.2",
                pw_id: 401,
                trunk_vlans: ["tv-studio", "tv-news"],
            },
        },
        vxlan: {
            "vxlan-school": {
                description: "School, to campus 2 at pe-02",
                vni: 10301,
                local_address: "10.255.0.3",
                access_vlan: "school",
                evpn: {
                    route_distinguisher: "10.255.0.3:301",
                    route_targets: { import: ["64500:10301"], export: ["64500:10301"] },
                },
            },
        },
    },

    switching: {
        vlans: {
            school: { id: 301, description: "School, campuses 2 and 3" },
            "tv-studio": { id: 401, description: "TV station, studio" },
            "tv-news": { id: 402, description: "TV station, newsroom" },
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
        router_id: "10.255.0.3",
        isis: {
            net: "49.0001.0102.5500.0003.00",
            level_capability: "level-2",
            address_families: ["ipv4", "ipv6"],
            interfaces: {
                loopback: { passive: true },
                "qsfp-1": { network: "point-to-point", metric: 10 },
            },
        },
        mpls: {
            ldp: {
                lsr_id: "10.255.0.3",
                address_families: ["ipv4", "ipv6"],
                ipv6_transport_address: "2001:db8:100:ffff::3",
                prefer_ipv4_transport: true,
                interfaces: ["qsfp-1"],
                targets: ["10.255.0.1"],
                import_policy: "loopbacks",
                export_policy: "loopbacks",
                neighbors: { "10.255.0.1": { import_policy: "pe-01-loopback", export_policy: "own-loopback" } },
            },
        },
        bgp: {
            neighbors: {
                "pe-01": {
                    description: "pe-01, VPLS routes",
                    address: "10.255.0.1",
                    remote_as: 64500,
                    local_address: "10.255.0.3",
                    address_families: ["l2vpn-vpls"],
                },
                "pe-02": {
                    description: "pe-02, EVPN routes",
                    address: "10.255.0.2",
                    remote_as: 64500,
                    local_address: "10.255.0.3",
                    address_families: ["l2vpn-evpn"],
                },
            },
        },
        prefix_sets: {
            loopbacks: { prefixes: ["10.255.0.0/24", "2001:db8:100:ffff::/64"] },
        },
        policies: {
            loopbacks: [{ if: { prefix_set: "loopbacks" }, then: "accept" }, { then: "reject" }],
            "own-loopback": [{ if: { prefix: "10.255.0.3/32" }, then: "accept" }, { then: "reject" }],
            "pe-01-loopback": [{ if: { prefix: "10.255.0.1/32" }, then: "accept" }, { then: "reject" }],
        },
    },
});
