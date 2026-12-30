import { blocksApart } from "./lib/checks";

export const as64500 = circuit({
    asn: 64500,
    prefixes: {
        ours: { v4: "198.51.100.0/24", v6: "2001:db8:100::/48" },
    },
    communities: {
        groups: { transit: { value: 1 }, exchange: { value: 2 } },
        learned_from_group: { code: 1 },
    },
    sites: {
        "dc-1": {
            description:
                "The data center. The edge router reflects routes to the routers of halls 2 and 3. Switch tor-01 is for tenants with some servers, tor-02 is for tenants with one server, and tor-03 is for tenants with a routed port. Carriers connect to switch mmr-01.",
        },
    },
    checks: {
        exports_end_in_reject: true,
        imports_end_in_accept_or_reject: true,
        same_vlan_ids: true,
        blocks_apart: blocksApart,
    },
});
