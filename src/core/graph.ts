export type Layer = "l1" | "l2" | "l3" | "bgp" | "ospf" | "tunnels";

export type GraphNode = {
    id: string;
    kind: "device" | "segment" | "outside";
    label: string;
    detail: string[];
};

export type CarriedVlan = {
    name: string;
    id: number;
    untagged: boolean;
};

export type GraphEdge = {
    layer: Layer;
    from: string;
    to: string;
    label: string;
    detail: string[];
    oneSided?: true;
    vlans?: CarriedVlan[];
};

export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };
