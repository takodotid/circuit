import { FrontMark } from "./front-mark";

type Point = { x: number; y: number };

export type Drawing = {
    box: { x: number; y: number; width: number; height: number };
    background: string;
    font: string;
    nodes: {
        x: number;
        y: number;
        width: number;
        height: number;
        label: string;
        titleAbove?: true;
        fill: string;
        stroke: string;
        strokeWidth: number;
        dash: number[];
        color: string;
        fontSize: number;
        fontFamily: string;
        fontWeight: string;
        opacity: number;
        device?: { frame: string; lit?: string | undefined; sub: string; subColor: string; mono: string };
    }[];
    edges: {
        from: Point;
        to: Point;
        control?: Point;
        middle: Point;
        label: string;
        color: string;
        width: number;
        dash: number[];
        labelColor: string;
        fontSize: number;
        opacity: number;
    }[];
};

export class GraphSvg {
    private static escape(text: string): string {
        return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    }

    private static dashOf(dash: readonly number[]): string {
        return dash.length ? ` stroke-dasharray="${dash.join(" ")}"` : "";
    }

    static of(drawing: Drawing): string {
        const margin = 24;
        const x = drawing.box.x - margin;
        const y = drawing.box.y - margin;
        const width = Math.ceil(drawing.box.width + margin * 2);
        const height = Math.ceil(drawing.box.height + margin * 2);
        const n = (value: number) => Number(value.toFixed(1));

        const edges = drawing.edges.map((edge) => {
            const path = edge.control
                ? `M${n(edge.from.x)} ${n(edge.from.y)} Q${n(edge.control.x)} ${n(edge.control.y)} ${n(edge.to.x)} ${n(edge.to.y)}`
                : `M${n(edge.from.x)} ${n(edge.from.y)} L${n(edge.to.x)} ${n(edge.to.y)}`;
            const line = `<path d="${path}" fill="none" stroke="${edge.color}" stroke-width="${edge.width}"${GraphSvg.dashOf(edge.dash)}/>`;
            if (!edge.label) return `<g opacity="${edge.opacity}">${line}</g>`;

            const labelWidth = edge.label.length * edge.fontSize * 0.58 + 6;
            const band = `<rect x="${n(edge.middle.x - labelWidth / 2)}" y="${n(edge.middle.y - edge.fontSize * 0.75)}" width="${n(labelWidth)}" height="${n(edge.fontSize * 1.5)}" fill="${drawing.background}"/>`;
            const text = `<text x="${n(edge.middle.x)}" y="${n(edge.middle.y)}" fill="${edge.labelColor}" font-size="${edge.fontSize}" text-anchor="middle" dominant-baseline="central">${GraphSvg.escape(edge.label)}</text>`;
            return `<g opacity="${edge.opacity}">${line}${band}${text}</g>`;
        });

        const nodes = drawing.nodes.map((node) => {
            const box = `<rect x="${n(node.x - node.width / 2)}" y="${n(node.y - node.height / 2)}" width="${n(node.width)}" height="${n(node.height)}" rx="8" fill="${node.titleAbove ? "none" : node.fill}" stroke="${node.stroke}" stroke-width="${node.strokeWidth}"${GraphSvg.dashOf(node.dash)}/>`;

            if (!node.device) {
                const y = node.titleAbove ? node.y - node.height / 2 - node.fontSize : node.y;
                const text = `<text x="${n(node.x)}" y="${n(y)}" fill="${node.color}" font-size="${node.fontSize}" font-family="${GraphSvg.escape(node.fontFamily)}" font-weight="${node.fontWeight}" text-anchor="middle" dominant-baseline="central">${GraphSvg.escape(node.label)}</text>`;
                return `<g opacity="${node.opacity}">${box}${text}</g>`;
            }

            const x = n(node.x - node.width / 2 + FrontMark.PADDING);
            const top = node.y - node.height / 2;
            const { frame, lit, sub, subColor, mono } = node.device;
            const front = FrontMark.of(sub)?.svg(x, n(top + FrontMark.FRONT_Y), frame, lit) ?? "";
            const name = `<text x="${x}" y="${n(top + FrontMark.NAME_Y)}" fill="${node.color}" font-size="${node.fontSize}" font-weight="700" dominant-baseline="central">${GraphSvg.escape(node.label)}</text>`;
            const model = `<text x="${x}" y="${n(top + FrontMark.SUB_Y)}" fill="${subColor}" font-size="12" font-family="${GraphSvg.escape(mono)}" dominant-baseline="central">${GraphSvg.escape(sub)}</text>`;
            return `<g opacity="${node.opacity}">${box}${name}${model}${front}</g>`;
        });

        return [
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(x)} ${n(y)} ${width} ${height}" width="${width}" height="${height}" font-family="${GraphSvg.escape(drawing.font)}">`,
            `<rect x="${n(x)}" y="${n(y)}" width="${width}" height="${height}" fill="${drawing.background}"/>`,
            ...edges,
            ...nodes,
            "</svg>",
            "",
        ].join("\n");
    }
}
