export type Run = { validate: string; diff?: string };

const AS_NUMBERS = { Fastly: 54113, Cloudflare: 13335 };

export const RUNS: Record<string, Run> = {
    [`${AS_NUMBERS.Fastly}|10g-2`]: {
        validate: "✔ 2 device(s), no errors.",
        diff: "$ circuit diff ix-sw-02\nix-sw-02: 15 command(s) in 1 step(s)\n  interface 10GE1/0/2\n    - shutdown\n    + description Fastly, AS54113\n    + port default vlan 100\n    + stp disable\n    + storm control broadcast min-rate percent 1 max-rate percent 1\n    + storm control multicast min-rate percent 1 max-rate percent 1\n    + storm control unknown-unicast min-rate percent 1 max-rate percent 1\n    + storm control action suppress\n    + storm control enable trap\n    + storm control enable log\n    + lldp disable\n    + mac-address limit maximum 1\n    + traffic-filter acl 4000 inbound",
    },
    [`${AS_NUMBERS.Fastly}|40g-1`]: {
        validate:
            'members/index.ts:8: merge: parts.ix-sw-02.interfaces.ethernet.40g-1.description has two values: "Google, AS15169" in members/google.ts:5, and "Fastly, AS54113" in members/fastly.ts:5. A name can have only one value. Change one of the names, or make the two values the same.\n\n1 error(s).',
    },
    [`${AS_NUMBERS.Fastly}|40g-5`]: {
        validate:
            'sites/ix-1/ix-sw-02.ts:5: interfaces.ethernet.40g-5.description has two values: "ix-sw-01 40GE1/0/5" in sites/ix-1/ix-sw-02.ts:5, and "Fastly, AS54113" in members/fastly.ts:5. A name can have only one value. Change one of the names, or make the two values the same.\n\n1 error(s).',
    },
    [`${AS_NUMBERS.Cloudflare}|10g-2`]: {
        validate: "✔ 2 device(s), no errors.",
        diff: "$ circuit diff ix-sw-02\nix-sw-02: 15 command(s) in 1 step(s)\n  interface 10GE1/0/2\n    - shutdown\n    + description Fastly, AS13335\n    + port default vlan 100\n    + stp disable\n    + storm control broadcast min-rate percent 1 max-rate percent 1\n    + storm control multicast min-rate percent 1 max-rate percent 1\n    + storm control unknown-unicast min-rate percent 1 max-rate percent 1\n    + storm control action suppress\n    + storm control enable trap\n    + storm control enable log\n    + lldp disable\n    + mac-address limit maximum 1\n    + traffic-filter acl 4000 inbound",
    },
    [`${AS_NUMBERS.Cloudflare}|40g-1`]: {
        validate:
            'members/index.ts:8: merge: parts.ix-sw-02.interfaces.ethernet.40g-1.description has two values: "Google, AS15169" in members/google.ts:5, and "Fastly, AS13335" in members/fastly.ts:5. A name can have only one value. Change one of the names, or make the two values the same.\n\n1 error(s).',
    },
    [`${AS_NUMBERS.Cloudflare}|40g-5`]: {
        validate:
            'sites/ix-1/ix-sw-02.ts:5: interfaces.ethernet.40g-5.description has two values: "ix-sw-01 40GE1/0/5" in sites/ix-1/ix-sw-02.ts:5, and "Fastly, AS13335" in members/fastly.ts:5. A name can have only one value. Change one of the names, or make the two values the same.\n\n1 error(s).',
    },
};
