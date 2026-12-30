import { Colors } from "../../../../src/platforms/colors";
import type { PanelSpec } from "../../../../src/platforms/panel";
import { PANELS } from "../../../../src/platforms/panels";

type Point = [x: number, y: number];
type Mark = "added" | "removed" | "changed" | "section" | "";
type Line = { text: string; mark: Mark };

type Layer = { x: number; y: number; w: number; d: number; h: number };
type LayerName = "file" | "check" | "plan" | "device";

type Change = {
    name: string;
    device: string;
    model: string;
    panel: PanelSpec;
    lit: string[];
    file: Line[];
    plan: { title: string; lines: Line[] };
    result: string;
};

export class HomeDrawing {
    static readonly SHEET = { width: 860, height: 770 };

    private static readonly ACROSS: Point = [0.965, 0.15];
    private static readonly DEPTH: Point = [-0.36, 0.7];

    static readonly LAYERS: Record<LayerName, Layer> = {
        file: { x: 110, y: 26, w: 670, d: 206, h: 12 },
        check: { x: 110, y: 216, w: 670, d: 46, h: 12 },
        plan: { x: 110, y: 300, w: 670, d: 206, h: 12 },
        device: { x: 110, y: 506, w: 670, d: 116, h: 66 },
    };

    static readonly LAYERS_FROM_BOTTOM: LayerName[] = ["device", "plan", "check", "file"];

    static readonly PARTS = (
        [
            {
                name: "Device file",
                layer: "file",
                link: "/guide/project#a-device",
                meaning: "One TypeScript file for each router, switch, or firewall.",
            },
            {
                name: "Check",
                layer: "check",
                link: "/guide/checks",
                meaning: "Circuit checks the files of all devices together, and applies your rules.",
            },
            {
                name: "Plan",
                layer: "plan",
                link: "/guide/apply#making-the-plan",
                meaning: "Circuit shows you each command before it sends the command.",
            },
            {
                name: "Device",
                layer: "device",
                link: "/guide/apply",
                meaning: "The device changes only after your approval. Then the device matches its file.",
            },
        ] satisfies { name: string; layer: LayerName; link: string; meaning: string }[]
    ).map((part, index) => {
        const { w, d } = HomeDrawing.LAYERS[part.layer];
        const [x, y] = HomeDrawing.point(part.layer, w, d / 2);

        return { ...part, number: index + 1, from: [x - 14, y] as Point, dot: [826, y - 26] as Point };
    });

