import { as64500 } from "../../circuit";
import { members } from "../../members";

export default as64500.device({
    name: "rs-01",
    include: [members.parts],
    site: "ix-1",
    role: "Route server",
    platform: "frr",
    model: "Linux server",
    connection: { host: "10.0.0.11", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("RS_01_PASSWORD") } },
    },
    interfaces: {
        ethernet: {
            "10g-1": { description: "Peering LAN", addresses: ["203.0.113.1/24"] },
        },
    },
    routing: {
        router_id: "203.0.113.1",
        bgp: {},
        policies: {
            "members-export": [{ then: "accept" }],
        },
    },

    frr: {
        route_server_clients: ["cloudflare", "google"],
        log: { level: "informational" },
    },
});
