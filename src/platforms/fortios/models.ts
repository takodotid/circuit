export const models = {
    "FG-3700D": {
        ports: { "40g": 4, "10g": { from: 5, to: 32 }, "1g": 2 },
        spelling: { "40g": "port{n}", "10g": "port{n}", "1g": "mgmt{n}" },
    },
} as const;
