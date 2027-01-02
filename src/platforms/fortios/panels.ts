import { LOGOS } from "../logos";
import type { PanelSpec } from "../panel";

export const panels: Record<string, PanelSpec> = {
    "FG-3700D": {
        sources: [
            "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/a8cceba0-1a0a-11e9-9685-f8bc1258b856/FG-3700D-Supplement.pdf",
            "https://cdn.blueally.com/avfirewalls/datasheets/fortigate/fortigate_3700d.pdf",
            "https://github.com/netbox-community/devicetype-library/tree/master/elevation-images/Fortinet",
        ],
        front: {
            width: 437,
            height: 133,
            color: "#f8f5ee",
            prints: [{ path: "M2.3 118.5H95.5Q112 89.8 154.8 75.6H434.7V128.6H2.3z", color: "#c0c3ac" }],
            logo: { image: LOGOS.fortinet, x: 21.3, y: 79, w: 48, color: "#000000" },
            sockets: [
                { speed: "1g", label: "MGMT {n}", from: 1, to: 2, cage: "rj45", x: 68.1, w: 15.5, h: 13.2, step: 0, rows: [92.7, 106.6] },
                { speed: "40g", label: "{n}", from: 1, to: 4, cage: "qsfp", x: 87.6, w: 19.3, h: 10.3, step: 22.6, rows: [109.8] },
                { speed: "10g", label: "{n+4}", from: 1, to: 4, cage: "sfp", x: 205.7, w: 14.8, h: 10.5, step: 15.4, rows: [91.7, 108.6] },
                { speed: "10g", label: "{n+4}", from: 5, to: 12, cage: "sfp", x: 239.7, w: 14.8, h: 10.5, step: 15.4, rows: [91.7, 108.6] },
                {
                    speed: "10g",
                    label: "{n+4}",
                    from: 13,
                    to: 20,
                    cage: "sfp",
                    x: 304.6,
                    w: 14.8,
                    h: 10.5,
                    step: 15.4,
                    rows: [91.7, 108.6],
                },
                {
                    speed: "10g",
                    label: "{n+4}",
                    from: 21,
                    to: 28,
                    cage: "sfp",
                    x: 369.4,
                    w: 14.8,
                    h: 10.5,
                    step: 15.4,
                    rows: [91.7, 108.6],
                },
            ],
            parts: [
                { kind: "plate", x: 2.3, y: 75.6, w: 432.4, h: 53 },
                { kind: "vent", x: 9, y: 7, w: 78.5, h: 63.5, times: 5, step: 85.2 },
                { kind: "usb", x: 16.5, y: 115, w: 8.1, h: 4.3 },
                { kind: "led", x: 41, y: 101.6, w: 2.4, h: 2.4 },
                { kind: "led", x: 41, y: 106.7, w: 2.4, h: 2.4 },
                { kind: "led", x: 41, y: 111.6, w: 2.4, h: 2.4 },
                { kind: "led", x: 41, y: 116.7, w: 2.4, h: 2.4 },
                { kind: "console", x: 48.4, y: 99.1, w: 15.7, h: 13.4 },
                { kind: "usb", x: 50.1, y: 113.5, w: 12.5, h: 6.2 },
            ],
        },
    },
};
