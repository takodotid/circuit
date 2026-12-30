import { afterEach, beforeEach, describe, expect, test } from "bun:test";

type Signals = { presenting: boolean; showFrom: number; start: () => void; stop: () => void; recolor: (colors: object) => void };
type SignalsCode = { GraphSignals: new (graph: object, canvas: object, colors: object) => Signals };
const signalsFile = "../../src/studio/app/src/lib/graph-signals";
const { GraphSignals } = (await import(signalsFile)) as SignalsCode;

type Line = { data?: Record<string, unknown>; classes?: string[]; opacity?: number; bend?: { x: number; y: number } };
type Dot = { x: number; y: number; color: string; ring: boolean };

const COLORS = { dot: "blue", lit: "yellow", ring: "navy", added: "green" };
const LINE_LENGTH = 1000;
const LATER = 60_000;

const page = globalThis as unknown as Record<"requestAnimationFrame" | "cancelAnimationFrame" | "devicePixelRatio", unknown>;
const before = { ...page };
let nextFrame: ((now: number) => void) | undefined;

beforeEach(() => {
    page.requestAnimationFrame = (frame: (now: number) => void) => {
        nextFrame = frame;
        return 1;
    };
    page.cancelAnimationFrame = () => (nextFrame = undefined);
    page.devicePixelRatio = 1;
});

afterEach(() => {
    for (const name of ["requestAnimationFrame", "cancelAnimationFrame", "devicePixelRatio"] as const) {
        if (before[name] === undefined) delete page[name];
        else page[name] = before[name];
    }
});

function drawing(lines: Line[], tags: { x: number; width: number }[] = []) {
    const dots: Dot[] = [];
    const calls: string[] = [];
    let at = { x: 0, y: 0 };
    const context = {
        fillStyle: "",
        setTransform: (...values: number[]) => calls.push(`transform ${values.join(" ")}`),
        clearRect: (...values: number[]) => {
            calls.push(`clear ${values.join(" ")}`);
            dots.length = 0;
        },
        beginPath: () => {},
        arc: (x: number, y: number) => (at = { x, y }),
        fill: () => dots.push({ ...at, color: context.fillStyle, ring: false }),
        stroke: () => (dots.at(-1)!.ring = true),
    };
    const canvas = { width: 0, height: 0, clientWidth: 800, clientHeight: 600, getContext: () => context };
    const graph = {
        zoom: () => 1,
        pan: () => ({ x: 7, y: 9 }),
        nodes: () => tags.map(({ x, width }) => ({ position: () => ({ x, y: 0 }), width: () => width, height: () => 40 })),
        edges: () =>
            lines.map(({ data = {}, classes = [], opacity = 1, bend }, index) => ({
                id: () => `line ${index}`,
                data: (name: string) => data[name],
                hasClass: (name: string) => classes.includes(name),
                visible: () => true,
                effectiveOpacity: () => opacity,
                sourceEndpoint: () => ({ x: 0, y: 0 }),
                targetEndpoint: () => ({ x: LINE_LENGTH, y: 0 }),
                controlPoints: () => bend && [bend],
            })),
    };

    const signals = new GraphSignals(graph, canvas, COLORS);
    signals.start();
    const frame = (now: number) => {
        nextFrame?.(now);
        return [...dots];
    };
    return { signals, frame, dots, calls };
}

describe("the dots on the lines", () => {
    test("a line has a dot only if its two ends declare it and it is not removed", () => {
        expect(drawing([{}]).frame(LATER)).toHaveLength(1);
        expect(drawing([{ data: { oneSided: true } }, { data: { gone: true } }]).frame(LATER)).toEqual([]);
    });

    test("a line that is almost transparent has no dot", () => {
        expect(drawing([{ opacity: 0.01 }]).frame(LATER)).toEqual([]);
    });

    test("the color of a dot shows the condition of its line", () => {
        const lines = [{}, { classes: ["lit"] }, { classes: ["picked"] }, { data: { added: true } }];
        expect(
            drawing(lines)
                .frame(LATER)
                .map(({ color, ring }) => [color, ring])
        ).toEqual([
            ["blue", false],
            ["yellow", true],
            ["yellow", true],
            ["green", false],
        ]);
    });

    test("the dots get the new colors when the page changes between light and dark", () => {
        const { signals, frame } = drawing([{}]);
        expect(frame(LATER)[0]!.color).toBe("blue");
        signals.recolor({ ...COLORS, dot: "white" });
        expect(frame(LATER)[0]!.color).toBe("white");
    });

    test("a line has one dot in each direction on a large screen", () => {
        const { signals, frame } = drawing([{}]);
        signals.presenting = true;
        const [first, second] = [frame(LATER), frame(LATER + 100)];

        expect(first).toHaveLength(2);
        expect(second[0]!.x).toBeGreaterThan(first[0]!.x);
        expect(second[1]!.x).toBeLessThan(first[1]!.x);
    });

    test("the dots move faster on a large screen", () => {
        const { signals, frame } = drawing([{}]);
        const distance = () => Math.abs(frame(LATER + 10)[0]!.x - frame(LATER)[0]!.x);
        const usual = distance();
        signals.presenting = true;

        expect(distance()).toBeGreaterThan(usual);
    });

    test("a dot moves along the bend of its line", () => {
        const [dot] = drawing([{ bend: { x: LINE_LENGTH / 2, y: 200 } }]).frame(LATER);
        const share = dot!.x / LINE_LENGTH;

        expect(dot!.y).toBeCloseTo(2 * share * (1 - share) * 200, 6);
    });

    test("a dot below a node does not show", () => {
        expect(drawing([{}], [{ x: LINE_LENGTH / 2, width: LINE_LENGTH * 2 }]).frame(LATER)).toEqual([]);
    });

    test("the dots start after the given time", () => {
        const { signals, frame } = drawing([{}]);
        signals.showFrom = LATER;

        expect(frame(LATER)).toEqual([]);
        expect(frame(LATER + 1000)).toHaveLength(1);
    });

    test("a stop clears the full canvas and stops the movement", () => {
        const { signals, frame, dots, calls } = drawing([{}]);
        frame(LATER);
        signals.stop();

        expect(calls.slice(-2)).toEqual(["transform 1 0 0 1 0 0", "clear 0 0 800 600"]);
        expect(dots).toEqual([]);
        expect(nextFrame).toBeUndefined();
    });
});
