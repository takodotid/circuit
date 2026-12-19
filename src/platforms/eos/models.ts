// `{n}` is a port's place in its class. `{n+32}` shifts it, because the platform numbers every front port in one run. A QSFP port is named by its first lane, `/1`, as EOS prints it when the port is not broken out. The out-of-band management port is the `1g` class.
export const models = {
    "DCS-7060CX-32S": {
        ports: { "100g": 32, "10g": 2, "1g": 1 },
        spelling: { "100g": "Ethernet{n}/1", "10g": "Ethernet{n+32}", "1g": "Management{n}" },
    },
} as const;
