import { as64500 } from "../circuit";

export const google = {
    parts: {
        "rs-01": as64500.part("device", {
            routing: {
                bgp: {
                    neighbors: {
                        google: {
                            address: "203.0.113.12",
                            remote_as: 15169,
                            description: "Google",
                            password: secret("GOOGLE_BGP_PASSWORD"),
                            import_policy: "google-import",
                            export_policy: "members-export",
                            max_prefixes: 100,
                        },
                    },
                },
                prefix_sets: { google: { prefixes: ["198.51.100.0/24"] } },
                policies: {
                    "google-import": [{ if: { prefix_set: "google" }, then: "accept" }, { then: "reject" }],
                },
            },
            frr: { route_server_clients: ["google"] },
        }),
    },
};
