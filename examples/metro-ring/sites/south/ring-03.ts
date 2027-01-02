import { as64500 } from "../../circuit";

export default as64500.device({
    name: "ring-03",
    site: "south",
    role: "Metro router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.1.3.1", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("RING_03_PASSWORD") } },
    },
    management: { allow: ["10.1.0.0/16"], ssh: {} },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.1.3.1/24"] },
            "sfp-1": { description: "TV station, studio 2", access_vlan: "tv" },
            "qsfp-1": {
                description: "ring-02 qsfp28-2-1",
                addresses: ["10.1.23.2/30"],
                link: { device: "ring-02", port: "qsfp-2" },
            },
            "qsfp-2": {
                description: "ring-01 qsfp28-2-1",
                addresses: ["10.1.13.2/30"],
                link: { device: "ring-01", port: "qsfp-2" },
            },
        },
        loopback: { loopback: { addresses: ["10.255.1.3/32"] } },
        pseudowire: {
            "pw-tv": { description: "TV station, to studio 1 at ring-01", peer: "10.255.1.1", pw_id: 401, access_vlan: "tv" },
        },
    },

    switching: {
        vlans: {
            tv: { id: 401, description: "TV station, studios 1 and 2" },
        },
    },

    routing: {
        router_id: "10.255.1.3",
        ospf: {
            areas: {
                "0.0.0.0": {
                    traffic_engineering: true,
                    interfaces: {
                        loopback: { passive: true },
                        "qsfp-1": { network: "point-to-point" },
                        "qsfp-2": { network: "point-to-point" },
                    },
                },
            },
        },
        mpls: {
            ldp: { lsr_id: "10.255.1.3", interfaces: ["qsfp-1", "qsfp-2"] },
            rsvp_te: {
                admin_groups: { "dark-fiber": 0, wave: 1, protected: 2, "low-latency": 3 },
                interfaces: {
                    "qsfp-1": { bandwidth: "40G", admin_groups: ["wave", "protected"] },
                    "qsfp-2": { bandwidth: "40G", admin_groups: ["dark-fiber"] },
                },
                tunnels: {
                    "ring-01": {
                        description: "TV station, to studio 1",
                        destination: "10.255.1.1",
                        bandwidth: "10G",
                        explicit_path: [
                            { address: "10.1.23.1", hop_type: "strict" },
                            { address: "10.1.12.1", hop_type: "strict" },
                        ],
                        secondary_paths: {
                            "ring-01-fiber": { cspf: true, admin_groups: { include_all_group: ["dark-fiber"] } },
                            "ring-01-protected": { cspf: true, admin_groups: { include_any_group: ["dark-fiber", "protected"] } },
                        },
                    },
                },
            },
        },
    },
});
