import { campus } from "../../circuit";

export default campus.device({
    name: "core-01",
    site: "data-center",
    role: "Core router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.0.1", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("CORE_01_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "sfp-1": { description: "Backbone VLAN, on the campus switches", addresses: ["10.255.1.1/24", "2001:db8:10:ff01::1/64"] },
            "sfp-2": { description: "Servers", addresses: ["10.2.0.1/24", "2001:db8:10:200::1/64"] },
        },
        loopback: { loopback: { addresses: ["10.255.0.1/32", "2001:db8:10:ffff::1/128"] } },
    },

    routing: {
        router_id: "10.255.0.1",
        static_routes: [{ prefix: "10.3.0.0/16", next_hop: "10.2.0.254", description: "Research labs, behind their own firewall" }],
        ospf: {
            address_families: ["ipv4", "ipv6"],
            redistribute: ["static"],
            areas: {
                "0.0.0.0": {
                    interfaces: {
                        "sfp-1": { priority: 255, cost: 10, bfd: true },
                        "sfp-2": { passive: true },
                        "mgmt-1": { passive: true },
                        loopback: { passive: true },
                    },
                },
            },
        },
    },
});
