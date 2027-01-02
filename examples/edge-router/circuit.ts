import { importsFiltered } from "./lib/checks";

export const as64500 = circuit({
    asn: 64500,
    prefixes: {
        ours: { v4: "198.51.100.0/24", v6: "2001:db8:100::/48" },
    },
    communities: {
        groups: { transit: { value: 1 }, exchange: { value: 2 } },
        learned_from_group: { code: 1 },
        learned_from_as: { code: 3 },
    },
    sites: {
        "pop-1": {
            description:
                "The first point of presence. One router connects to an IP transit and an internet exchange, and a broadband gateway connects the homes.",
        },
        "pop-2": {
            description:
                "The second point of presence. One router connects to a different internet exchange, a transit customer, and some servers. A small router gives access to them if the network fails.",
        },
        "pop-3": {
            description: "The third point of presence. One router connects the homes of an apartment block to pop-1.",
        },
        "office-1": {
            description: "The office. Its router connects to the OLT of pop-1.",
        },
    },
    // #region models
    models: {
        routeros: {
            RB760iGS: {
                ports: { rj45: 5, sfp: 1 },
                spelling: { rj45: "ether{n}", sfp: "sfp{n}" },
                switch_chip: "MT7621",
                serial_console: false,
            },
        },
        junos: {
            "QFX5200-32C": {
                ports: { qsfp: { from: 0, to: 31 } },
                spelling: { qsfp: "et-0/0/{n}" },
            },
            "EX4300-48MP": {
                ports: { rj45: { from: 0, to: 47 }, sfp: { from: 0, to: 3 } },
                spelling: { rj45: { "0-23": "ge-0/0/{n}", "24-47": "mge-0/0/{n}" }, sfp: "xe-0/2/{n}" },
                speeds: {
                    rj45: { "0-23": ["10m", "100m", "1g"], "24-47": ["100m", "1g", "2.5g", "5g", "10g"] },
                    sfp: ["1g", "10g"],
                },
            },
        },
    },
    // #endregion models
    checks: {
        exports_end_in_reject: true,
        imports_end_in_accept_or_reject: true,
        // #region untrusted-vlans
        untrusted_vlans: { filtering_devices: ["edge-01"] },
        // #endregion untrusted-vlans
        imports_filtered: importsFiltered,
    },
});
