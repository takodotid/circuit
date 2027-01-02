import { as64500 } from "../../circuit";

export default as64500.device({
    name: "oob-01",
    site: "pop-2",
    role: "Out-of-band router",
    platform: "routeros",
    model: "RB760iGS",
    connection: { host: "10.0.1.254", user: "netops" },

    system: {
        timezone: "Europe/Amsterdam",
        dns: { servers: ["198.51.100.53"] },
        ntp: { servers: ["pool.ntp.org"] },
        users: { netops: { role: "admin", password: secret("OOB_01_PASSWORD") } },
    },
    management: { allow: ["10.0.0.0/16", "192.0.2.64/28"], ssh: {} },

    interfaces: {
        ethernet: {
            "rj45-1": { description: "KPN", addresses: ["203.0.113.202/30"] },
            "rj45-2": { description: "Management", addresses: ["10.0.1.254/24"] },
        },
    },
    routing: {
        static_routes: [{ prefix: presets.default_routes.ipv4, next_hop: "203.0.113.201", description: "KPN" }],
    },
});
