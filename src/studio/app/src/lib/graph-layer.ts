import type { GraphEdge, GraphNode, Layer } from "../../../../core/graph";
import type { StudioData } from "../../../types";

export type ShownNode = GraphNode & { level?: "error" | "warning"; gone?: true };

export type ShownEdge = GraphEdge & {
    id: string;
    keys: string[];
    added?: true;
    gone?: true;
    members?: ShownEdge[];
};

export type Shown = { nodes: ShownNode[]; edges: ShownEdge[] };

export type Comparison = { name: string; added: GraphEdge[]; removed: GraphEdge[]; removedNodes: GraphNode[] };

export class GraphLayer {
    static readonly LAYERS: readonly Layer[] = ["l1", "l2", "l3", "bgp", "ospf", "tunnels"];

    static readonly NAMES: Record<Layer, string> = {
        l1: "Cables",
        l2: "VLANs",
        l3: "Addresses",
        bgp: "BGP",
        ospf: "OSPF",
        tunnels: "Tunnels",
    };

    static readonly HELP: Record<Layer, string> = {
        l1: "One line for each cable, from the link of each port. The cables of one LAG are one line.",
        l2: "The VLANs on each cable. To highlight the cables of a VLAN, select the VLAN.",
        l3: "The prefixes that two or more devices use together.",
        bgp: "The sessions between your devices, and the sessions to each external AS.",
        ospf: "The interfaces with the same area and the same prefix, if the two sides are not passive.",
        tunnels: "The GRE, VXLAN, and IPsec tunnels, and the WireGuard peers.",
    };

    static readonly LINES: Record<Layer, [string, string]> = {
        l1: ["cable", "cables"],
        l2: ["cable", "cables"],
        l3: ["shared prefix", "shared prefixes"],
        bgp: ["session", "sessions"],
        ospf: ["adjacency", "adjacencies"],
        tunnels: ["tunnel", "tunnels"],
    };

    static isLayer(name: string | undefined): name is Layer {
        return GraphLayer.LAYERS.includes(name as Layer);
    }

    static count(layer: Layer, count: number): string {
        const [one, many] = GraphLayer.LINES[layer];
        return `${count} ${count === 1 ? one : many}`;
    }

    static oneSided(data: StudioData): GraphEdge[] {
        return data.graph.edges.filter((edge) => edge.oneSided && edge.layer !== "l2");
    }

    static keyOf(edge: GraphEdge): string {
        return `${edge.layer} ${edge.from} ${edge.to} ${edge.label}`;
    }

    private static levelOf(data: StudioData, node: GraphNode): ShownNode["level"] {
        if (node.kind !== "device") return undefined;

        const findings = data.findings.filter((finding) => finding.device === node.label);
        if (findings.some((finding) => finding.level === "error")) return "error";
        return findings.length ? "warning" : undefined;
    }

    static of(data: StudioData, layer: Layer, comparison?: Comparison): Shown {
        const added = new Set(comparison?.added.map(GraphLayer.keyOf));
        const nodeIds = new Set(data.graph.nodes.map((node) => node.id));
        const goneNodes = new Map((comparison?.removedNodes ?? []).filter((node) => !nodeIds.has(node.id)).map((node) => [node.id, node]));
        const known = (id: string) => nodeIds.has(id) || goneNodes.has(id);
        const gone = (comparison?.removed ?? []).filter((edge) => edge.layer === layer && known(edge.from) && known(edge.to));

        const lines = [
            ...data.graph.edges.filter((edge) => edge.layer === layer).map((edge) => ({ edge, gone: false })),
            ...gone.map((edge) => ({ edge, gone: true })),
        ];

        const seen = new Map<string, number>();
        const edges = lines.map(({ edge, gone }) => {
            const key = GraphLayer.keyOf(edge);
            const id = `${gone ? "gone " : ""}${key}`;
            const times = (seen.get(id) ?? 0) + 1;
            seen.set(id, times);

            return {
                ...edge,
                id: times === 1 ? id : `${id} (${times})`,
                keys: [key],
                ...(gone ? { gone: true as const } : {}),
                ...(!gone && added.has(key) ? { added: true as const } : {}),
            };
        });

        const drawn = GraphLayer.bundled(edges);
        const ends = new Set(drawn.flatMap((edge) => [edge.from, edge.to]));
        const nodes: ShownNode[] = data.graph.nodes
            .filter((node) => node.kind === "device" || ends.has(node.id))
            .map((node) => {
                const level = GraphLayer.levelOf(data, node);
                return { ...node, ...(level ? { level } : {}) };
            });
        for (const node of goneNodes.values()) if (ends.has(node.id)) nodes.push({ ...node, gone: true });

        return { nodes, edges: drawn };
    }

    static readonly MOST_SEPARATE_LINES = 3;

    private static bundled(edges: ShownEdge[]): ShownEdge[] {
        const byPair = new Map<string, ShownEdge[]>();
        for (const edge of edges) {
            const pair = `${[edge.from, edge.to].sort().join(" ")}${edge.gone ? " gone" : ""}`;
            byPair.set(pair, [...(byPair.get(pair) ?? []), edge]);
        }

        return [...byPair].flatMap(([pair, members]) => {
            const first = members[0]!;
            if (members.length <= GraphLayer.MOST_SEPARATE_LINES) return members;

            const vlans = new Map(members.flatMap((member) => member.vlans ?? []).map((vlan) => [vlan.id, vlan]));

            return [
                {
                    layer: first.layer,
                    from: first.from,
                    to: first.to,
                    label: `${members.length} ${GraphLayer.LINES[first.layer][1]}`,
                    detail: members.map((member) => member.label),
                    id: `${first.layer} ${pair} bundle`,
                    keys: members.flatMap((member) => member.keys),
                    members,
                    ...(members.some((member) => member.oneSided) ? { oneSided: true as const } : {}),
                    ...(members.some((member) => member.added) ? { added: true as const } : {}),
                    ...(first.gone ? { gone: true as const } : {}),
                    ...(vlans.size ? { vlans: [...vlans.values()].sort((a, b) => a.id - b.id) } : {}),
                },
            ];
        });
    }
}
