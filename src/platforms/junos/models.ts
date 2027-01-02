export const models = {
    "QFX5100-48S-6Q": {
        ports: { "40g": { from: 48, to: 53 }, "10g": { from: 0, to: 47 }, "1g": { from: 0, to: 1 } },
        spelling: { "40g": "et-0/0/{n}", "10g": "xe-0/0/{n}", "1g": "em{n}" },
    },
} as const;
