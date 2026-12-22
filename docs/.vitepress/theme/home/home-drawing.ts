// The home page's drawings: the opening's exploded view of a change, and the maps of the example projects.

type Point = [x: number, y: number];
type Mark = "added" | "removed" | "changed" | "section" | "";
type Line = { text: string; mark: Mark };

/** One layer of the exploded view: where its back left corner is on the sheet, and its width, depth, and thickness. */
type Layer = { x: number; y: number; w: number; d: number; h: number };
type LayerName = "file" | "check" | "plan" | "device";

type Port = { x: number; y: number; w: number; h: number };
type Change = {
    name: string;
    device: string;
    model: string;
    ports: Port[];
    /** The ports the change touches, by their place in `ports`. */
    lit: number[];
    file: Line[];
    plan: { title: string; lines: Line[] };
    result: string;
};

type Kind = "device" | "outside" | "vlan";
type Node = { id: string; kind: Kind; x: number; y: number };

export class HomeDrawing {
    static readonly SHEET = { width: 860, height: 770 };

    // Every layer lies on the same two axes, so their words lean the same way: across the layer, and from its back edge to its front.
    private static readonly ACROSS: Point = [0.965, 0.15];
    private static readonly DEPTH: Point = [-0.36, 0.7];

    static readonly LAYERS: Record<LayerName, Layer> = {
        file: { x: 110, y: 26, w: 670, d: 206, h: 12 },
        check: { x: 110, y: 216, w: 670, d: 46, h: 12 },
        plan: { x: 110, y: 300, w: 670, d: 206, h: 12 },
        device: { x: 110, y: 498, w: 670, d: 116, h: 84 },
    };

    /** From the bottom up, as they are painted, so a layer covers what is under it. */
    static readonly STACK: LayerName[] = ["device", "plan", "check", "file"];

    /** The parts of the drawing: each a numbered callout beside its layer, and an entry in the legend. */
    static readonly PARTS = (
        [
            {
                name: "Device file",
                layer: "file",
                link: "/guide/project#a-device",
                meaning: "One TypeScript file for each router or switch.",
            },
            {
                name: "Check",
                layer: "check",
                link: "/guide/checks",
                meaning: "Rules that every change must pass, on all devices together.",
            },
            {
                name: "Plan",
                layer: "plan",
                link: "/guide/apply#making-the-plan",
                meaning: "Every command that would be sent, before anything is sent.",
            },
            {
                name: "Device",
                layer: "device",
                link: "/guide/apply",
                meaning: "It changes only once you say yes, then runs what the file says.",
            },
        ] satisfies { name: string; layer: LayerName; link: string; meaning: string }[]
    ).map((part, index) => {
        const { w, d } = HomeDrawing.LAYERS[part.layer];
        const [x, y] = HomeDrawing.point(part.layer, w, d / 2);

        return { ...part, number: index + 1, from: [x - 14, y] as Point, dot: [826, y - 26] as Point };
    });

