export const as64500 = circuit({
    asn: 64500,
    prefixes: {
        ours: { v4: "198.51.100.0/24", v6: "2001:db8:100::/48" },
    },
    sites: {
        "pop-1": { description: "The first point of presence." },
        "pop-2": { description: "The second point of presence. It connects to the first and the third." },
        "pop-3": { description: "The third point of presence. It connects only to the second." },
    },
});
