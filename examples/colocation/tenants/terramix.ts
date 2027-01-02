// To add a tenant, copy this file, and add the copy to `index.ts`.
const vlans = literal({
    "terramix-internet": { id: 1001, description: "Tenant terramix internet" },
    "terramix-private": { id: 2001, description: "Tenant terramix private" },
});

export const terramix = {
    parts: {
        "edge-01": part("device", {
            switching: { vlans },
            interfaces: {
                ethernet: {
                    "qsfp-1": { trunk_vlans: ["terramix-internet", "terramix-private"] },
                    "sfp-7": {
                        description: "Terramix second site, over a carrier",
                        trunk_vlans: ["terramix-private"],
                        vlan_translation: [{ from: 3001, to: "terramix-private" }],
                    },
                    "sfp-4": {
                        description: "Terramix private circuit",
                        addresses: ["10.20.255.1/30"],
                        vrf: "terramix",
                        rate_limit: { input: "1G", output: { cir: "1G", bc: 1_250_000 } },
                    },
                },
                vlan_interface: {
                    "terramix-internet": {
                        vlan: "terramix-internet",
                        description: "Tenant terramix",
                        addresses: ["198.51.100.9/29", "2001:db8:100:1::1/64"],
                        rate_limit: { input: { cir: "10G", bc: 12_500_000 }, output: { cir: "10G", bc: 12_500_000 } },
                        ipv6_ra: {
                            prefixes: [{ prefix: "2001:db8:100:1::/64", valid_lifetime: 604_800, preferred_lifetime: 86_400 }],
                            dns_servers: ["2001:db8:100::53"],
                            other_config: true,
                        },
                    },
                    "terramix-private": {
                        vlan: "terramix-private",
                        description: "Tenant terramix private",
                        addresses: ["10.20.0.1/24"],
                        vrf: "terramix",
                    },
                },
            },
            services: { dhcpv6_server: { "terramix-internet": { interface: "terramix-internet", dns: ["2001:db8:100::53"] } } },
            routing: {
                vrfs: { terramix: { description: "Tenant terramix private" } },
                vrf_imports: [
                    { from: "services", to: "terramix", policy: "monitoring-network" },
                    { from: "terramix", to: "services", policy: "terramix-private-network" },
                ],
                bgp: {
                    originated_prefixes: ["10.20.0.0/24"],
                    neighbors: {
                        "terramix-private": {
                            address: "10.20.255.2",
                            remote_as: 274016,
                            description: "Terramix, over its private circuit",
                            vrf: "terramix",
                            import_policy: "terramix-private-import",
                            export_policy: "terramix-private-network",
                        },
                    },
                },
                prefix_sets: { "terramix-private": { prefixes: ["10.16.0.0/12"] } },
                policies: {
                    "terramix-private-import": [{ if: { prefix_set: "terramix-private" }, then: "accept" }, { then: "reject" }],
                    "terramix-private-network": [{ if: { prefix: "10.20.0.0/24" }, then: "accept" }, { then: "reject" }],
                    "monitoring-network": [{ if: { prefix: "10.0.5.0/24" }, then: "accept" }, { then: "reject" }],
                },
            },
        }),
        "tor-01": part("device", {
            switching: { vlans },
            interfaces: {
                ethernet: {
                    "qsfp-1": { trunk_vlans: ["terramix-internet", "terramix-private"] },
                    "sfp-1": { description: "terramix server 1", trunk_vlans: ["terramix-internet", "terramix-private"] },
                    "sfp-2": { description: "terramix server 2", trunk_vlans: ["terramix-internet", "terramix-private"] },
                },
            },
        }),
    },
    rules: {
        edge_acl: part("acl", [
            {
                description: "terramix: UDP above 1G",
                if: { vlan: ["transit", "exchange"], protocol: "udp", dst: "198.51.100.8/29" },
                then: "accept",
                rate: "1G",
            },
        ]),
    },
};