    /** The changes a visitor can send through the drawing. Each plan is what that platform's adapter prints for the change. */
    static readonly CHANGES: Change[] = [
        {
            name: "Add a VLAN",
            device: "edge-b1",
            model: "MikroTik CCR2216",
            ports: [
                ...HomeDrawing.ports({ x: 330, columns: 12, rows: 1, w: 18, h: 18 }),
                ...HomeDrawing.ports({ x: 608, columns: 1, rows: 2, w: 34, h: 18 }),
            ],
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
            name: "Open a port",
            device: "tor-b1",
            model: "Huawei CE6855",
            ports: [
                ...HomeDrawing.ports({ x: 236, columns: 24, rows: 2, w: 10, h: 18 }),
                ...HomeDrawing.ports({ x: 590, columns: 2, rows: 2, w: 22, h: 18 }),
            ],
            // 10GE1/0/7: the ports are numbered down each column, so the seventh is the fourth of the upper row.
            lit: [3],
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
            result: "Port 7 opened",
        },
        {
            name: "Drop a route",
            device: "core-a1",
            model: "Juniper QFX5100",
            ports: [
                ...HomeDrawing.ports({ x: 236, columns: 24, rows: 2, w: 10, h: 18 }),
                ...HomeDrawing.ports({ x: 590, columns: 2, rows: 2, w: 22, h: 18 }),
            ],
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

    /** Sockets in rows on a device's front, 84 high. */
    private static ports({ x, columns, rows, w, h }: { x: number; columns: number; rows: number; w: number; h: number }): Port[] {
        const gap = 4;
        const top = (HomeDrawing.LAYERS.device.h - rows * h - (rows - 1) * gap) / 2;

        return Array.from({ length: rows * columns }, (_, index) => ({
            x: x + (index % columns) * (w + gap),
            y: top + Math.floor(index / columns) * (h + gap),
            w,
            h,
        }));
    }

    /** Where a point of a layer's top is on the sheet. */
    private static point(name: LayerName, across: number, depth: number): Point {
        const { x, y } = HomeDrawing.LAYERS[name];
        const { ACROSS, DEPTH } = HomeDrawing;

        return [x + across * ACROSS[0] + depth * DEPTH[0], y + across * ACROSS[1] + depth * DEPTH[1]];
    }

    /** The SVG transforms that lay flat shapes onto a layer's three visible faces. */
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

    /** The dashed lines that hold a layer over the one under it, straight down from its corners. */
    static struts(name: LayerName) {
        const under = HomeDrawing.STACK[HomeDrawing.STACK.indexOf(name) - 1];
        if (!under) return [];

        const { w, d } = HomeDrawing.LAYERS[name];
        const depth = Math.min(d, HomeDrawing.LAYERS[under].d);

        return [
            [0, depth],
            [w, depth],
            [w, 0],
        ].map(([across, into]) => {
            const [x, from] = HomeDrawing.point(name, across!, into!);
            const [, to] = HomeDrawing.point(under, across!, into!);
            return { x, from, to };
        });
    }

    /** A line of a device file, split into the parts its colors mark. */
    static tokens(line: string) {
        return line
            .split(/("[^"]*"|\b\d+\b)/)
            .filter(Boolean)
            .map((text) => ({ text, kind: text.startsWith('"') ? "string" : /^\d+$/.test(text) ? "number" : "" }));
    }

    /** A map of each example project: its main devices, what they connect to, and its VLANs. */
    static readonly MAPS = {
        "single-site": HomeDrawing.map(
            [
                { id: "Internet", kind: "outside", x: 95, y: 130 },
                { id: "router", kind: "device", x: 285, y: 130 },
                { id: "switch", kind: "device", x: 485, y: 130 },
                { id: "home", kind: "vlan", x: 425, y: 218 },
                { id: "guests", kind: "vlan", x: 545, y: 218 },
            ],
            ["Internet>router", "router>switch", "switch>home", "switch>guests"]
        ),
        "edge-router": HomeDrawing.map(
            [
                { id: "Hurricane Electric", kind: "outside", x: 115, y: 45 },
                { id: "DE-CIX", kind: "outside", x: 300, y: 45 },
                { id: "AMS-IX", kind: "outside", x: 495, y: 45 },
                { id: "edge-01", kind: "device", x: 205, y: 130 },
                { id: "edge-02", kind: "device", x: 495, y: 130 },
                { id: "bng-01", kind: "device", x: 205, y: 215 },
                { id: "acc-01", kind: "device", x: 400, y: 215 },
            ],
            ["Hurricane Electric>edge-01", "DE-CIX>edge-01", "AMS-IX>edge-02", "edge-01>bng-01", "bng-01>acc-01"]
        ),
        colocation: HomeDrawing.map(
            [
                { id: "Hurricane Electric", kind: "outside", x: 190, y: 45 },
                { id: "DE-CIX", kind: "outside", x: 410, y: 45 },
                { id: "edge-01", kind: "device", x: 300, y: 125 },
                { id: "tor-01", kind: "device", x: 105, y: 215 },
                { id: "tor-02", kind: "device", x: 300, y: 215 },
                { id: "tor-03", kind: "device", x: 495, y: 215 },
            ],
            ["Hurricane Electric>edge-01", "DE-CIX>edge-01", "edge-01>tor-01", "edge-01>tor-02", "edge-01>tor-03"]
        ),
        "internet-exchange": HomeDrawing.map(
            [
                { id: "ix-sw-01", kind: "device", x: 180, y: 130 },
                { id: "ix-sw-02", kind: "device", x: 420, y: 130 },
                { id: "rs1", kind: "outside", x: 120, y: 218 },
                { id: "rs2", kind: "outside", x: 240, y: 218 },
                { id: "peering", kind: "vlan", x: 300, y: 45 },
            ],
            ["ix-sw-01>ix-sw-02", "ix-sw-01>rs1", "ix-sw-01>rs2", "peering>ix-sw-01", "peering>ix-sw-02"]
        ),
    };

    static readonly MAP = { width: 600, height: 260 };

    /** A map from its nodes and its cables, each written `one>other`. A node is as wide as its name. */
    private static map(nodes: Node[], cables: string[]) {
        const LETTER = 9;
        const placed = nodes.map((node) => ({
            ...node,
            w: node.id.length * LETTER + (node.kind === "device" ? 62 : 30),
            h: node.kind === "device" ? 46 : 32,
        }));
        const find = (id: string) => placed.find((node) => node.id === id)!;

        return {
            nodes: placed,
            cables: cables.map((cable) => {
                const [one, other] = cable.split(">") as [string, string];
                return { id: cable, x1: find(one).x, y1: find(one).y, x2: find(other).x, y2: find(other).y };
            }),
        };
    }
}
