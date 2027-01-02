import { LOGOS } from "../logos";
import type { PanelSpec } from "../panel";

export const panels: Record<string, PanelSpec> = {
    "CCR2216-1G-12XS-2XQ": {
        sources: [
            "https://cdn.mikrotik.com/web-assets/product_files/CCR2216_DIMENSION_220238.pdf",
            "https://mikrotik.com/product/ccr2216_1g_12xs_2xq",
            "https://github.com/netbox-community/devicetype-library/tree/master/elevation-images/MikroTik",
        ],
        front: {
            width: 443,
            height: 44,
            color: "#cbcacb",
            logo: { image: LOGOS.mikrotik_before_2022, x: 409.3, y: 9.3, w: 31, color: "#121212" },
            sockets: [
                { speed: "100g", label: "{n}", from: 1, to: 2, cage: "qsfp", x: 14.3, w: 20, h: 9.6, step: 25.9, rows: [25.6] },
                { speed: "25g", label: "{n}", from: 1, to: 12, cage: "sfp", x: 71.5, w: 15.5, h: 8.7, step: 21.25, rows: [26.4, 11] },
                { speed: "1g", label: "MGMT", from: 1, to: 1, cage: "rj45", x: 204.6, w: 16, h: 10, step: 0, rows: [25.2] },
            ],
            parts: [
                { kind: "vent", x: 3, y: 3.4, w: 437, h: 5.4 },
                { kind: "console", x: 204.6, y: 10.8, w: 16, h: 10 },
                { kind: "button", x: 224, y: 29.5, w: 4, h: 4 },
                { kind: "led", x: 232, y: 15.6, w: 3, h: 3 },
                { kind: "led", x: 232, y: 20.5, w: 3, h: 3 },
                { kind: "led", x: 232, y: 25.3, w: 3, h: 3 },
                { kind: "led", x: 232, y: 30, w: 3, h: 3 },
            ],
        },
    },
    "RB5009UG+S+": {
        sources: [
            "https://cdn.mikrotik.com/web-assets/product_files/RB5009INDimensions1_210954.pdf",
            "https://mikrotik.com/product/rb5009ug_s_in",
        ],
        front: {
            width: 220,
            height: 21.5,
            color: "#2a2927",
            sockets: [
                { speed: "10g", label: "SFP+", from: 1, to: 1, cage: "sfp", x: 35.9, w: 16.2, h: 11, step: 0, rows: [3.3] },
                { speed: "2.5g", label: "2.5G", from: 1, to: 1, cage: "rj45", x: 72.7, w: 14.3, h: 12.8, step: 0, rows: [0.6] },
                { speed: "1g", label: "{n+1}", from: 1, to: 3, cage: "rj45", x: 88.7, w: 14.3, h: 12.8, step: 16, rows: [0.6] },
                { speed: "1g", label: "{n+1}", from: 4, to: 7, cage: "rj45", x: 139.1, w: 14.3, h: 12.8, step: 16, rows: [0.6] },
            ],
            parts: [
                { kind: "plate", x: 13.5, y: 0, w: 193.3, h: 18 },
                { kind: "plate", x: 0, y: 18, w: 220, h: 3.5 },
                { kind: "button", x: 17.3, y: 1.9, w: 6.2, h: 10.4 },
                { kind: "power", x: 24.4, y: 1.9, w: 10.2, h: 12.3 },
                { kind: "usb", x: 54.3, y: 5.5, w: 15.4, h: 8.5 },
                { kind: "led", x: 18, y: 14.8, w: 2, h: 1.5, times: 2, step: 4 },
                { kind: "led", x: 52, y: 14.8, w: 2, h: 1.5 },
            ],
        },
    },
};
