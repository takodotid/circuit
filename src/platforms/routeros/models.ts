export const models = {
    "CCR2216-1G-12XS-2XQ": {
        ports: { "100g": 2, "25g": 12, "1g": 1 },
        spelling: { "100g": "qsfp28-{n}-1", "25g": "sfp28-{n}", "1g": "ether{n}" },
        limits: { lag_members: 8, switch_port_ranges: 5 },
        switch_chip: "98DX8525",
    },
    "RB5009UG+S+": {
        ports: { "10g": 1, "2.5g": 1, "1g": { from: 2, to: 8 } },
        spelling: { "10g": "sfp-sfpplus{n}", "2.5g": "ether{n}", "1g": "ether{n}" },
        serial_console: false,
        switch_chip: "88E6393X",
    },
    CHR: {
        spelling: { virtual: "ether{n}" },
        virtual: true,
    },
} as const;
