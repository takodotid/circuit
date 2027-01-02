import { LOGOS } from "../logos";
import type { PanelSpec } from "../panel";

export const panels: Record<string, PanelSpec> = {
    "DCS-7060CX-32S": {
        sources: [
            "https://www.arista.com/assets/data/pdf/Datasheets/7060X_7260X_DS.pdf",
            "https://github.com/netbox-community/devicetype-library/tree/master/elevation-images/Arista",
        ],
        front: {
            width: 440,
            height: 44,
            color: "#90958f",
            logo: { image: LOGOS.arista, x: 2.9, y: 1.9, w: 20.2, color: "#2b2e33" },
            sockets: [
                { speed: "10g", label: "{n+32}", from: 1, to: 2, cage: "sfp", x: 9.9, w: 14.1, h: 9, step: 0, rows: [10.4, 25.8] },
                ...Array.from({ length: 8 }, (_, block) => ({
                    speed: "100g",
                    label: "{n}",
                    from: block * 4 + 1,
                    to: block * 4 + 4,
                    cage: "qsfp" as const,
                    x: Number((32.8 + block * 47.1).toFixed(1)),
                    w: 18.6,
                    h: 9.4,
                    step: 19,
                    rows: [9.8, 26.6],
                })),
                { speed: "1g", label: "MGMT", from: 1, to: 1, cage: "rj45", x: 409.9, w: 16.2, h: 11, step: 0, rows: [6.6] },
            ],
            parts: [
                { kind: "vent", x: 47, y: 0.8, w: 350, h: 4 },
                { kind: "usb", x: 410.7, y: 19, w: 14.6, h: 5.8 },
                { kind: "console", x: 409.9, y: 26.8, w: 16.2, h: 11 },
                { kind: "led", x: 428.4, y: 5.4, w: 2.4, h: 2.4 },
                { kind: "led", x: 428.4, y: 8.8, w: 2.4, h: 2.4 },
                { kind: "led", x: 428.4, y: 12.4, w: 2.4, h: 2.4 },
                { kind: "led", x: 428.4, y: 15.8, w: 2.4, h: 2.4 },
            ],
        },
    },
};
