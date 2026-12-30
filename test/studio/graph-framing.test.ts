import { describe, expect, test } from "bun:test";
import { GraphFraming } from "../../src/studio/app/src/lib/graph-framing";

const CANVAS = { width: 800, height: 600 };
const tag = (x: number, y: number) => ({ x, y, width: 100, height: 60 });
const options = { padding: 50, smallestZoom: 0.2 };

describe("the view of a group of nodes", () => {
    test("the view shows all the nodes with an empty area around them", () => {
        const view = GraphFraming.of([tag(0, 0), tag(900, 100)], CANVAS, options)!;

        expect(view.zoom).toBeCloseTo(0.7, 9);
        expect(-50 * view.zoom + view.pan.x).toBeCloseTo(50, 9);
        expect(950 * view.zoom + view.pan.x).toBeCloseTo(750, 9);
        expect(50 * view.zoom + view.pan.y).toBeCloseTo(300, 9);
    });

    test("the zoom does not go above the limit for a small network", () => {
        expect(GraphFraming.of([tag(0, 0)], CANVAS, options)).toEqual({ zoom: GraphFraming.LARGEST_ZOOM, pan: { x: 400, y: 300 } });
    });

    test("the zoom does not go below the limit of the canvas", () => {
        expect(GraphFraming.of([tag(0, 0), tag(90_000, 0)], CANVAS, options)?.zoom).toBe(options.smallestZoom);
    });

    test("the first view of a large network is at the given device, with a zoom that lets the user read the names", () => {
        const large = [tag(0, 0), tag(9000, 0)];
        const readableAt = { x: 9000, y: 0 };

        expect(GraphFraming.of(large, CANVAS, { ...options, readableAt })).toEqual(
            GraphFraming.around(readableAt, CANVAS, GraphFraming.SMALLEST_READABLE_ZOOM)
        );
    });

    test("the first view of a small network shows all the nodes", () => {
        const small = [tag(0, 0), tag(900, 100)];

        expect(GraphFraming.of(small, CANVAS, { ...options, readableAt: { x: 0, y: 0 } })).toEqual(GraphFraming.of(small, CANVAS, options));
    });

    test("no nodes give no view", () => {
        expect(GraphFraming.of([], CANVAS, options)).toBeUndefined();
    });
});
