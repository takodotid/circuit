import { describe, expect, test } from "bun:test";
import type { GraphEdge, GraphNode } from "../../src/core/graph";
import { GraphLayer } from "../../src/studio/app/src/lib/graph-layer";
import type { StudioData } from "../../src/studio/types";

const device = (name: string): GraphNode => ({ id: `device:${name}`, kind: "device", label: name, detail: [] });
const cable = (from: string, to: string, label: string): GraphEdge => ({
    layer: "l1",
    from: `device:${from}`,
    to: `device:${to}`,
    label,
    detail: [`${from} to ${to}`],
});

function data(edges: GraphEdge[], nodes: GraphNode[] = [device("edge-01"), device("tor-01"), device("tor-02")]): StudioData {
    return {
        graph: { nodes, edges },
        findings: [{ level: "error", device: "tor-01", message: "something is wrong" }],
    } as unknown as StudioData;
}

const comparison = (removed: GraphEdge[], removedNodes: GraphNode[] = []) => ({ name: "main", added: [], removed, removedNodes });

describe("a layer of the graph", () => {
    test("a layer shows all devices, and the other nodes at the ends of its lines", () => {
        const outside: GraphNode = { id: "as:6939", kind: "outside", label: "AS6939", detail: ["Hurricane Electric"] };
        const session: GraphEdge = { layer: "bgp", from: "device:edge-01", to: "as:6939", label: "transit", detail: [] };
        const shown = GraphLayer.of(
            data([session, cable("edge-01", "tor-01", "1 to 1")], [device("edge-01"), device("tor-01"), outside]),
            "bgp"
        );

        expect(shown.nodes.map((node) => node.id)).toEqual(["device:edge-01", "device:tor-01", "as:6939"]);
        expect(shown.edges.map((edge) => edge.id)).toEqual(["bgp device:edge-01 as:6939 transit"]);
        expect(shown.nodes.find((node) => node.id === "device:tor-01")?.level).toBe("error");
    });

    test("two lines with the same data have different IDs", () => {
        const shown = GraphLayer.of(data([cable("edge-01", "tor-01", "same"), cable("edge-01", "tor-01", "same")]), "l1");

        expect(shown.edges.map((edge) => edge.id)).toEqual([
            "l1 device:edge-01 device:tor-01 same",
            "l1 device:edge-01 device:tor-01 same (2)",
        ]);
    });

    test("more than three lines between two nodes become one line with a list", () => {
        const four = ["1", "2", "3", "4"].map((port) => cable("edge-01", "tor-01", `${port} to ${port}`));
        const three = ["1", "2", "3"].map((port) => cable("edge-01", "tor-02", `${port} to ${port}`));
        const shown = GraphLayer.of(data([...four, ...three]), "l1");

        const bundle = shown.edges.find((edge) => edge.members);
        expect(bundle?.label).toBe("4 cables");
        expect(bundle?.members?.map((member) => member.label)).toEqual(["1 to 1", "2 to 2", "3 to 3", "4 to 4"]);
        expect(bundle?.keys).toHaveLength(4);
        expect(shown.edges.filter((edge) => edge.to === "device:tor-02")).toHaveLength(3);
    });

    test("a comparison shows the new lines, the removed lines, and the removed nodes", () => {
        const kept = cable("edge-01", "tor-01", "1 to 1");
        const added = cable("edge-01", "tor-02", "2 to 1");
        const gone = cable("tor-01", "tor-02", "5 to 5");
        const goneWithItsDevice = cable("edge-01", "tor-09", "3 to 1");

        const shown = GraphLayer.of(data([kept, added]), "l1", {
            name: "main",
            added: [added],
            removed: [gone, goneWithItsDevice],
            removedNodes: [device("tor-09")],
        });

        expect(shown.edges.map((edge) => [edge.label, Boolean(edge.added), Boolean(edge.gone)])).toEqual([
            ["1 to 1", false, false],
            ["2 to 1", true, false],
            ["5 to 5", false, true],
            ["3 to 1", false, true],
        ]);
        expect(shown.nodes.map((node) => [node.id, Boolean(node.gone)])).toEqual([
            ["device:edge-01", false],
            ["device:tor-01", false],
            ["device:tor-02", false],
            ["device:tor-09", true],
        ]);
    });

    test("a layer shows a removed node only if a removed line ends at the node", () => {
        const goneWithItsDevice = cable("edge-01", "tor-09", "3 to 1");

        expect(GraphLayer.of(data([]), "bgp", comparison([goneWithItsDevice], [device("tor-09")])).nodes.map((node) => node.id)).toEqual([
            "device:edge-01",
            "device:tor-01",
            "device:tor-02",
        ]);
    });

    test("a removed line and a new line with the same data have different IDs", () => {
        const line = cable("edge-01", "tor-01", "1 to 1");
        const shown = GraphLayer.of(data([line]), "l1", comparison([line]));

        expect(shown.edges.map((edge) => edge.id)).toEqual([
            "l1 device:edge-01 device:tor-01 1 to 1",
            "gone l1 device:edge-01 device:tor-01 1 to 1",
        ]);
        expect(new Set(shown.edges.flatMap((edge) => edge.keys)).size).toBe(1);
    });

    test("one line for many lines has each VLAN one time, in the sequence of the VLAN IDs", () => {
        const vlan = (id: number) => ({ name: `vlan-${id}`, id, untagged: false });
        const lines = [[30], [10, 30], [20], [10]].map((ids, index) => ({
            ...cable("edge-01", "tor-01", `${index}`),
            layer: "l2" as const,
            vlans: ids.map(vlan),
        }));

        expect(GraphLayer.of(data(lines), "l2").edges.map((edge) => edge.vlans)).toEqual([[vlan(10), vlan(20), vlan(30)]]);
    });

    test("a cable that only one end declares counts one time, although two layers show it", () => {
        const line: GraphEdge = { ...cable("edge-01", "tor-01", "1 to 1"), oneSided: true };

        expect(GraphLayer.oneSided(data([line, { ...line, layer: "l2" }, cable("edge-01", "tor-02", "2 to 1")]))).toEqual([line]);
    });

    test("a device shows its most important problem", () => {
        const withFindings = (levels: ("error" | "warning")[]) => ({
            ...data([]),
            findings: levels.map((level) => ({ level, device: "tor-01", message: "" })),
        });
        const levelOf = (levels: ("error" | "warning")[]) =>
            GraphLayer.of(withFindings(levels) as unknown as StudioData, "l1").nodes.find((node) => node.label === "tor-01")?.level;

        expect([levelOf([]), levelOf(["warning"]), levelOf(["warning", "error"])]).toEqual([undefined, "warning", "error"]);
    });

    describe("external equipment", () => {
        const carrier: GraphNode = { id: "outside:Example ISP", kind: "outside", label: "Example ISP", detail: [] };
        const toCarrier: GraphEdge = { ...cable("tor-02", "x", "sfp-1"), to: carrier.id };
        const network = data(
            [cable("edge-01", "tor-01", "1 to 1"), toCarrier, { ...toCarrier, layer: "l2" }],
            [device("edge-01"), device("tor-01"), device("tor-02"), device("spare"), carrier]
        );
        const names = (layer: "l1" | "l2", withoutOutside: boolean) =>
            GraphLayer.of(network, layer, undefined, { withoutOutside }).nodes.map((node) => node.label + (node.apart ? ", apart" : ""));

        test("the cable layers show it, and the user can hide it", () => {
            expect(names("l1", false)).toEqual(["edge-01", "tor-01", "tor-02", "spare, apart", "Example ISP"]);
            expect(names("l1", true)).toEqual(["edge-01", "tor-01", "tor-02", "spare, apart"]);
            expect(names("l2", true)).toEqual(["edge-01", "tor-01", "tor-02", "spare"]);
            expect(GraphLayer.outsideCables(network, "l1")).toEqual([toCarrier]);
        });

        test("a different layer keeps its external nodes", () => {
            const as: GraphNode = { id: "as:6939", kind: "outside", label: "AS6939", detail: [] };
            const session: GraphEdge = { layer: "bgp", from: "device:edge-01", to: as.id, label: "transit", detail: [] };
            const shown = GraphLayer.of(data([session], [device("edge-01"), as]), "bgp", undefined, { withoutOutside: true });
            expect(shown.nodes).toHaveLength(2);
            expect(GraphLayer.outsideCables(data([session], [device("edge-01"), as]), "bgp")).toEqual([]);
        });
    });

    test("no device is apart if the network has no cable", () => {
        expect(GraphLayer.of(data([]), "l1").nodes.some((node) => node.apart)).toBe(false);
    });

    test("the ports without a link are the ports in the config", () => {
        const devices = [
            {
                name: "edge-01",
                interfaces: { ethernet: { "sfp-1": { link: { outside: "Example ISP" } }, "sfp-2": { description: "Server" } } },
            },
            { name: "tor-01", interfaces: {} },
        ];
        expect(GraphLayer.portsWithoutLink({ devices } as unknown as StudioData)).toEqual([{ device: "edge-01", ports: ["sfp-2"] }]);
    });

    test("a count uses the correct name of the lines", () => {
        expect([GraphLayer.count("l1", 1), GraphLayer.count("bgp", 3)]).toEqual(["1 cable", "3 sessions"]);
    });
});
