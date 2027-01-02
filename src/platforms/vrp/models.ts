export const models = {
    "CE6855-48S6Q-HI": {
        ports: { sfp: 48, qsfp: 6 },
        spelling: { sfp: "10GE1/0/{n}", qsfp: "40GE1/0/{n}" },
        speeds: { sfp: ["1g", "10g"], qsfp: ["40g"] },
    },
} as const;
