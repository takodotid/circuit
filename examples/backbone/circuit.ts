export const as64500 = circuit({
    asn: 64500,
    prefixes: {
        ours: { v4: "198.51.100.0/24", v6: "2001:db8:100::/48" },
    },
    sites: {
        north: { description: "The north region is member AS 65001 of the confederation. It gets transit from Hurricane Electric." },
        south: { description: "The south region is member AS 65002 of the confederation. It gets transit from Cogent." },
    },
    checks: {
        imports_end_in_accept_or_reject: true,
    },
});
