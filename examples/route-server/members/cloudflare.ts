import { as64500 } from "../circuit";

export const cloudflare = {
    parts: {
        "rs-01": as64500.part("device", {
            routing: {
                bgp: {
                    neighbors: {
                        cloudflare: {
                            address: "203.0.113.11",
                            remote_as: 13335,
                            description: "Cloudflare",
                            password: secret("CLOUDFLARE_BGP_PASSWORD"),
                            import_policy: "cloudflare-import",
                            export_policy: "members-export",
                            max_prefixes: 100,
                        },
                    },
                },
                prefix_sets: { cloudflare: { prefixes: ["192.0.2.0/24"] } },
                policies: {
                    "cloudflare-import": [{ if: { prefix_set: "cloudflare" }, then: "accept" }, { then: "reject" }],
                },
            },
            frr: { route_server_clients: ["cloudflare"] },
        }),
    },
};
