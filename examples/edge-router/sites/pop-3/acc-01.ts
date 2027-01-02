import { as64500 } from "../../circuit";

export default as64500.device({
    name: "acc-01",
    site: "pop-3",
    role: "Access router",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "198.51.100.110", user: "operator" },

    system: {
        timezone: "Asia/Jakarta",
        ntp: { servers: ["pool.ntp.org"] },
        users: { operator: { role: "admin", password: secret("ACC_01_PASSWORD") } },
        certificates: {
            "as64500-vpn-ca": {
                certificate_file: "certificates/as64500-vpn-ca.pem",
                crl_url: "http://pki.example.com/as64500-vpn-ca.crl",
            },
            "acc-01": { certificate_file: "certificates/acc-01.pem", private_key: secretFile("certificates/acc-01.key") },
        },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },

    interfaces: {
        ethernet: {
            "sfp-1": { description: "bng-01", addresses: ["198.51.100.110/30"] },
            "rj45-2": {
                description: "Apartment block",
                addresses: ["100.64.128.1/24"],
                rate_limit: { per_prefix: { ipv4: 32, ipv6: 56, input: "20M", output: "100M" } },
            },
        },
    },
    routing: {
        static_routes: [{ prefix: presets.default_routes.ipv4, next_hop: "198.51.100.109", description: "bng-01" }],
    },

    services: {
        dhcp_relay: {
            "block-a": { interface: "rj45-2", servers: ["198.51.100.109"], relay_agent_information: true },
        },
        ipsec_remote_access: {
            technicians: {
                description: "The apartment block's technicians",
                local_address: "198.51.100.110",
                pool: ["10.0.9.10", "10.0.9.50"],
                traffic_selectors: [{ local_prefix: "100.64.128.0/24" }],
                certificate: "acc-01",
                ca_certificate: "as64500-vpn-ca",
                ike: { ...presets.ipsec_rfc8247, lifetime: 28800 },
                esp: { encryption: "aes-256-cbc", integrity: "hmac-sha2-256-128", lifetime: 3600 },
            },
        },
    },
});
