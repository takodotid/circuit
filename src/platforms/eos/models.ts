export const models = {
    "DCS-7060CX-32S": {
        ports: { "100g": 32, "10g": { from: 33, to: 34 }, "1g": 1 },
        spelling: { "100g": "Ethernet{n}/1", "10g": "Ethernet{n}", "1g": "Management{n}" },
    },
} as const;