    static readonly CHANGES: Change[] = [
        {
            name: "Add a VLAN",
            device: "edge-b1",
            model: "MikroTik CCR2216",
            panel: PANELS["routeros"]!["CCR2216-1G-12XS-2XQ"]!,
            lit: [],
            file: [
                { text: "switching: { vlans: { sirius: { id: 1012 } } },", mark: "added" },
                { text: "interfaces: {", mark: "" },
                { text: "  vlan_interface: {", mark: "" },
                { text: '    sirius: { vlan: "sirius", addresses: ["198.51.100.169/29"] },', mark: "added" },
                { text: "  },", mark: "" },
                { text: "},", mark: "" },
            ],
            plan: {
                title: "edge-b1: 3 command(s) in 3 step(s)",
                lines: [
                    { text: "/interface vlan", mark: "section" },
                    { text: "+ add interface=bridge name=sirius vlan-id=1012", mark: "added" },
                    { text: "/interface bridge vlan", mark: "section" },
                    { text: "+ add bridge=bridge tagged=bridge vlan-ids=1012", mark: "added" },
                    { text: "/ip address", mark: "section" },
                    { text: "+ add address=198.51.100.169/29 interface=sirius", mark: "added" },
                ],
            },
            result: "VLAN 1012 added",
        },
        {
            name: "Enable a port",
            device: "tor-b1",
            model: "Huawei CE6855",
            panel: PANELS["vrp"]!["CE6855-48S6Q-HI"]!,
            lit: ["10g-7"],
            file: [
                { text: "interfaces: {", mark: "" },
                { text: "  ethernet: {", mark: "" },
                { text: '    "10g-7": { description: "Sirius", access_vlan: "sirius" },', mark: "added" },
                { text: "  },", mark: "" },
                { text: "},", mark: "" },
            ],
            plan: {
                title: "tor-b1: 5 command(s) in 1 step(s)",
                lines: [
                    { text: "interface 10GE1/0/7", mark: "section" },
                    { text: "- shutdown", mark: "removed" },
                    { text: "+ description Sirius", mark: "added" },
                    { text: "+ port default vlan 1012", mark: "added" },
                ],
            },
            result: "Port 7 enabled",
        },
        {
            name: "Remove a route",
            device: "core-a1",
            model: "Juniper QFX5100",
            panel: PANELS["junos"]!["QFX5100-48S-6Q"]!,
            lit: [],
            file: [
                { text: "routing: {", mark: "" },
                { text: "  static_routes: [", mark: "" },
                { text: '    { prefix: "0.0.0.0/0", next_hop: "10.0.0.254" },', mark: "" },
                { text: '    { prefix: "10.9.0.0/16", next_hop: "10.0.0.9" },', mark: "removed" },
                { text: "  ],", mark: "" },
                { text: "},", mark: "" },
            ],
            plan: {
                title: "core-a1: 1 command(s) in 1 step(s)",
                lines: [
                    { text: "routing-options static", mark: "section" },
                    { text: "- set routing-options static route 10.9.0.0/16 next-hop 10.0.0.9", mark: "removed" },
                ],
            },
            result: "Route removed",
        },
    ];

    private static point(name: LayerName, across: number, depth: number): Point {
        const { x, y } = HomeDrawing.LAYERS[name];
        const { ACROSS, DEPTH } = HomeDrawing;

        return [x + across * ACROSS[0] + depth * DEPTH[0], y + across * ACROSS[1] + depth * DEPTH[1]];
    }

    static faces(name: LayerName) {
        const { ACROSS, DEPTH } = HomeDrawing;
        const { w, d } = HomeDrawing.LAYERS[name];
        const matrix = (across: Point, down: Point, at: Point) => `matrix(${[...across, ...down, ...at].join(" ")})`;

        return {
            top: matrix(ACROSS, DEPTH, HomeDrawing.point(name, 0, 0)),
            front: matrix(ACROSS, [0, 1], HomeDrawing.point(name, 0, d)),
            side: matrix(DEPTH, [0, 1], HomeDrawing.point(name, w, 0)),
        };
    }

    static metal({ lid, front }: PanelSpec) {
        const top = lid ?? Colors.mix(front.color, Colors.WHITE, 0.4);
        return { top, front: front.color, side: Colors.mix(lid ?? front.color, Colors.INK, 0.25), print: Colors.textOn(top) };
    }

    static struts(name: LayerName) {
        const below = HomeDrawing.LAYERS_FROM_BOTTOM[HomeDrawing.LAYERS_FROM_BOTTOM.indexOf(name) - 1];
        if (!below) return [];

        const { w, d } = HomeDrawing.LAYERS[name];
        const depth = Math.min(d, HomeDrawing.LAYERS[below].d);

        return [
            [0, depth],
            [w, depth],
            [w, 0],
        ].map(([across, into]) => {
            const [x, from] = HomeDrawing.point(name, across!, into!);
            const [, to] = HomeDrawing.point(below, across!, into!);
            return { x, from, to };
        });
    }

    static tokens(line: string) {
        return line
            .split(/("[^"]*"|\b\d+\b)/)
            .filter(Boolean)
            .map((text) => ({ text, kind: text.startsWith('"') ? "string" : /^\d+$/.test(text) ? "number" : "" }));
    }
}
