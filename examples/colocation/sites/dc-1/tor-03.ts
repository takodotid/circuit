// The routed top-of-rack switch, for tenants who rent a routed port: each server is a /31 and a /64 of its own, which the switch routes to the router. Hosts on the port make their own IPv6 addresses from its router advertisements.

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
        // No user admin: Circuit removes the one EOS comes with, which has no password.
        users: { netops: { role: "admin", password: secret("TOR_03_PASSWORD") } },
        // A server that floods ARP would keep the switch's CPU from its routes, so ARP reaches the CPU at 1000 packets a second at most.
        cpu_protection: { arp: { pps: 1000 } },
    },
    management: { allow: [dc_1.addresses.management], ssh: {} },
    monitoring: {
        // One packet in 16384 goes to the collector, which shows each tenant's traffic.
        flow_export: { protocol: "sflow", collectors: [{ address: "10.0.0.31", port: 6343 }], sampling: 16_384 },
    },
    firewall: {
        filter: {
            // The switch itself answers SSH from the management network, and ping.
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
            "1g-1": { description: "Management", addresses: [dc_1.addresses.tor_03] },
            "10g-1": {
                description: "edge-01 sfp28-8",
                addresses: ["198.51.100.113/31", "2001:db8:100:4::2/64"],
                link: { device: "edge-01", port: "25g-8" },
            },
            "100g-1": {
                description: "Server of a routed tenant",
                addresses: ["198.51.100.96/31", "2001:db8:100:10::1/64"],
                ipv6_ra: true,
                // The tenant buys 1 Gbit/s and may burst to 2 Gbit/s: what it sends above 1 Gbit/s leaves marked AF12, and above 2 Gbit/s is dropped.
                rate_limit: { input: { cir: "1G", bc: 1_250_000, pir: "2G", be: 2_500_000, exceed: { dscp: "af12" } } },
            },
            "100g-2": { description: "Server of a routed tenant", addresses: ["198.51.100.98/31", "2001:db8:100:11::1/64"], ipv6_ra: true },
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
