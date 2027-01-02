export const models = {
    "FG-3700D": {
        ports: { qsfp: 4, sfp: { from: 5, to: 32 }, mgmt: 2 },
        spelling: { qsfp: "port{n}", sfp: "port{n}", mgmt: "mgmt{n}" },
        speeds: { qsfp: ["40g"], sfp: { "5-24": ["1g", "10g"], "25-32": ["10g"] }, mgmt: ["10m", "100m", "1g"] },
    },
} as const;
