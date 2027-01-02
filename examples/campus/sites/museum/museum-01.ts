import { campus } from "../../circuit";

export default campus.device({
    name: "museum-01",
    site: "museum",
    role: "Building router",
    platform: "vrp",
    model: "CE6855-48S6Q-HI",
    connection: { host: "10.255.1.4", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("MUSEUM_01_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },

    interfaces: {
        ethernet: {
            "sfp-1": { description: "Backbone VLAN, on the campus switches", access_vlan: "backbone" },
            "sfp-2": {
                description: "museum-02 ether2, the fiber to the galleries",
                access_vlan: "galleries",
                link: { device: "museum-02", port: "rj45-2" },
            },
            "sfp-3": { description: "Entrance hall switch", access_vlan: "entrance" },
            "sfp-4": { description: "Carrier's line to the depot", access_vlan: "depot" },
        },
        vlan_interface: {
            backbone: { vlan: "backbone", addresses: ["10.255.1.4/24"] },
            galleries: { vlan: "galleries", addresses: ["10.255.2.1/30"] },
            entrance: { vlan: "entrance", addresses: ["10.5.1.1/24"] },
            depot: { vlan: "depot", addresses: ["10.5.9.1/29"] },
        },
    },
    switching: {
        vlans: {
            backbone: { id: 100, description: "The campus backbone" },
            galleries: { id: 102, description: "The fiber to the galleries" },
            entrance: { id: 110, description: "The entrance hall" },
            depot: { id: 190, description: "The carrier's line to the depot" },
        },
    },

    routing: {
        router_id: "10.255.0.4",
        ospf: {
            areas: {
                "0.0.0.0": {
                    virtual_links: [{ transit_area_id: "0.0.0.2", router_id: "10.255.0.5" }],
                    interfaces: { backbone: { priority: 0 } },
                },
                "0.0.0.2": {
                    ranges: [{ prefix: "10.5.0.0/16", advertise: true, cost: 20 }],
                    interfaces: {
                        galleries: { network: "point-to-point" },
                        entrance: { passive: true },
                        depot: { network: "non-broadcast", neighbors: ["10.5.9.2"] },
                    },
                },
            },
        },
    },
});
