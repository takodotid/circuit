import { as64500 } from "../../circuit";
import { dc_1 } from "./site";

export default as64500.device({
    name: "tor-03",
    site: "dc-1",
    role: "Top-of-rack switch",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { host: "10.0.0.13", user: "netops" },

    system: {
        timezone: dc_1.timezone,
        users: { netops: { role: "admin", password: secret("TOR_03_PASSWORD") } },
        cpu_protection: { arp: { pps: 1000 } },
        unsupported_transceivers: { licensee: secret("ARISTA_TRANSCEIVER_LICENSEE"), key: secret("ARISTA_TRANSCEIVER_KEY") },
    },
    management: { allow: [dc_1.addresses.management], ssh: {} },
    monitoring: {
        flow_export: { protocol: "sflow", collectors: [{ address: "10.0.0.31", port: 6343 }], sampling: 16_384 },
    },
    firewall: {
        filter: {
            input: {
                default_action: "drop",
                rules: [
                    { description: "SSH", if: { src: dc_1.addresses.management, protocol: "tcp", dst_port: 22 }, then: "accept" },
                    { description: "Ping", if: { protocol: "icmp" }, then: "accept" },
                ],
            },
        },
    },

    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Management", addresses: [dc_1.addresses.tor_03] },
            "sfp-33": {
                description: "edge-01 sfp28-8",
                addresses: ["198.51.100.113/31", "2001:db8:100:4::2/64"],
                link: { device: "edge-01", port: "sfp-8" },
            },
            "qsfp-1": {
                description: "Server of a routed tenant",
                addresses: ["198.51.100.96/31", "2001:db8:100:10::1/64"],
                ipv6_ra: true,
                rate_limit: { input: { cir: "1G", bc: 1_250_000, pir: "2G", be: 2_500_000, exceed: { dscp: "af12" } } },
            },
            "qsfp-2": { description: "Server of a routed tenant", addresses: ["198.51.100.98/31", "2001:db8:100:11::1/64"], ipv6_ra: true },
        },
    },
    switching: { lldp: true },

    routing: {
        static_routes: [
            { prefix: presets.default_routes.ipv4, next_hop: "198.51.100.112" },
            { prefix: presets.default_routes.ipv6, next_hop: "2001:db8:100:4::1" },
        ],
    },
});
