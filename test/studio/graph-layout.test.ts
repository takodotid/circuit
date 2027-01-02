import { describe, expect, test } from "bun:test";
import { GraphLayout } from "../../src/studio/app/src/lib/graph-layout";
import type { Box, Point } from "../../src/studio/app/src/lib/graph-layout";

const box = (id: string, width = 120): Box => ({ id, label: id.replace("device:", ""), width, height: 62 });

function overlap(places: Map<string, Point>, a: Box, b: Box): boolean {
    const pa = places.get(a.id)!;
    const pb = places.get(b.id)!;
    return Math.abs(pa.x - pb.x) < (a.width + b.width) / 2 && Math.abs(pa.y - pb.y) < 40;
}

function shown(places: Map<string, Point>, a: Box, b: Box): number {
    const pa = places.get(a.id)!;
    const pb = places.get(b.id)!;
    const distance = Math.hypot(pa.x - pb.x, pa.y - pb.y);
    const x = Math.abs(pa.x - pb.x) / distance;
    const y = Math.abs(pa.y - pb.y) / distance;
    const inside = (tag: Box) => Math.min(tag.width / 2 / x, tag.height / 2 / y);
    return distance - inside(a) - inside(b);
}

describe("the layout of the graph", () => {
    test("a node with a position keeps it, and a new node starts near its neighbor", () => {
        const places = new Map<string, Point>([
            ["device:edge-01", { x: 0, y: 0 }],
            ["device:tor-01", { x: 300, y: 0 }],
        ]);
        const boxes = [box("device:edge-01"), box("device:tor-01"), box("device:tor-02")];
        const edges = [
            { from: "device:edge-01", to: "device:tor-01" },
            { from: "device:tor-01", to: "device:tor-02" },
        ];

        GraphLayout.arrange(boxes, edges, places);

        expect(places.get("device:edge-01")).toEqual({ x: 0, y: 0 });
        expect(places.get("device:tor-01")).toEqual({ x: 300, y: 0 });
        const added = places.get("device:tor-02")!;
        expect(Math.hypot(added.x - 300, added.y)).toBeLessThan(400);
    });

    test("a new layer starts from the positions of a different layer", () => {
        const places = new Map<string, Point>();
        const seed = new Map<string, Point>([
            ["device:west", { x: -400, y: 0 }],
            ["device:east", { x: 400, y: 0 }],
            ["device:south", { x: 0, y: 400 }],
        ]);
        const boxes = [box("device:west"), box("device:east"), box("device:south")];

        GraphLayout.arrange(boxes, [{ from: "device:west", to: "device:east" }], places, seed);

        expect(places.get("device:west")!.x).toBeLessThan(places.get("device:east")!.x);
    });

    test("devices without a line are in a row below the network, in the sequence of their names", () => {
        const places = new Map<string, Point>();
        const boxes = [box("device:a"), box("device:b"), box("device:zulu"), box("device:alpha")];

        GraphLayout.arrange(boxes, [{ from: "device:a", to: "device:b" }], places);

        const drawn = Math.max(places.get("device:a")!.y, places.get("device:b")!.y);
        const alpha = places.get("device:alpha")!;
        const zulu = places.get("device:zulu")!;
        expect(alpha.y).toBeGreaterThan(drawn);
        expect(alpha.y).toBe(zulu.y);
        expect(alpha.x).toBeLessThan(zulu.x);
    });

    test("an apart device is always below the other devices, also after it had a different position", () => {
        const layout = new GraphLayout();
        const box = (id: string, apart = false) => ({ id, label: id, width: 100, height: 60, apart });
        const line = [{ from: "a", to: "b" }];

        layout.layOut("l1", [box("a"), box("b"), box("c")], [...line, { from: "b", to: "c" }]);
        layout.layOut("l1", [box("a"), box("b"), box("c", true)], line);

        const y = (id: string) => layout.places("l1").get(id)!.y;
        expect(y("c")).toBeGreaterThan(Math.max(y("a"), y("b")) + 60);
    });

    test("devices without a line start a second row if the first row is full", () => {
        const places = new Map<string, Point>();
        const names = Array.from({ length: 12 }, (_, index) => `device:spare-${String(index).padStart(2, "0")}`);
        const boxes = [box("device:a"), box("device:b"), ...names.map((name) => box(name, 200))];

        GraphLayout.arrange(boxes, [{ from: "device:a", to: "device:b" }], places);

        const rows = [...new Set(names.map((name) => places.get(name)!.y))];
        expect(rows.length).toBeGreaterThan(1);
        expect(rows).toEqual(rows.toSorted((a, b) => a - b));
        expect(rows[1]! - rows[0]!).toBe(62 + GraphLayout.ROW_GAP);
        const firstOfRow = rows.map((y) => places.get(names.find((name) => places.get(name)!.y === y)!)!.x);
        expect(new Set(firstOfRow).size).toBe(1);
    });

    test("there is no overlap between the nodes", () => {
        const places = new Map<string, Point>();
        const boxes = [box("device:core", 200), ...Array.from({ length: 14 }, (_, index) => box(`device:access-${index}`, 180))];
        const edges = boxes.slice(1).map((leaf) => ({ from: "device:core", to: leaf.id }));

        GraphLayout.arrange(boxes, edges, places);

        for (const [index, a] of boxes.entries()) for (const b of boxes.slice(index + 1)) expect(overlap(places, a, b)).toBe(false);
    });

    test("each line is long enough to see, also between wide nodes", () => {
        const places = new Map<string, Point>();
        const boxes = [
            box("device:core", 320),
            box("device:edge", 320),
            ...Array.from({ length: 8 }, (_, index) => box(`device:access-${index}`, 300)),
        ];
        const edges = [{ from: "device:core", to: "device:edge" }, ...boxes.slice(2).map((leaf) => ({ from: "device:core", to: leaf.id }))];

        GraphLayout.arrange(boxes, edges, places);

        const byId = new Map(boxes.map((each) => [each.id, each]));
        for (const edge of edges)
            expect(shown(places, byId.get(edge.from)!, byId.get(edge.to)!)).toBeGreaterThanOrEqual(GraphLayout.SHORTEST_LINE - 1);
    });

    test("each line is long enough to see, also if each node has a line to all other nodes", () => {
        const places = new Map<string, Point>();
        const boxes = Array.from({ length: 8 }, (_, index) => box(`device:core-0${index + 1}`, 200));
        const pairs = boxes.flatMap((a, index) => boxes.slice(index + 1).map((b) => [a, b] as const));

        GraphLayout.arrange(
            boxes,
            pairs.map(([a, b]) => ({ from: a.id, to: b.id })),
            places
        );

        for (const [a, b] of pairs) expect(shown(places, a, b)).toBeGreaterThanOrEqual(GraphLayout.SHORTEST_LINE - 1);
    });

    test("the same network always gets the same layout", () => {
        const boxes = [box("device:a"), box("device:b"), box("device:c")];
        const edges = [
            { from: "device:a", to: "device:b" },
            { from: "device:b", to: "device:c" },
        ];
        const first = new Map<string, Point>();
        const second = new Map<string, Point>();

        GraphLayout.arrange(boxes, edges, first);
        GraphLayout.arrange(boxes, edges, second);

        expect([...second]).toEqual([...first]);
    });

    test("each layer keeps its positions until a reset", () => {
        const layouts = new GraphLayout({ l1: { "device:a": [10, 20] } });

        expect(layouts.places("l1").get("device:a")).toEqual({ x: 10, y: 20 });
        expect(layouts.places("bgp").size).toBe(0);

        layouts.forget("l1");
        expect(layouts.places("l1").size).toBe(0);

        layouts.layOut("bgp", [box("device:a"), box("device:b")], [{ from: "device:a", to: "device:b" }]);
        expect([...layouts.places("bgp").keys()]).toEqual(["device:a", "device:b"]);
        expect(layouts.places("l1").size).toBe(0);
    });

    test("two nodes in a column have a gap between them, if their heights are different", () => {
        const places = new Map<string, Point>();
        const boxes = Array.from({ length: 6 }, (_, index) => ({ ...box(`device:core-0${index + 1}`, 220), height: index % 2 ? 122 : 90 }));
        const edges = boxes.slice(1).map((other) => ({ from: boxes[0]!.id, to: other.id }));

        GraphLayout.arrange(boxes, edges, places);

        for (const [index, a] of boxes.entries()) {
            for (const b of boxes.slice(index + 1)) {
                const [pa, pb] = [places.get(a.id)!, places.get(b.id)!];
                const beside = Math.abs(pa.x - pb.x) >= (a.width + b.width) / 2;
                const gap = Math.abs(pa.y - pb.y) - (a.height + b.height) / 2;
                expect(beside || gap >= GraphLayout.ROW_GAP - 1, `${a.id} and ${b.id}`).toBe(true);
            }
        }
    });

    test("the browser keeps the positions without decimals", () => {
        const layouts = new GraphLayout();
        layouts.places("l1").set("device:a", { x: 10.4, y: -20.6 });

        expect(layouts.kept()).toEqual({ l1: { "device:a": [10, -21] } });
        expect(new GraphLayout(layouts.kept()).places("l1").get("device:a")).toEqual({ x: 10, y: -21 });
    });

    test("two nodes that start at the same position move apart", () => {
        const places = new Map<string, Point>();
        const boxes = [box("device:a"), box("device:b")];
        const seed = new Map(boxes.map(({ id }) => [id, { x: 0, y: 0 }]));

        GraphLayout.arrange(boxes, [{ from: "device:a", to: "device:b" }], places, seed);

        expect(overlap(places, boxes[0]!, boxes[1]!)).toBe(false);
    });

    test("two parts of the network without a line between them stay near each other", () => {
        const places = new Map<string, Point>();
        const boxes = ["a", "b", "c", "d"].map((name) => box(`device:${name}`));
        const edges = [
            { from: "device:a", to: "device:b" },
            { from: "device:c", to: "device:d" },
        ];

        GraphLayout.arrange(boxes, edges, places);

        const middle = (one: string, two: string) => {
            const [a, b] = [places.get(`device:${one}`)!, places.get(`device:${two}`)!];
            return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        };
        const [first, second] = [middle("a", "b"), middle("c", "d")];
        expect(Math.hypot(first.x - second.x, first.y - second.y)).toBeLessThan(1000);
    });

    test("a line with the same node at its two ends does not change the layout", () => {
        const boxes = [box("device:a"), box("device:b")];
        const edge = { from: "device:a", to: "device:b" };
        const first = new Map<string, Point>();
        const second = new Map<string, Point>();

        GraphLayout.arrange(boxes, [edge], first);
        GraphLayout.arrange(boxes, [edge, { from: "device:a", to: "device:a" }], second);

        expect([...second]).toEqual([...first]);
    });
});
