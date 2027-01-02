import { as64500 } from "../../circuit";

export default as64500.device({
    name: "core-01",
    site: "north",
    role: "Core router",
    platform: "junos",
    model: "QFX5100-48S-6Q",
    connection: { host: "10.0.1.1", user: "netops" },

    system: {
        users: {
            root: { role: "admin", password: secret("CORE_01_ROOT_PASSWORD") },
            netops: { role: "admin", password: secret("CORE_01_PASSWORD") },
        },
    },
    management: { allow: ["10.0.0.0/16"], ssh: {} },

    interfaces: {
        ethernet: {
            "mgmt-0": { description: "Management", addresses: ["10.0.1.1/24"] },
            "qsfp-48": { description: "core-02 port1", addresses: ["10.0.12.1/30"], link: { device: "core-02", port: "qsfp-1" } },
            "qsfp-49": { description: "edge-11 et-0/0/48", addresses: ["10.0.11.1/30"] },
            "sfp-0": { description: "Hurricane Electric", addresses: ["203.0.113.2/30"] },
        },
        loopback: { loopback: { addresses: ["10.255.1.1/32"] } },
    },

    routing: {
        router_id: "10.255.1.1",
        static_routes: [{ prefix: as64500.prefixes.ours.v4, blackhole: true }],
        isis: {
            net: "49.0001.0102.5500.1001.00",
            level_capability: "level-1-2",
            address_families: ["ipv4"],
            authentication: { algorithm: "hmac-md5", key: secret("ISIS_KEY") },
            interfaces: {
                loopback: { passive: true },
                "qsfp-48": { network: "point-to-point", metric: 100 },
                "qsfp-49": { network: "point-to-point", metric: 100, bfd: true },
            },
        },
        bgp: {
            asn: 65001,
            confederation: { identifier: 64500, member_as: [65002] },
            originated_prefixes: [as64500.prefixes.ours.v4],
            neighbors: {
                "core-02": { address: "10.0.12.2", remote_as: 65002, import_policy: "backbone", export_policy: "backbone" },
                "edge-11": {
                    address: "10.255.1.11",
                    remote_as: 65001,
                    local_address: "10.255.1.1",
                    import_policy: "backbone",
                    export_policy: "backbone",
                },
                "hurricane-electric": {
                    address: "203.0.113.1",
                    remote_as: 6939,
                    description: "Hurricane Electric, IP transit",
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
            sanity: presets.bgp_sanity,
            backbone: [{ then: "accept" }],
            "transit-import": [
                { call: "sanity" },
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
});
