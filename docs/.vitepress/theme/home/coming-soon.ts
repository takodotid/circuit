import { LOGOS } from "../../../../src/platforms/logos";
import type { Logo } from "../../../../src/platforms/logos";
import type { PanelSpec } from "../../../../src/platforms/panel";

type ComingSoon = { name: string; model: string; issue: number; logo: Logo; panel: PanelSpec };

export const COMING_SOON: readonly ComingSoon[] = [
    {
        name: "Cisco NX-OS",
        model: "Nexus 9000 Series N9K-C9372PX-E",
        issue: 539,
        logo: LOGOS.cisco,
        panel: {
            sources: [
                "https://www.cisco.com/c/en/us/products/collateral/switches/nexus-9000-series-switches/datasheet-c78-736967.html",
                "https://github.com/netbox-community/devicetype-library/tree/master/elevation-images/Cisco",
            ],
            front: {
                width: 439,
                height: 44,
                color: "#d1d3d0",
                prints: [
                    { path: "M9.4 18.1h351.9v6.4H9.4z", color: "#d9d9d9" },
                    { path: "M366.6 2h62.5v3.3h-62.5z", color: "#fee800" },
                ],
                logo: { image: LOGOS.cisco, x: 1.1, y: 4, w: 7.2, color: "#2b2e33" },
                sockets: [
                    { speed: "10g", label: "{n}", from: 1, to: 24, cage: "sfp", x: 9.9, w: 13.5, h: 8.8, step: 14.47, rows: [9, 24.8] },
                    { speed: "10g", label: "{n}", from: 25, to: 48, cage: "sfp", x: 188, w: 13.5, h: 8.8, step: 14.47, rows: [9, 24.8] },
                    {
                        speed: "40g",
                        label: "{n+48}",
                        from: 1,
                        to: 6,
                        cage: "qsfp",
                        x: 367.7,
                        w: 18.2,
                        h: 9.1,
                        step: 21.05,
                        rows: [8.4, 25],
                    },
                ],
                parts: [
                    { kind: "vent", x: 88.5, y: 38.7, w: 337, h: 4.2 },
                    { kind: "led", x: 14.2, y: 38.7, w: 2.4, h: 2.4 },
                    { kind: "led", x: 26.1, y: 38.7, w: 2.4, h: 2.4 },
                    { kind: "led", x: 34.1, y: 38.7, w: 2.4, h: 2.4 },
                ],
            },
        },
    },
];
