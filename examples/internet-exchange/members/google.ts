import { ix_1 } from "../sites/ix-1/site";

export const google = {
    parts: {
        "ix-sw-02": part("device", {
            interfaces: { ethernet: { "qsfp-1": { ...ix_1.member_port, description: "Google, AS15169" } } },
        }),
    },
};
