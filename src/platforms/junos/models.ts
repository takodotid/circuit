export const models = {
    "QFX5100-48S-6Q": {
        ports: { qsfp: { from: 48, to: 53 }, sfp: { from: 0, to: 47 }, mgmt: { from: 0, to: 1 } },
        spelling: { qsfp: "et-0/0/{n}", sfp: "xe-0/0/{n}", mgmt: "em{n}" },
        speeds: { qsfp: ["40g"], sfp: ["100m", "1g", "10g"], mgmt: ["10m", "100m", "1g"] },
    },
} as const;
