import { campus } from "../../circuit";

export default campus.device({
    name: "museum-02",
    site: "museum",
    role: "Galleries router",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "10.255.0.5", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("MUSEUM_02_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },

    interfaces: {
        ethernet: {
            "rj45-2": {
                description: "museum-01 10GE1/0/2, the fiber to the entrance hall",
                addresses: ["10.255.2.2/30"],
                link: { device: "museum-01", port: "sfp-2" },
            },
            "rj45-3": { description: "Galleries switch", addresses: ["10.4.1.1/24"] },
        },
        loopback: { loopback: { addresses: ["10.255.0.5/32"] } },
    },

    routing: {
        router_id: "10.255.0.5",
        ospf: {
            areas: {
                "0.0.0.0": { virtual_links: [{ transit_area_id: "0.0.0.2", router_id: "10.255.0.4" }], interfaces: {} },
                "0.0.0.2": { interfaces: { "rj45-2": { network: "point-to-point" } } },
                "0.0.0.3": {
                    ranges: [{ prefix: "10.4.0.0/16", advertise: true, cost: 50 }],
                    interfaces: { "rj45-3": { passive: true }, loopback: { passive: true } },
                },
            },
        },
    },
});
