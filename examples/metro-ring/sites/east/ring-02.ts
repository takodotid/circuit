import { as64500 } from "../../circuit";

export default as64500.device({
    name: "ring-02",
    site: "east",
    role: "Metro router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.1.2.1", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("RING_02_PASSWORD") } },
    },
    management: { allow: ["10.1.0.0/16"], ssh: {} },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.1.2.1/24"] },
            "sfp-1": { description: "Hospital, clinic", access_vlan: "hospital" },
            "qsfp-1": {
                description: "ring-01 qsfp28-1-1",
                addresses: ["10.1.12.2/30"],
                link: { device: "ring-01", port: "qsfp-1" },
            },
            "qsfp-2": {
                description: "ring-03 qsfp28-1-1",
                addresses: ["10.1.23.1/30"],
                link: { device: "ring-03", port: "qsfp-1" },
            },
        },
        loopback: { loopback: { addresses: ["10.255.1.2/32"] } },
        pseudowire: {
            "pw-hospital": {
                description: "Hospital, to its main site at ring-01",
                peer: "10.255.1.1",
                pw_id: 402,
                access_vlan: "hospital",
            },
        },
    },

    switching: {
        vlans: {
            hospital: { id: 402, description: "Hospital, main site and clinic" },
        },
    },

    routing: {
        router_id: "10.255.1.2",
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
            ldp: { lsr_id: "10.255.1.2", interfaces: ["qsfp-1", "qsfp-2"] },
            rsvp_te: {
                admin_groups: { "dark-fiber": 0, wave: 1, protected: 2, "low-latency": 3 },
                interfaces: {
                    "qsfp-1": { bandwidth: "40G", admin_groups: ["dark-fiber", "low-latency"] },
                    "qsfp-2": { bandwidth: "40G", admin_groups: ["wave", "protected"] },
                },
                tunnels: {
                    "ring-01": {
                        description: "Hospital, to its main site",
                        destination: "10.255.1.1",
                        bandwidth: "2G",
                        cspf: true,
                        admin_groups: { include_any_group: ["low-latency", "protected"] },
                    },
                },
            },
        },
    },
});
