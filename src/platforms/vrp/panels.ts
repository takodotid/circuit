import { LOGOS } from "../logos";
import type { PanelSpec } from "../panel";

export const panels: Record<string, PanelSpec> = {
    "CE6855-48S6Q-HI": {
        sources: [
            "https://people.ucsc.edu/~warner/Bufs/huawei-6855.pdf",
            "https://hi-network.com/huawei-switch-ce6855-48s6q-hi-02350srq.html",
        ],
        lid: "#6a6767",
        front: {
            width: 442,
            height: 43.6,
            color: "#e9eef2",
            logo: { image: LOGOS.huawei, x: 43.5, y: 36.6, w: 14.3, color: "#5d6969" },
            sockets: [
                { speed: "10g", label: "{n}", from: 1, to: 16, cage: "sfp", x: 6.1, w: 13.9, h: 10.4, step: 14.46, rows: [6, 25] },
                { speed: "10g", label: "{n}", from: 17, to: 32, cage: "sfp", x: 125.1, w: 13.9, h: 10.4, step: 14.46, rows: [6, 25] },
                { speed: "10g", label: "{n}", from: 33, to: 48, cage: "sfp", x: 244.3, w: 13.9, h: 10.4, step: 14.46, rows: [6, 25] },
                { speed: "40g", label: "{n}", from: 1, to: 6, cage: "qsfp", x: 363.7, w: 19, h: 10.4, step: 26.4, rows: [6, 25] },
            ],
            parts: [9, 14.3, 19.6, 24.9, 30.2].map((y) => ({ kind: "vent", x: 384.7, y, w: 3.4, h: 3.4, times: 2, step: 26.4 })),
        },
    },
};
