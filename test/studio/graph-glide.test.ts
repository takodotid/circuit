import { describe, expect, test } from "bun:test";
import { GraphGlide } from "../../src/studio/app/src/lib/graph-glide";
import type { GlideOptions, Motion } from "../../src/studio/app/src/lib/graph-glide";

function glide(options: GlideOptions = {}) {
    const shares: number[] = [];
    let next: ((now: number) => void) | undefined;
    let done = false;
    const running = new GraphGlide(
        (s) => shares.push(s),
        (frame) => (next = frame),
        { ...options, done: () => (done = true) }
    );

    const at = (now: number) => {
        const frame = next;
        next = undefined;
        frame?.(now);
    };
    return { running, shares, at, done: () => done };
}

const TIME = GraphGlide.TIME;
const point = (x: number, y: number) => ({ x, y, z: 0 });

describe("the time of a movement", () => {
    test("the share goes from 0 to 1, and then the movement stops", () => {
        const { running, shares, at, done } = glide();
        for (let now = 0; now <= TIME; now += 20) at(now);

        expect(shares.slice(0, 3)).toEqual([0, 20 / TIME, 40 / TIME]);
        expect(shares.at(-1)).toBe(1);
        expect(running.share).toBe(1);
        expect(done()).toBe(true);
    });

    test("after a slow frame, the movement continues from its last position", () => {
        const { shares, at } = glide();
        at(0);
        at(16);
        at(16 + 2000);

        expect(shares.at(-1)).toBeCloseTo((16 + GraphGlide.LONGEST_FRAME) / TIME, 9);
    });

    test("a movement that a user stops does not get to its end", () => {
        const { running, shares, at, done } = glide();
        at(0);
        at(100);
        running.stop();
        at(200);

        expect(shares).toHaveLength(2);
        expect(done()).toBe(false);
    });

    test("a new movement continues from the last frame of the previous movement", () => {
        const { shares, at } = glide({ since: 1000 });
        at(1016);

        expect(shares).toEqual([16 / TIME]);
    });

    test("a movement tells the time of its last frame", () => {
        const { running, at } = glide();
        expect(running.lastFrame).toBeUndefined();
        at(0);
        at(16);
        expect(running.lastFrame).toBe(16);
    });

    test("a movement can have a different time", () => {
        const { shares, at } = glide({ time: 100 });
        at(0);
        at(25);

        expect(shares).toEqual([0, 0.25]);
    });
});

describe("the position and the speed", () => {
    test("a movement starts slowly, is fast in the middle, and stops slowly", () => {
        const motion: Motion = { from: point(0, 0), to: point(100, -50), speed: GraphGlide.AT_REST };

        expect(GraphGlide.at(motion, 0, TIME)).toEqual(point(0, 0));
        expect(GraphGlide.at(motion, 0.5, TIME)).toEqual(point(50, -25));
        expect(GraphGlide.at(motion, 1, TIME)).toEqual(point(100, -50));
        expect(GraphGlide.speedAt(motion, 0, TIME)).toEqual(GraphGlide.AT_REST);
        expect(GraphGlide.speedAt(motion, 1, TIME).x).toBeCloseTo(0, 9);
        expect(GraphGlide.at(motion, 0.1, TIME).x).toBeLessThan(GraphGlide.at(motion, 0.55, TIME).x - GraphGlide.at(motion, 0.45, TIME).x);
    });

    test("a new movement starts at the speed of the previous movement", () => {
        const first: Motion = { from: point(0, 0), to: point(300, 0), speed: GraphGlide.AT_REST };
        const halfway = 0.4;
        const next: Motion = {
            from: GraphGlide.at(first, halfway, TIME),
            to: point(0, 200),
            speed: GraphGlide.speedAt(first, halfway, TIME),
        };

        expect(GraphGlide.speedAt(next, 0, TIME)).toEqual(GraphGlide.speedAt(first, halfway, TIME));
        expect(GraphGlide.at(next, 1, TIME).x).toBeCloseTo(0, 9);
        expect(GraphGlide.at(next, 1, TIME).y).toBeCloseTo(200, 9);
        expect(GraphGlide.speedAt(next, 1, TIME).x).toBeCloseTo(0, 9);
    });

    test("the speed is the change of the position in each millisecond", () => {
        const motion: Motion = { from: point(10, 0), to: point(-90, 40), speed: point(0.5, -0.2) };
        for (const s of [0.1, 0.3, 0.5, 0.8]) {
            const step = 1e-6;
            const ahead = GraphGlide.at(motion, s + step, TIME);
            const behind = GraphGlide.at(motion, s - step, TIME);
            const speed = GraphGlide.speedAt(motion, s, TIME);
            expect(speed.x).toBeCloseTo((ahead.x - behind.x) / (2 * step * TIME), 5);
            expect(speed.y).toBeCloseTo((ahead.y - behind.y) / (2 * step * TIME), 5);
        }
    });
});

describe("the position of a view", () => {
    test("the zoom changes smoothly between two views", () => {
        const size = { width: 800, height: 600 };
        const from = { zoom: 0.5, pan: { x: 100, y: 40 } };
        const to = { zoom: 2, pan: { x: -300, y: 200 } };

        const back = GraphGlide.viewAt(GraphGlide.placeOf(from, size), size);
        expect(back.zoom).toBeCloseTo(from.zoom, 9);
        expect(back.pan.x).toBeCloseTo(from.pan.x, 9);
        expect(back.pan.y).toBeCloseTo(from.pan.y, 9);

        const motion: Motion = { from: GraphGlide.placeOf(from, size), to: GraphGlide.placeOf(to, size), speed: GraphGlide.AT_REST };
        expect(GraphGlide.viewAt(GraphGlide.at(motion, 0.5, TIME), size).zoom).toBeCloseTo(1, 9);
    });
});
