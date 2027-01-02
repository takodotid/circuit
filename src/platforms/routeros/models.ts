export const models = {
    "CCR2216-1G-12XS-2XQ": {
        ports: { qsfp: 2, sfp: 12, mgmt: 1 },
        spelling: { qsfp: "qsfp28-{n}-1", sfp: "sfp28-{n}", mgmt: "ether{n}" },
        speeds: { qsfp: ["40g", "50g", "100g"], sfp: ["1g", "2.5g", "10g", "25g"], mgmt: ["10m", "100m", "1g"] },
        limits: { lag_members: 8, switch_port_ranges: 5 },
        switch_chip: "98DX8525",
    },
    "RB5009UG+S+": {
        ports: { sfp: 1, rj45: 8 },
        spelling: { sfp: "sfp-sfpplus{n}", rj45: "ether{n}" },
        speeds: {
            sfp: ["1g", "2.5g", "10g"],
            rj45: { "1": ["1g", "2.5g"], "2-8": ["10m", "100m", "1g"] },
        },
        serial_console: false,
        switch_chip: "88E6393X",
    },
    CHR: {
        spelling: { virtual: "ether{n}" },
        virtual: true,
    },
} as const;
