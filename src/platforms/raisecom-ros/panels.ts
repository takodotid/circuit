import { LOGOS } from "../logos";
import type { PanelSpec } from "../panel";

export const panels: Record<string, PanelSpec> = {
    "RAX721-C-6C48": {
        sources: ["https://tiacom.ua/wp-content/uploads/2024/06/RAX721-C.pdf"],
        front: {
            width: 442,
            height: 44,
            color: "#a1a29b",
            logo: { image: LOGOS.raisecom, x: 5, y: 3.8, w: 23.5, color: "#21201c" },
            sockets: [
                { speed: "10g", label: "{n}", from: 1, to: 12, cage: "sfp", x: 6.8, w: 13.8, h: 9.8, step: 14.35, rows: [27.6, 10.4] },
                { speed: "10g", label: "{n}", from: 13, to: 24, cage: "sfp", x: 95.9, w: 13.8, h: 9.8, step: 14.5, rows: [27.6, 10.4] },
                { speed: "100g", label: "{n}", from: 1, to: 6, cage: "qsfp", x: 186.6, w: 19.5, h: 9.8, step: 24, rows: [27.6, 10.4] },
                { speed: "25g", label: "{n+24}", from: 1, to: 12, cage: "sfp", x: 257.9, w: 13.8, h: 9.8, step: 14.6, rows: [27.6, 10.4] },
                { speed: "25g", label: "{n+24}", from: 13, to: 24, cage: "sfp", x: 349, w: 13.8, h: 9.8, step: 14.35, rows: [27.6, 10.4] },
            ],
            parts: [{ kind: "vent", x: 50, y: 2.4, w: 385, h: 3.6 }],
        },
    },
};
