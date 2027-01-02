export const models = {
    "DCS-7060CX-32S": {
        ports: { qsfp: 32, sfp: { from: 33, to: 34 }, mgmt: 1 },
        spelling: { qsfp: "Ethernet{n}/1", sfp: "Ethernet{n}", mgmt: "Management{n}" },
        speeds: { qsfp: ["40g", "100g"], sfp: ["1g", "10g"], mgmt: ["10m", "100m", "1g"] },
    },
} as const;
