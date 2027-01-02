import type { NodeSingular, StylesheetJson } from "cytoscape";
import { FrontMark } from "./front-mark";

export type Colors = {
    dark: boolean;
    bg: string;
    surface: string;
    text: string;
    muted: string;
    edge: string;
    link: string;
    cobalt: string;
    navy: string;
    yellow: string;
    yellowDeep: string;
    selected: string;
    warning: string;
    error: string;
    ok: string;
    font: string;
    mono: string;
};

export type Tag = { width: number; height: number; shift: number; lift: number; image?: string; picked?: string; touring?: string };

export class GraphLook {
    static readonly HEIGHT = 34;
    private static readonly PLAIN_HEIGHT = 62;
    static readonly FADE = 250;

    private static context: CanvasRenderingContext2D | null | undefined;

    private static measure(text: string, font: string): number {
        GraphLook.context ??= document.createElement("canvas").getContext("2d");
        if (!GraphLook.context) return text.length * 9;
        GraphLook.context.font = font;
        return GraphLook.context.measureText(text).width;
    }

    private static escape(text: string): string {
        return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    }

    private static panel(
        size: { width: number; height: number },
        sub: string,
        front: FrontMark | undefined,
        colors: { frame: string; lit?: string; text: string; mono: string }
    ): string {
        const { width, height } = size;
        const svg = [
            `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
            `<text x="${FrontMark.PADDING}" y="${FrontMark.SUB_Y}" font-family="${GraphLook.escape(colors.mono)}" font-size="12" fill="${colors.text}" dominant-baseline="central">${GraphLook.escape(sub)}</text>`,
            front?.svg(FrontMark.PADDING, FrontMark.FRONT_Y, colors.frame, colors.lit),
            "</svg>",
        ].join("");
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
    }

    static tag(node: { kind: string; label: string; detail: string[] }, colors: Colors): Tag {
        if (node.kind !== "device") {
            const width = GraphLook.measure(node.label, `400 12px ${colors.mono}`) + 28;
            return { width, height: GraphLook.HEIGHT, shift: 0, lift: 0 };
        }

        const sub = node.detail[0] ?? "";
        const front = FrontMark.of(sub);
        const name = GraphLook.measure(node.label, `700 18px ${colors.font}`);
        const inside = Math.max(name, GraphLook.measure(sub, `400 12px ${colors.mono}`), front?.width ?? 0);
        const width = Math.ceil(inside + FrontMark.PADDING * 2);
        const height = front ? Math.ceil(FrontMark.FRONT_Y + front.height + FrontMark.PADDING) : GraphLook.PLAIN_HEIGHT;
        const draw = (look: { frame: string; lit?: string; text: string }) =>
            GraphLook.panel({ width, height }, sub, front, { ...look, mono: colors.mono });

        return {
            width,
            height,
            shift: FrontMark.PADDING + name / 2 - width / 2,
            lift: FrontMark.NAME_Y - height / 2,
            image: draw({ frame: colors.edge, text: colors.muted }),
            picked: draw({ frame: colors.edge, lit: colors.yellow, text: colors.muted }),
            touring: draw({ frame: colors.navy, text: "#2a3550" }),
        };
    }

    static colors(): Colors {
        const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return {
            dark: matchMedia("(prefers-color-scheme: dark)").matches,
            bg: css("--bg"),
            surface: css("--surface"),
            text: css("--text"),
            muted: css("--muted"),
            edge: css("--edge"),
            link: css("--accent"),
            cobalt: css("--cobalt"),
            navy: css("--navy"),
            yellow: css("--yellow"),
            yellowDeep: css("--yellow-deep"),
            selected: css("--selected"),
            warning: css("--warning"),
            error: css("--error"),
            ok: css("--ok"),
            font: css("--font"),
            mono: css("--mono"),
        };
    }

    static style(colors: Colors, still: boolean): StylesheetJson {
        const gently = { "transition-duration": still ? 0 : GraphLook.FADE, "transition-timing-function": "ease-out" as const };

        return [
            {
                selector: "node",
                style: {
                    shape: "round-rectangle",
                    width: "data(width)",
                    height: "data(height)",
                    "background-color": colors.surface,
                    "border-width": 2,
                    "border-color": colors.text,
                    label: "data(label)",
                    color: colors.text,
                    "font-family": colors.font,
                    "font-size": 13,
                    "font-weight": 700,
                    "text-valign": "center",
                    "text-halign": "center",
                    "transition-property": "opacity, background-color, border-color, border-width",
                    ...gently,
                },
            },
            {
                selector: 'node[kind = "device"]',
                style: {
                    "background-image": "data(image)",
                    "background-width": "100%",
                    "background-height": "100%",
                    "background-fit": "none",
                    "font-size": 18,
                    "text-margin-x": (node: NodeSingular) => Number(node.data("shift")),
                    "text-margin-y": (node: NodeSingular) => Number(node.data("lift")),
                },
            },
            { selector: 'node.picked[kind = "device"]', style: { "background-image": "data(picked)" } },
            { selector: 'node.touring[kind = "device"]', style: { "background-image": "data(touring)" } },
            {
                selector: 'node[kind = "segment"]',
                style: {
                    "background-color": colors.yellow,
                    "background-opacity": colors.dark ? 0.16 : 0.32,
                    "border-color": colors.yellowDeep,
                    "font-family": colors.mono,
                    "font-weight": 400,
                    "font-size": 12,
                },
            },
            {
                selector: 'node[kind = "outside"]',
                style: {
                    "background-color": colors.bg,
                    "border-style": "dotted",
                    "border-color": colors.edge,
                    color: colors.muted,
                    "font-family": colors.mono,
                    "font-weight": 400,
                    "font-size": 12,
                },
            },
            {
                selector: 'node[kind = "group"]',
                style: {
                    "background-opacity": 0,
                    "border-width": 1,
                    "border-style": "dashed",
                    "border-color": colors.muted,
                    color: colors.muted,
                    padding: "18px",
                    "min-width": "data(width)",
                    "text-valign": "top",
                    "text-margin-y": -6,
                    events: "no",
                },
            },
            { selector: 'node[level = "warning"]', style: { "border-color": colors.warning, "border-width": 4, "border-style": "dashed" } },
            { selector: 'node[level = "error"]', style: { "border-color": colors.error, "border-width": 4 } },
            {
                selector: "node[?gone]",
                style: {
                    "background-color": colors.bg,
                    "background-image-opacity": 0.35,
                    "border-style": "dashed",
                    "border-color": colors.muted,
                    color: colors.muted,
                },
            },
            {
                selector: "edge",
                style: {
                    width: 2,
                    "line-color": colors.edge,
                    "curve-style": "bezier",
                    label: "data(label)",
                    "font-family": colors.font,
                    "font-size": 11,
                    color: colors.muted,
                    "text-background-color": colors.bg,
                    "text-background-opacity": 1,
                    "text-background-padding": "2px",
                    "min-zoomed-font-size": 6,
                    "transition-property": "opacity, line-color, width",
                    ...gently,
                },
            },
            {
                selector: "edge[?oneSided]",
                style: { "line-style": "dashed", "line-dash-pattern": [4, 4], "line-color": colors.warning, width: 3 },
            },
            { selector: "edge.heavy", style: { width: 3 } },
            { selector: "edge.lit, edge.picked", style: { width: 4, "line-color": colors.link, color: colors.text } },
            { selector: "edge[?added]", style: { width: 4, "line-color": colors.ok } },
            {
                selector: "edge[?gone]",
                style: { width: 4, "line-color": colors.error, "line-style": "dashed", "line-dash-pattern": [10, 5] },
            },
            { selector: "node.picked", style: { "background-color": colors.selected, "border-color": colors.cobalt, "border-width": 4 } },
            { selector: "node.touring", style: { "background-color": colors.yellow, color: "#11141b" } },
            { selector: 'node.touring[level = ""]', style: { "border-color": colors.navy, "border-width": 4 } },
            {
                selector: "node.touring",
                style: { "outline-width": 3, "outline-color": colors.yellowDeep, "outline-offset": 4, "outline-opacity": 1 },
            },
            { selector: ".dim", style: { opacity: 0.18 } },
            { selector: ".unseen", style: { opacity: 0, "text-opacity": 0, "transition-property": "none" } },
        ];
    }
}
