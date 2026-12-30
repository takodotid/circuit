import cytoscape from "cytoscape";
import { describe, expect, test } from "bun:test";
import type { StylesheetJson } from "cytoscape";

type Tag = { width: number; height: number; shift: number; image?: string };
type Look = {
    GraphLook: {
        style: (colors: object, still: boolean) => StylesheetJson;
        colors: () => Record<string, unknown>;
        tag: (node: object, colors: object) => Tag;
    };
};
const lookFile = "../../src/studio/app/src/lib/graph-look";
const { GraphLook } = (await import(lookFile)) as Look;

const COLORS = {
    dark: false,
    bg: "#eff2f9",
    surface: "#ffffff",
    text: "#11141b",
    muted: "#49536a",
    edge: "#7b86a0",
    link: "#0a47b8",
    cobalt: "#0a47b9",
    navy: "#0a1a36",
    yellow: "#f8e347",
    yellowDeep: "#e8cd1c",
    selected: "#fff7c2",
    warning: "#b35a00",
    error: "#c0262c",
    ok: "#11733b",
    font: "sans-serif",
    mono: "monospace",
};

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(",")})`;

function styleOf(kind: "node" | "line", data: object = {}, classes = "", still = false): (name: string) => string {
    const graph = cytoscape({
        headless: true,
        styleEnabled: true,
        style: GraphLook.style(COLORS, still),
        elements: [
            { data: { id: "node", label: "edge-01", kind: "outside", level: "", width: 80, height: 34, ...(kind === "node" ? data : {}) } },
            { data: { id: "end", label: "tor-01", kind: "outside", level: "", width: 80, height: 34 } },
            { data: { id: "line", source: "node", target: "end", label: "1 to 1", ...(kind === "line" ? data : {}) } },
        ],
    });
    const element = graph.getElementById(kind);
    element.addClass(classes);
    return (name) => String(element.style(name));
}

describe("the look of a line", () => {
    test("a line that only one end declares has dashes and the warning color", () => {
        const style = styleOf("line", { oneSided: true });
        expect([style("line-style"), style("line-color")]).toEqual(["dashed", rgb(COLORS.warning)]);
    });

    test("a new line and a removed line of a comparison look different", () => {
        const added = styleOf("line", { added: true });
        const removed = styleOf("line", { gone: true });
        expect([added("line-style"), added("line-color")]).toEqual(["solid", rgb(COLORS.ok)]);
        expect([removed("line-style"), removed("line-color")]).toEqual(["dashed", rgb(COLORS.error)]);
    });

    test("the lines are thicker on a large screen", () => {
        expect(parseFloat(styleOf("line", {}, "heavy")("width"))).toBeGreaterThan(parseFloat(styleOf("line")("width")));
    });
});

describe("the look of a node", () => {
    test("a highlighted device keeps the frame of its problem", () => {
        const frame = (level: string) => styleOf("node", { level }, "touring")("border-color");
        expect([frame(""), frame("warning"), frame("error")]).toEqual([COLORS.navy, COLORS.warning, COLORS.error].map(rgb));
    });

    test("the name of a device is on the drawing of its front, and the other nodes have no drawing", () => {
        const page = globalThis as { document?: unknown };
        const context = { font: "", measureText: (text: string) => ({ width: text.length * 9 }) };
        page.document = { createElement: () => ({ getContext: () => context }) };
        try {
            const outside = GraphLook.tag({ kind: "outside", label: "AS64501", detail: [] }, COLORS);
            expect(outside).toEqual({ width: "AS64501".length * 9 + 28, height: 34, shift: 0, lift: 0 } as Tag);
            expect(context.font).toBe("400 12px monospace");

            const model = 'a "new" & <old> model';
            const device = GraphLook.tag({ kind: "device", label: "edge-01", detail: [model] }, COLORS);
            expect(device.width).toBeGreaterThan(model.length * 9);
            expect(decodeURIComponent(device.image!)).toContain(">a &quot;new&quot; &amp; &lt;old&gt; model</text>");

            const style = styleOf("node", { kind: "device", ...device, picked: device.image, touring: device.image });
            expect(parseFloat(style("text-margin-x"))).toBeCloseTo(device.shift, 3);
        } finally {
            delete page.document;
        }
    });

    test("the graph uses the colors of the page", () => {
        const page = globalThis as { document?: unknown; getComputedStyle?: unknown; matchMedia?: unknown };
        const { matchMedia } = page;
        page.document = { documentElement: {} };
        page.getComputedStyle = () => ({ getPropertyValue: (name: string) => ` value of ${name}` });
        page.matchMedia = () => ({ matches: true });
        try {
            const colors = GraphLook.colors();
            expect(colors).toMatchObject({
                dark: true,
                bg: "value of --bg",
                link: "value of --accent",
                yellowDeep: "value of --yellow-deep",
            });
            expect(Object.keys(colors).toSorted()).toEqual(Object.keys(COLORS).toSorted());
        } finally {
            delete page.document;
            delete page.getComputedStyle;
            if (matchMedia) page.matchMedia = matchMedia;
            else delete page.matchMedia;
        }
    });

    test("a removed node has a frame with dashes", () => {
        expect(styleOf("node", { gone: true })("border-style")).toBe("dashed");
    });
});

describe("the changes of the look", () => {
    for (const kind of ["node", "line"] as const) {
        test(`${kind}: a hidden part stays hidden while the graph dims it`, () => {
            const style = styleOf(kind, {}, "dim unseen");
            expect([style("opacity"), style("transition-property")]).toEqual(["0", "none"]);
        });

        test(`${kind}: the look changes immediately if the user wants less movement`, () => {
            expect(parseFloat(styleOf(kind, {}, "", true)("transition-duration"))).toBe(0);
            expect(parseFloat(styleOf(kind)("transition-duration"))).toBeGreaterThan(0);
        });
    }
});
