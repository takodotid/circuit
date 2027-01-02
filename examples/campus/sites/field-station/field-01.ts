import { campus, classes } from "../../circuit";

export default campus.device({
    name: "field-01",
    site: "field-station",
    role: "Field station router",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "10.255.0.3", user: "operator" },

    system: {
        users: { operator: { role: "admin", password: secret("FIELD_01_PASSWORD") } },
        certificates: {
            "campus-ipsec-ca": {
                certificate_file: "certificates/campus-ipsec-ca.pem",
                crl_url: "http://pki.campus.example/campus-ipsec-ca.crl",
            },
            "field-01": { certificate_file: "certificates/field-01.pem", private_key: secretFile("certificates/field-01.key") },
        },
    },
    management: { allow: ["10.0.0.0/24"], ssh: {} },

    interfaces: {
        ethernet: {
            "rj45-2": {
                description: "library-01 ether2",
                addresses: ["10.1.3.2/30"],
                link: { device: "library-01", port: "rj45-2" },
                qos_trust: ["dscp"],
            },
            "rj45-3": { description: "Radio to the observatory and the boathouse", addresses: ["10.1.4.1/28"], scheduler: "radio" },
            "rj45-4": { description: "Carrier's line to the farm", addresses: ["10.1.5.1/29"], qos_trust: ["dscp"] },
        },
        loopback: { loopback: { addresses: ["10.255.0.3/32"] } },
    },

    routing: {
        router_id: "10.255.0.3",
        ospf: {
            areas: {
                "0.0.0.1": {
                    type: "stub",
                    interfaces: {
                        "rj45-2": { network: "point-to-point" },
                        "rj45-3": {
                            network: "point-to-multipoint",
                            authentication: { algorithm: "hmac-sha-256", key_id: 1, key: secret("OSPF_RADIO_KEY") },
                        },
                        "rj45-4": { network: "non-broadcast", neighbors: ["10.1.5.2"], hello_interval: 30, dead_interval: 120, cost: 100 },
                        loopback: { passive: true },
                    },
                },
            },
        },
    },

    firewall: {
        ipsec: {
            observatory: {
                description: "The observatory's router, over the radio",
                local_address: "10.1.4.1",
                remote_address: "10.1.4.2",
                traffic_selectors: [{ local_prefix: "10.2.0.0/24", remote_prefix: "10.1.8.0/24" }],
                pre_shared_key: secret("OBSERVATORY_IPSEC_KEY"),
                ike: { ...presets.ipsec_rfc8247, lifetime: 28800 },
                esp: { encryption: "aes-256-cbc", integrity: "hmac-sha2-256-128", pfs_group: 14, lifetime: 3600 },
                liveness_check: false,
            },
            farm: {
                description: "The farm's router, over the carrier's line",
                local_address: "10.1.5.1",
                remote_address: "10.1.5.2",
                traffic_selectors: [{ local_prefix: "10.2.0.0/24", remote_prefix: "10.1.6.0/24" }],
                certificate: "field-01",
                ca_certificate: "campus-ipsec-ca",
                ike: { ...presets.ipsec_rfc8247, lifetime: 28800 },
                esp: { encryption: "aes-256-gcm", pfs_group: 19, lifetime: 3600 },
            },
        },
    },

    // #region queues
    qos: {
        classes,
        default_class: "best-effort",
        schedulers: {
            radio: {
                rate: "95M",
                queues: [
                    { class: "network", priority: "strict", max: "5M" },
                    { class: "voice", priority: "strict", max: "20M" },
                    { class: "video", share: 40, depth_packets: 50 },
                    { class: "best-effort", share: 50, depth_packets: 200, red: { min_threshold_percent: 30, max_threshold_percent: 90 } },
                    { class: "bulk", share: 10, depth_packets: 100 },
                ],
            },
        },
    },
    // #endregion queues
});
