import { campus, classes } from "../../circuit";

export default campus.device({
    name: "library-01",
    site: "library",
    role: "Building router",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "10.0.0.2", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("LIBRARY_01_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },

    interfaces: {
        ethernet: {
            "rj45-1": { description: "Management", addresses: ["10.0.0.2/24"] },
            // #region trust
            "sfp-1": {
                description: "Backbone VLAN, on the campus switches",
                addresses: ["10.255.1.2/24", "2001:db8:10:ff01::2/64"],
                qos_trust: ["dscp"],
            },
            "rj45-2": {
                description: "field-01 ether2",
                addresses: ["10.1.3.1/30"],
                link: { device: "field-01", port: "rj45-2" },
                qos_trust: ["dscp"],
            },
            // #endregion trust
            "rj45-3": { description: "Library switch", trunk_vlans: ["reading-rooms", "archive", "guests"] },
        },
        vlan_interface: {
            "reading-rooms": {
                vlan: "reading-rooms",
                addresses: ["10.1.1.1/24", "2001:db8:10:101::1/64"],
                ipv6_ra: true,
                scheduler: "wifi",
                qos_trust: ["pcp"],
            },
            archive: { vlan: "archive", addresses: ["10.1.200.1/24"] },
            // #region per-prefix
            guests: {
                vlan: "guests",
                addresses: ["10.1.2.1/24", "2001:db8:10:102::1/64"],
                ipv6_ra: true,
                rate_limit: { input: "50M", output: "200M", per_prefix: { ipv4: 32, ipv6: 128, input: "5M", output: "20M" } },
            },
            // #endregion per-prefix
        },
        loopback: { loopback: { addresses: ["10.255.0.2/32", "2001:db8:10:ffff::2/128"] } },
    },
    switching: {
        vlans: {
            "reading-rooms": { id: 11, description: "Reading rooms' Wi-Fi" },
            archive: { id: 12, description: "The archive's scanners" },
            guests: { id: 13, description: "Visitors' Wi-Fi" },
        },
    },

    routing: {
        router_id: "10.255.0.2",
        ospf: {
            address_families: ["ipv4", "ipv6"],
            areas: {
                "0.0.0.0": { interfaces: { "sfp-1": { priority: 0, cost: 10, bfd: true }, loopback: { passive: true } } },
                "0.0.0.1": {
                    type: "stub",
                    no_summaries: true,
                    stub_default_cost: 10,
                    ranges: [
                        { prefix: "10.1.0.0/17", advertise: true },
                        { prefix: "2001:db8:10:100::/56", advertise: true },
                        { prefix: "10.1.128.0/17", advertise: false },
                    ],
                    interfaces: {
                        "reading-rooms": { passive: true },
                        archive: { passive: true },
                        guests: { passive: true },
                        "rj45-2": { network: "point-to-point" },
                    },
                },
            },
        },
    },

    qos: {
        // #region class
        marking: [{ description: "Software updates", if: { src: ["10.2.0.30/32", "2001:db8:10:200::30/128"] }, then: { class: "bulk" } }],
        // #endregion class
        // #region pcp
        classes: { ...classes, voice: { dscp: ["ef"], pcp: [5] } },
        // #endregion pcp
        default_class: "best-effort",
        schedulers: {
            wifi: {
                rate: "300M",
                queues: [
                    { class: "network", priority: "strict", max: "5M" },
                    { class: "voice", priority: "strict", max: "30M" },
                    { class: "video", share: 30 },
                    { class: "best-effort", share: 60 },
                    { class: "bulk", share: 10 },
                ],
            },
        },
    },
});
