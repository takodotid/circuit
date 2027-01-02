import { describe, expect, test } from "bun:test";
import { GraphSvg } from "../../src/studio/app/src/lib/graph-svg";

describe("the graph as an SVG", () => {
    test("a group is a frame without a fill, with its title above", () => {
        const look = { fill: "#fff", stroke: "#49536a", strokeWidth: 1, dash: [6, 3], color: "#49536a", fontSize: 13, opacity: 1 };
        const svg = GraphSvg.of({
            box: { x: 0, y: 0, width: 200, height: 100 },
            background: "#eff2f9",
            font: "sans-serif",
            nodes: [
                {
                    x: 100,
                    y: 50,
                    width: 120,
                    height: 60,
                    label: "No cable",
                    titleAbove: true,
                    fontFamily: "Gothic",
                    fontWeight: "700",
                    ...look,
                },
            ],
            edges: [],
        });

        expect(svg).toContain('<rect x="40" y="20" width="120" height="60" rx="8" fill="none"');
        expect(svg).toContain('<text x="100" y="7"');
    });

    test("the file has the lines below the nodes, with the styles from the screen", () => {
        const svg = GraphSvg.of({
            box: { x: 0, y: 0, width: 200, height: 100 },
            background: "#eff2f9",
            font: '"Special Gothic", sans-serif',
            nodes: [
                {
                    x: 20,
                    y: 50,
                    width: 60,
                    height: 34,
                    label: "edge-01",
                    fill: "#fff",
                    stroke: "#11141b",
                    strokeWidth: 2,
                    dash: [],
                    color: "#11141b",
                    fontSize: 13,
                    fontFamily: "Special Gothic",
                    fontWeight: "700",
                    opacity: 1,
                    device: {
                        frame: "#7b86a0",
                        sub: "routeros CCR2216-1G-12XS-2XQ",
                        subColor: "#49536a",
                        mono: "monospace",
                    },
                },
                {
                    x: 180,
                    y: 50,
                    width: 70,
                    height: 34,
                    label: "AS6939 <HE>",
                    fill: "#fff",
                    stroke: "#7b86a0",
                    strokeWidth: 2,
                    dash: [1, 1],
                    color: "#49536a",
                    fontSize: 12,
                    fontFamily: "monospace",
                    fontWeight: "400",
                    opacity: 1,
                },
            ],
            edges: [
                {
                    from: { x: 50, y: 50 },
                    to: { x: 145, y: 50 },
                    control: { x: 100, y: 30 },
                    middle: { x: 100, y: 40 },
                    label: "hurricane-electric",
                    color: "#7b86a0",
                    width: 2,
                    dash: [10, 5],
                    labelColor: "#49536a",
                    fontSize: 11,
                    opacity: 1,
                },
            ],
        });

        expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-24 -24 248 148"');
        expect(svg).toContain('<path d="M50 50 Q100 30 145 50"');
        expect(svg).toContain("AS6939 &lt;HE&gt;");
        expect(svg.indexOf("<path")).toBeLessThan(svg.indexOf("edge-01"));

        expect(svg).toContain('stroke="#7b86a0" stroke-width="2" stroke-dasharray="1 1"/>');
        expect(svg).toContain('stroke="#7b86a0" stroke-width="2" stroke-dasharray="10 5"/>');
        expect(svg).toContain('stroke="#11141b" stroke-width="2"/>');
        expect(svg).toContain('font-family="monospace" font-weight="400" text-anchor="middle" dominant-baseline="central">AS6939');

        const front = /<rect width="443" height="44" fill="none" stroke="#7b86a0" stroke-width="2"\/><path d="([^"]+)"/.exec(svg)?.[1];
        expect(front?.match(/M/g)).toHaveLength(15);
        expect(svg).toContain(">routeros CCR2216-1G-12XS-2XQ</text>");
    });

    test("a line without a bend is straight, and a line without a label has no text", () => {
        const svg = GraphSvg.of({
            box: { x: 0, y: 0, width: 200, height: 100 },
            background: "#eff2f9",
            font: "sans-serif",
            nodes: [],
            edges: [
                {
                    from: { x: 50, y: 50 },
                    to: { x: 145, y: 50.26 },
                    middle: { x: 100, y: 50 },
                    label: "",
                    color: "#7b86a0",
                    width: 2,
                    dash: [],
                    labelColor: "#49536a",
                    fontSize: 11,
                    opacity: 0.5,
                },
            ],
        });
        expect(svg).toContain('<g opacity="0.5"><path d="M50 50 L145 50.3" fill="none" stroke="#7b86a0" stroke-width="2"/></g>');
        expect(svg).not.toContain("<text");
    });
});
