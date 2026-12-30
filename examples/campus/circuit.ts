export const campus = circuit({
    sites: {
        "data-center": { description: "The data center. It has the core router and the servers." },
        library: { description: "The library. It has a router, the reading rooms, and the archive." },
        museum: { description: "The museum. It has two routers, and one of them is in the galleries." },
        "field-station": {
            description:
                "The field station. It has a router, a radio link to the observatory and the boathouse, and a carrier line to the farm.",
        },
    },
});

// #region classes
export const classes = literal({
    network: { dscp: ["cs6", "cs7"] },
    voice: { dscp: ["ef"] },
    video: { dscp: ["af41", "af42", "af43"] },
    "best-effort": { dscp: ["cs0"] },
    bulk: { dscp: ["cs1", "le"] },
});
// #endregion classes
