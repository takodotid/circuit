import { ix_1 } from "../sites/ix-1/site";

export const cloudflare = {
    parts: {
        "ix-sw-01": part("device", {
            interfaces: { ethernet: { "qsfp-1": { ...ix_1.member_port, description: "Cloudflare, AS13335" } } },
        }),
    },
};
