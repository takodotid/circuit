import type { Layer } from "../../../../core/graph";

export type Point = { x: number; y: number };

/** An item with `apart` is always below all items without it. */
export type Box = { id: string; label: string; width: number; height: number; apart?: boolean };

export type Kept = Partial<Record<Layer, Record<string, [number, number]>>>;

export class GraphLayout {
    static readonly GAP = 24;
    static readonly ROW_GAP = 34;
    private static readonly IDEAL_LINE = 150;
    static readonly SHORTEST_LINE = 80;
    private static readonly FNV_OFFSET = 2166136261;
    private static readonly FNV_PRIME = 16777619;
    private static readonly UINT32_VALUES = 4294967296;
    private static readonly CIRCLE_STEP = 60;
    private static readonly NEIGHBOR_DISTANCE = 90;
    private static readonly ROUNDS = 500;
    private static readonly ROUNDS_WITH_FIXED_NODES = 200;
    private static readonly LARGEST_STEP = 40;
    private static readonly PUSH_REACH = 3;
    private static readonly SMALLEST_PUSH_GAP = 10;
    private static readonly CENTER_PULL = 0.15;
    private static readonly SEPARATE_ROUNDS = 80;
    private static readonly PARKED_WIDTH = 900;
    private static readonly PARKED_BELOW = 130;

    private readonly layers = new Map<Layer, Map<string, Point>>();

    constructor(kept: Kept = {}) {
        for (const [layer, places] of Object.entries(kept) as [Layer, Record<string, [number, number]>][]) {
            this.layers.set(layer, new Map(Object.entries(places).map(([id, [x, y]]) => [id, { x, y }])));
        }
    }

    places(layer: Layer): Map<string, Point> {
        let places = this.layers.get(layer);
        if (!places) {
            places = new Map();
            this.layers.set(layer, places);
        }
        return places;
    }

    forget(layer: Layer): void {
        this.places(layer).clear();
    }

    layOut(layer: Layer, boxes: readonly Box[], edges: readonly { from: string; to: string }[], seed?: ReadonlyMap<string, Point>): void {
        GraphLayout.arrange(boxes, edges, this.places(layer), seed);
    }

    kept(): Kept {
        const kept: Kept = {};
        for (const [layer, places] of this.layers) {
            kept[layer] = Object.fromEntries([...places].map(([id, point]) => [id, [Math.round(point.x), Math.round(point.y)]]));
        }
        return kept;
    }

