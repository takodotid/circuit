import { as64500 } from "../../circuit";

export default as64500.device({
    name: "ring-01",
    site: "north",
    role: "Metro router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.1.1.1", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("RING_01_PASSWORD") } },
    },
    management: { allow: ["10.1.0.0/16"], ssh: {} },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.1.1.1/24"] },
            "sfp-1": { description: "TV station, studio 1", access_vlan: "tv" },
            "sfp-2": { description: "Hospital, main site", access_vlan: "hospital" },
            "qsfp-1": {
                description: "ring-02 qsfp28-1-1",
                addresses: ["10.1.12.1/30"],
                link: { device: "ring-02", port: "qsfp-1" },
            },
            "qsfp-2": {
                description: "ring-03 qsfp28-2-1",
                addresses: ["10.1.13.1/30"],
                link: { device: "ring-03", port: "qsfp-2" },
            },
        },
        loopback: { loopback: { addresses: ["10.255.1.1/32"] } },
        pseudowire: {
            "pw-tv": { description: "TV station, to studio 2 at ring-03", peer: "10.255.1.3", pw_id: 401, access_vlan: "tv" },
            "pw-hospital": { description: "Hospital, to its clinic at ring-02", peer: "10.255.1.2", pw_id: 402, access_vlan: "hospital" },
        },
    },

    switching: {
        vlans: {
            tv: { id: 401, description: "TV station, studios 1 and 2" },
            hospital: { id: 402, description: "Hospital, main site and clinic" },
        },
    },

    routing: {
        router_id: "10.255.1.1",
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
            ldp: { lsr_id: "10.255.1.1", interfaces: ["qsfp-1", "qsfp-2"] },
            rsvp_te: {
                admin_groups: { "dark-fiber": 0, wave: 1, protected: 2, "low-latency": 3 },
                interfaces: {
                    "qsfp-1": { bandwidth: "40G", admin_groups: ["dark-fiber", "low-latency"] },
                    "qsfp-2": { bandwidth: "40G", admin_groups: ["dark-fiber"] },
                },
                tunnels: {
                    "ring-03": {
                        description: "TV station, to studio 2",
                        destination: "10.255.1.3",
                        bandwidth: "10G",
                        cspf: true,
                        admin_groups: { exclude_group: ["wave"] },
                        secondary_paths: {
                            "ring-03-around": {
                                explicit_path: [
                                    { address: "10.1.12.2", hop_type: "strict" },
                                    { address: "10.1.23.2", hop_type: "strict" },
                                ],
                                standby: true,
                            },
                        },
                        setup_priority: 0,
                        hold_priority: 0,
                        record_route: true,
                    },
                    "ring-02": {
                        description: "Hospital, to its clinic",
                        destination: "10.255.1.2",
                        bandwidth: "2G",
                        cspf: true,
                        admin_groups: { include_all_group: ["low-latency"] },
                        secondary_paths: {
                            "ring-02-around": { cspf: true, admin_groups: { exclude_group: ["low-latency"] } },
                        },
                    },
                },
            },
        },
    },
});
