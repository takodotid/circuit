import { LOGOS } from "../logos";
import type { PanelSpec } from "../panel";

export const panels: Record<string, PanelSpec> = {
    "QFX5100-48S-6Q": {
        sources: [
            "https://www.juniper.net/documentation/us/en/hardware/qfx5100/qfx5100.pdf",
            "https://github.com/netbox-community/devicetype-library/tree/master/elevation-images/Juniper",
        ],
        front: {
            width: 441,
            height: 43,
            color: "#616368",
            sockets: [
                { speed: "10g", label: "{n-1}", from: 1, to: 12, cage: "sfp", x: 10.6, w: 13.7, h: 11.2, step: 14.28, rows: [10.2, 23.1] },
                { speed: "10g", label: "{n-1}", from: 13, to: 24, cage: "sfp", x: 99.8, w: 13.7, h: 11.2, step: 14.28, rows: [10.2, 23.1] },
                {
                    speed: "10g",
                    label: "{n-1}",
                    from: 25,
                    to: 36,
                    cage: "sfp",
                    x: 188.7,
                    w: 13.7,
                    h: 11.2,
                    step: 14.28,
                    rows: [10.2, 23.1],
                },
                {
                    speed: "10g",
                    label: "{n-1}",
                    from: 37,
                    to: 48,
                    cage: "sfp",
                    x: 277.1,
                    w: 13.7,
                    h: 11.2,
                    step: 14.28,
                    rows: [10.2, 23.1],
                },
                { speed: "40g", label: "{n+47}", from: 1, to: 6, cage: "qsfp", x: 378.2, w: 18.2, h: 11.9, step: 19.1, rows: [8.6, 23.7] },
            ],
            parts: [
                { kind: "vent", x: 17, y: 1, w: 412, h: 3 },
                { kind: "vent", x: 17, y: 38.6, w: 412, h: 3 },
                { kind: "vent", x: 364.5, y: 9.5, w: 8.6, h: 28.5 },
                { kind: "ground", x: 4.8, y: 34.8, w: 5, h: 5 },
            ],
        },
        rear: {
            width: 441,
            height: 43,
            color: "#7d8288",
            logo: { image: LOGOS.juniper, x: 1.2, y: 1.9, w: 24.7, color: "#cbd2dc" },
            sockets: [
                { speed: "1g", label: "C{n-1}", from: 1, to: 1, cage: "rj45", x: 34.1, w: 15.2, h: 10.4, step: 0, rows: [24.3] },
                { speed: "1g", label: "C{n-1}", from: 2, to: 2, cage: "sfp", x: 12.5, w: 15.8, h: 11, step: 0, rows: [24.9] },
            ],
            parts: [
                { kind: "led", x: 7.3, y: 16.9, w: 2.4, h: 2.4 },
                { kind: "led", x: 7.3, y: 21.6, w: 2.4, h: 2.4 },
                { kind: "led", x: 7.3, y: 26.4, w: 2.4, h: 2.4 },
                { kind: "led", x: 7.3, y: 31.1, w: 2.4, h: 2.4 },
                { kind: "console", x: 34.1, y: 10.7, w: 15.2, h: 10.4 },
                { kind: "button", x: 40.7, y: 37.6, w: 2, h: 2 },
                { kind: "usb", x: 53.3, y: 20.8, w: 7.3, h: 13.6 },
                { kind: "fan", x: 72.1, y: 1.8, w: 41, h: 39.4, times: 5, step: 48.9 },
                { kind: "power", x: 315, y: 1, w: 60, h: 41, times: 2, step: 62.4 },
            ],
        },
    },
};
