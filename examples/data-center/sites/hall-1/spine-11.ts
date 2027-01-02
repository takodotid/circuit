import { dc } from "../../circuit";

export default dc.device({
    name: "spine-11",
    site: "hall-1",
    role: "Spine switch",
    platform: "vrp",
    model: "CE6855-48S6Q-HI",
    connection: { host: "10.0.0.11", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("SPINE_11_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },

    interfaces: {
        ethernet: {
            "qsfp-1": {
                description: "leaf-11 40GE1/0/1",
                addresses: ["10.1.0.1/30", "2001:db8:1::1/64"],
                link: { device: "leaf-11", port: "qsfp-1" },
            },
            "qsfp-2": { description: "spine-21 40GE1/0/2, in hall 2", addresses: ["10.255.0.1/30", "2001:db8:ff::1/64"] },
            "sfp-48": { description: "Management", access_vlan: "mgmt" },
        },
        vlan_interface: {
            mgmt: { vlan: "mgmt", addresses: ["10.0.0.11/24"] },
        },
    },
    switching: {
        vlans: {
            mgmt: { id: 10, description: "Management" },
        },
        reserved_vlans: { min: 4000, max: 4063 },
    },

    routing: {
        bfd: { interval: 100, multiplier: 3 },
        prefix_sets: { "hall-2": { prefixes: ["10.2.0.0/16", "2001:db8:2::/48"] } },
        policies: {
            "hall-2": [{ description: "Hall 2's networks", if: { prefix_set: "hall-2" }, then: "accept" }, { then: "reject" }],
        },
        isis: {
            net: "49.0001.0100.0000.0011.00",
            level_capability: "level-1-2",
            address_families: ["ipv4", "ipv6"],
            multi_topology: true,
            levels: {
                1: { authentication: { algorithm: "hmac-sha-256", key_id: 1, key: secret("ISIS_HALL_1_KEY") } },
                2: { authentication: { algorithm: "hmac-sha-256", key_id: 2, key: secret("ISIS_SPINE_KEY") } },
            },
            interfaces: {
                "qsfp-1": { metric: 10, bfd: true },
                "qsfp-2": { metric: 100, bfd: true },
            },
            level2_to_level1: { import_policy: "hall-2" },
        },
    },
});
