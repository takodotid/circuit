import { PANELS } from "../../../../src/platforms/panels";

type Node = { id: string; x: number; y: number } & (
    { kind: "outside" | "vlan" } | { kind: "device"; model: readonly [platform: string, model: string] }
);

const CCR2216 = ["routeros", "CCR2216-1G-12XS-2XQ"] as const;
const RB5009 = ["routeros", "RB5009UG+S+"] as const;
const CE6855 = ["vrp", "CE6855-48S6Q-HI"] as const;
const RAX721 = ["raisecom-ros", "RAX721-C-6C48"] as const;
const QFX5100 = ["junos", "QFX5100-48S-6Q"] as const;
const FG3700D = ["fortios", "FG-3700D"] as const;
const DCS7060 = ["eos", "DCS-7060CX-32S"] as const;

export type Example = keyof typeof ProjectMaps.ALL;

export class ProjectMaps {
    private static readonly PIXELS_PER_MM = 0.23;

    static readonly ALL = {
        "single-site": ProjectMaps.map(
            [
                { id: "Internet", kind: "outside", x: 95, y: 130 },
                { id: "router", kind: "device", model: CCR2216, x: 285, y: 130 },
                { id: "switch", kind: "device", model: CE6855, x: 485, y: 130 },
                { id: "home", kind: "vlan", x: 425, y: 218 },
                { id: "guests", kind: "vlan", x: 545, y: 218 },
            ],
            ["Internet>router", "router>switch", "switch>home", "switch>guests"]
        ),
        "edge-router": ProjectMaps.map(
            [
                { id: "Hurricane Electric", kind: "outside", x: 115, y: 45 },
                { id: "DE-CIX", kind: "outside", x: 300, y: 45 },
                { id: "AMS-IX", kind: "outside", x: 495, y: 45 },
                { id: "edge-01", kind: "device", model: CCR2216, x: 235, y: 130 },
                { id: "edge-02", kind: "device", model: QFX5100, x: 495, y: 130 },
                { id: "cpe-01", kind: "device", model: RB5009, x: 75, y: 215 },
                { id: "bng-01", kind: "device", model: CCR2216, x: 235, y: 215 },
                { id: "acc-01", kind: "device", model: RB5009, x: 395, y: 215 },
            ],
            ["Hurricane Electric>edge-01", "DE-CIX>edge-01", "AMS-IX>edge-02", "edge-01>bng-01", "bng-01>acc-01", "bng-01>cpe-01"]
        ),
        colocation: ProjectMaps.map(
            [
                { id: "Cogent", kind: "outside", x: 95, y: 45 },
                { id: "Hurricane Electric", kind: "outside", x: 265, y: 45 },
                { id: "DE-CIX", kind: "outside", x: 425, y: 45 },
                { id: "mmr-01", kind: "device", model: RAX721, x: 95, y: 125 },
                { id: "hall-2", kind: "device", model: CE6855, x: 505, y: 125 },
                { id: "edge-01", kind: "device", model: CCR2216, x: 300, y: 125 },
                { id: "tor-01", kind: "device", model: CE6855, x: 95, y: 215 },
                { id: "tor-02", kind: "device", model: QFX5100, x: 300, y: 215 },
                { id: "tor-03", kind: "device", model: DCS7060, x: 505, y: 215 },
            ],
            [
                "Cogent>mmr-01",
                "Hurricane Electric>edge-01",
                "DE-CIX>edge-01",
                "edge-01>hall-2",
                "edge-01>tor-01",
                "edge-01>tor-02",
                "edge-01>tor-03",
            ]
        ),
        "internet-exchange": ProjectMaps.map(
            [
                { id: "ix-sw-01", kind: "device", model: CE6855, x: 180, y: 130 },
                { id: "ix-sw-02", kind: "device", model: CE6855, x: 420, y: 130 },
                { id: "rs1", kind: "outside", x: 120, y: 218 },
                { id: "rs2", kind: "outside", x: 240, y: 218 },
                { id: "peering", kind: "vlan", x: 300, y: 45 },
            ],
            ["ix-sw-01>ix-sw-02", "ix-sw-01>rs1", "ix-sw-01>rs2", "peering>ix-sw-01", "peering>ix-sw-02"]
        ),
        backbone: ProjectMaps.map(
            [
                { id: "Hurricane Electric", kind: "outside", x: 160, y: 45 },
                { id: "Cogent", kind: "outside", x: 395, y: 45 },
                { id: "core-01", kind: "device", model: QFX5100, x: 160, y: 130 },
                { id: "core-02", kind: "device", model: FG3700D, x: 395, y: 130 },
                { id: "Branch office 1", kind: "outside", x: 290, y: 215 },
                { id: "Branch office 2", kind: "outside", x: 490, y: 215 },
            ],
            ["Hurricane Electric>core-01", "Cogent>core-02", "core-01>core-02", "core-02>Branch office 1", "core-02>Branch office 2"]
        ),
        "mpls-core": ProjectMaps.map(
            [
                { id: "Bank", kind: "outside", x: 200, y: 45 },
                { id: "School", kind: "outside", x: 400, y: 45 },
                { id: "pe-01", kind: "device", model: CCR2216, x: 100, y: 130 },
                { id: "pe-02", kind: "device", model: CCR2216, x: 300, y: 130 },
                { id: "pe-03", kind: "device", model: CCR2216, x: 500, y: 130 },
                { id: "Library", kind: "outside", x: 300, y: 215 },
            ],
            ["pe-01>pe-02", "pe-02>pe-03", "Bank>pe-01", "Bank>pe-02", "School>pe-02", "School>pe-03", "Library>pe-01", "Library>pe-03"]
        ),
        "metro-ring": ProjectMaps.map(
            [
                { id: "TV studio 1", kind: "outside", x: 120, y: 50 },
                { id: "Hospital", kind: "outside", x: 470, y: 50 },
                { id: "ring-01", kind: "device", model: CCR2216, x: 300, y: 50 },
                { id: "ring-03", kind: "device", model: CCR2216, x: 180, y: 145 },
                { id: "ring-02", kind: "device", model: CCR2216, x: 420, y: 145 },
                { id: "TV studio 2", kind: "outside", x: 180, y: 222 },
                { id: "Clinic", kind: "outside", x: 420, y: 222 },
            ],
            [
                "ring-01>ring-02",
                "ring-02>ring-03",
                "ring-03>ring-01",
                "TV studio 1>ring-01",
                "Hospital>ring-01",
                "TV studio 2>ring-03",
                "Clinic>ring-02",
            ]
        ),
        campus: ProjectMaps.map(
            [
                { id: "core-01", kind: "device", model: CCR2216, x: 300, y: 45 },
                { id: "library-01", kind: "device", model: RB5009, x: 180, y: 130 },
                { id: "museum-01", kind: "device", model: CE6855, x: 420, y: 130 },
                { id: "field-01", kind: "device", model: RB5009, x: 180, y: 215 },
                { id: "museum-02", kind: "device", model: RB5009, x: 420, y: 215 },
            ],
            ["core-01>library-01", "core-01>museum-01", "library-01>museum-01", "library-01>field-01", "museum-01>museum-02"]
        ),
        "data-center": ProjectMaps.map(
            [
                { id: "Spine of hall 2", kind: "outside", x: 480, y: 80 },
                { id: "spine-11", kind: "device", model: CE6855, x: 240, y: 80 },
                { id: "leaf-11", kind: "device", model: CE6855, x: 240, y: 180 },
                { id: "servers", kind: "vlan", x: 480, y: 180 },
            ],
            ["spine-11>Spine of hall 2", "spine-11>leaf-11", "leaf-11>servers"]
        ),
    };

    static readonly SIZE = { width: 600, height: 260 };

    private static map(nodes: Node[], cables: `${string}>${string}`[]) {
        const LETTER = 10;
        const placed = nodes.map((node) => {
            const name = node.id.length * LETTER;
            if (node.kind !== "device") return { ...node, w: name + 30, h: 32 };

            const [platform, model] = node.model;
            const { front } = PANELS[platform]![model]!;
            const width = front.width * ProjectMaps.PIXELS_PER_MM;
            const height = front.height * ProjectMaps.PIXELS_PER_MM;
            return {
                ...node,
                w: Math.max(name, width) + 20,
                h: height + 38,
                front: { transform: `translate(10 28) scale(${ProjectMaps.PIXELS_PER_MM})`, face: front },
            };
        });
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
