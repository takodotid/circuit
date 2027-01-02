/** The front shows 25 to 48 at the 25G ports, and the commands give them the numbers 1 to 24. */
export const models = {
    "RAX721-C-6C48": {
        ports: { qsfp: 6, sfp: 48 },
        spelling: {
            qsfp: "hundredgige 1/1/{n}",
            sfp: { "1-24": "tengigabitethernet 1/3/{n}", "25-48": "twenty-fivegige 1/2/{n-24}" },
        },
        speeds: { qsfp: ["40g", "100g"], sfp: { "1-24": ["1g", "10g"], "25-48": ["1g", "10g", "25g"] } },
    },
} as const;