    static hash(text: string): number {
        let value = GraphLayout.FNV_OFFSET;
        for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), GraphLayout.FNV_PRIME);
        return (value >>> 0) / GraphLayout.UINT32_VALUES;
    }

    private static between(a: Box, pa: Point, b: Box, pb: Point): { gap: number; x: number; y: number } {
        let dx = pa.x - pb.x;
        let dy = pa.y - pb.y;
        if (dx === 0 && dy === 0) {
            dx = GraphLayout.hash(a.id + b.id) - 0.5;
            dy = GraphLayout.hash(b.id + a.id) - 0.5;
        }

        const distance = Math.hypot(dx, dy);
        const x = dx / distance;
        const y = dy / distance;
        const inside = (box: Box) => Math.min(box.width / 2 / Math.abs(x), box.height / 2 / Math.abs(y));

        return { gap: distance - inside(a) - inside(b), x, y };
    }

    /** Pushes the nodes apart, pulls the ends of each line together, and keeps each node that has a position. */
    static arrange(
        all: readonly Box[],
        edges: readonly { from: string; to: string }[],
        places: Map<string, Point>,
        seed?: ReadonlyMap<string, Point>
    ): void {
        const half = (box: Box) => box.width / 2;
        const boxes = all.filter((box) => !box.apart);
        const fixed = new Set(boxes.filter((box) => places.has(box.id)).map((box) => box.id));

        const neighbors = new Map<string, Set<string>>();
        for (const edge of edges) {
            if (edge.from === edge.to) continue;
            neighbors.set(edge.from, (neighbors.get(edge.from) ?? new Set()).add(edge.to));
            neighbors.set(edge.to, (neighbors.get(edge.to) ?? new Set()).add(edge.from));
        }

        const loose = edges.length ? boxes.filter((box) => !neighbors.has(box.id) && !places.has(box.id)) : [];
        const linked = boxes.filter((box) => !loose.includes(box));

        const radius = GraphLayout.CIRCLE_STEP * Math.sqrt(linked.length + 1);

        for (const box of linked) {
            if (places.has(box.id)) continue;

            const start = seed?.get(box.id);
            if (start) {
                places.set(box.id, { ...start });
                continue;
            }

            const angle = GraphLayout.hash(box.id) * Math.PI * 2;
            const neighbor = [...(neighbors.get(box.id) ?? [])].map((id) => places.get(id)).find(Boolean);
            const distance = neighbor ? GraphLayout.NEIGHBOR_DISTANCE : radius;
            const origin = neighbor ?? { x: 0, y: 0 };
            places.set(box.id, { x: origin.x + Math.cos(angle) * distance, y: origin.y + Math.sin(angle) * distance });
        }

        const byId = new Map(linked.map((box) => [box.id, box]));
        const pairs = [...neighbors].flatMap(([from, tos]) =>
            [...tos].flatMap((to) => {
                const a = byId.get(from);
                const b = byId.get(to);
                return from < to && a && b ? [[a, b] as const] : [];
            })
        );

        const moving = linked.filter((box) => !fixed.has(box.id));
        if (moving.length) {
            GraphLayout.settle(linked, moving, pairs, places, fixed.size ? GraphLayout.ROUNDS_WITH_FIXED_NODES : GraphLayout.ROUNDS);
            GraphLayout.separate(linked, pairs, fixed, places, half);
        }

        GraphLayout.park(loose, linked, places, half);
        GraphLayout.park(
            all.filter((box) => box.apart),
            boxes,
            places,
            half
        );
    }

    private static settle(
        boxes: readonly Box[],
        moving: readonly Box[],
        pairs: readonly (readonly [Box, Box])[],
        places: Map<string, Point>,
        rounds: number
    ): void {
        const ideal = GraphLayout.IDEAL_LINE;
        const at = (id: string) => places.get(id)!;

        for (let round = 0; round < rounds; round++) {
            const heat = GraphLayout.LARGEST_STEP * (1 - round / rounds) + 1;
            const push = new Map(boxes.map((box) => [box.id, { x: 0, y: 0 }]));
            const pushOf = (id: string) => push.get(id)!;

            for (const [index, a] of boxes.entries()) {
                for (const b of boxes.slice(index + 1)) {
                    const { gap, x, y } = GraphLayout.between(a, at(a.id), b, at(b.id));

                    if (gap > ideal * GraphLayout.PUSH_REACH) continue;

                    const force = (ideal * ideal) / Math.max(gap, GraphLayout.SMALLEST_PUSH_GAP);
                    pushOf(a.id).x += x * force;
                    pushOf(a.id).y += y * force;
                    pushOf(b.id).x -= x * force;
                    pushOf(b.id).y -= y * force;
                }
            }

            for (const [a, b] of pairs) {
                const { gap, x, y } = GraphLayout.between(a, at(a.id), b, at(b.id));
                if (gap <= 0) continue;

                const force = (gap * gap) / ideal;
                pushOf(a.id).x -= x * force;
                pushOf(a.id).y -= y * force;
                pushOf(b.id).x += x * force;
                pushOf(b.id).y += y * force;
            }

            for (const box of moving) {
                const point = at(box.id);
                const force = pushOf(box.id);

                force.x -= point.x * GraphLayout.CENTER_PULL;
                force.y -= point.y * GraphLayout.CENTER_PULL;

                const length = Math.max(Math.hypot(force.x, force.y), 1);
                const step = Math.min(length, heat);
                point.x += (force.x / length) * step;
                point.y += (force.y / length) * step;
            }
        }
    }

    private static separate(
        boxes: readonly Box[],
        pairs: readonly (readonly [Box, Box])[],
        fixed: ReadonlySet<string>,
        places: Map<string, Point>,
        half: (box: Box) => number
    ): void {
        for (let round = 0; round < GraphLayout.SEPARATE_ROUNDS; round++) {
            let overlapping = false;

            for (const [a, b] of pairs) {
                const aMoves = !fixed.has(a.id);
                const bMoves = !fixed.has(b.id);
                if (!aMoves && !bMoves) continue;

                const pa = places.get(a.id)!;
                const pb = places.get(b.id)!;
                const { gap, x, y } = GraphLayout.between(a, pa, b, pb);
                if (gap >= GraphLayout.SHORTEST_LINE - 0.5) continue;

                overlapping = true;
                const distance = (GraphLayout.SHORTEST_LINE - gap) * (aMoves && bMoves ? 0.5 : 1);
                if (aMoves) {
                    pa.x += x * distance;
                    pa.y += y * distance;
                }
                if (bMoves) {
                    pb.x -= x * distance;
                    pb.y -= y * distance;
                }
            }

            for (const [index, a] of boxes.entries()) {
                for (const b of boxes.slice(index + 1)) {
                    const aMoves = !fixed.has(a.id);
                    const bMoves = !fixed.has(b.id);
                    if (!aMoves && !bMoves) continue;

                    const pa = places.get(a.id)!;
                    const pb = places.get(b.id)!;
                    const overlapX = half(a) + half(b) + GraphLayout.GAP - Math.abs(pa.x - pb.x);
                    const overlapY = (a.height + b.height) / 2 + GraphLayout.ROW_GAP - Math.abs(pa.y - pb.y);
                    if (overlapX <= 0 || overlapY <= 0) continue;

                    overlapping = true;
                    const share = aMoves && bMoves ? 0.5 : 1;
                    const sideways = overlapX < overlapY * 2;
                    const sign = sideways ? Math.sign(pa.x - pb.x) || 1 : Math.sign(pa.y - pb.y) || 1;
                    const distance = (sideways ? overlapX : overlapY) * share;

                    if (aMoves && sideways) pa.x += sign * distance;
                    if (aMoves && !sideways) pa.y += sign * distance;
                    if (bMoves && sideways) pb.x -= sign * distance;
                    if (bMoves && !sideways) pb.y -= sign * distance;
                }
            }

            if (!overlapping) return;
        }
    }

    private static park(loose: readonly Box[], linked: readonly Box[], places: Map<string, Point>, half: (box: Box) => number): void {
        if (!loose.length) return;

        const placed = linked.flatMap((box) => places.get(box.id) ?? []);
        const left = placed.length ? Math.min(...placed.map((point) => point.x)) : 0;
        const right = left + Math.max(placed.length ? Math.max(...placed.map((point) => point.x)) - left : 0, GraphLayout.PARKED_WIDTH);
        const row = Math.max(...loose.map((box) => box.height)) + GraphLayout.ROW_GAP;
        let x = left;
        let y = (placed.length ? Math.max(...placed.map((point) => point.y)) : 0) + GraphLayout.PARKED_BELOW;

        for (const box of [...loose].sort((a, b) => a.label.localeCompare(b.label))) {
            if (x > left && x + half(box) * 2 > right) {
                x = left;
                y += row;
            }

            places.set(box.id, { x: x + half(box), y });
            x += half(box) * 2 + GraphLayout.GAP;
        }
    }
}
