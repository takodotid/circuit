import type { Core, EdgeSingular } from "cytoscape";
import { GraphLayout } from "./graph-layout";
import type { Point } from "./graph-layout";

export type SignalColors = { dot: string; lit: string; ring: string; added: string };

type Dot = { at: Point; color: string; lit: boolean; opacity: number };

export class GraphSignals {
    private static readonly PIXELS_PER_SECOND = 45;
    private static readonly PRESENTING_PIXELS_PER_SECOND = 110;
    private static readonly SHORTEST_TRIP = 1.6;
    private static readonly LONGEST_TRIP = 12;
    private static readonly SMALLEST_OPACITY = 0.05;
    private static readonly FADE_IN = 300;
    private static readonly DOT_RADIUS = 3.5;
    private static readonly LIT_DOT_RADIUS = 4.5;
    private static readonly RING_WIDTH = 1.5;
    private static readonly MILLISECONDS_PER_SECOND = 1000;

    presenting = false;
    showFrom = 0;
    private frame: number | undefined;

    constructor(
        private readonly cy: Core,
        private readonly canvas: HTMLCanvasElement,
        private colors: SignalColors
    ) {}

    start(): void {
        if (this.frame === undefined) this.frame = requestAnimationFrame(this.draw);
    }

    stop(): void {
        if (this.frame !== undefined) cancelAnimationFrame(this.frame);
        this.frame = undefined;

        const context = this.canvas.getContext("2d");
        context?.setTransform(1, 0, 0, 1, 0, 0);
        context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    recolor(colors: SignalColors): void {
        this.colors = colors;
    }

    private static pointOnCurve(points: readonly Point[], t: number): Point {
        let level = [...points];
        while (level.length > 1) {
            level = level.slice(1).map((point, index) => ({
                x: level[index]!.x + (point.x - level[index]!.x) * t,
                y: level[index]!.y + (point.y - level[index]!.y) * t,
            }));
        }
        return level[0]!;
    }

    private dotsOf(edge: EdgeSingular, now: number, appear: number, zoom: number): Dot[] {
        if (edge.data("oneSided") || edge.data("gone") || !edge.visible()) return [];

        const opacity = edge.effectiveOpacity() * appear;
        if (opacity < GraphSignals.SMALLEST_OPACITY) return [];

        const from = edge.sourceEndpoint();
        const to = edge.targetEndpoint();
        const points = [from, ...(edge.controlPoints() ?? []), to];

        const length = Math.hypot(to.x - from.x, to.y - from.y);
        const speed = this.presenting ? GraphSignals.PRESENTING_PIXELS_PER_SECOND : GraphSignals.PIXELS_PER_SECOND;
        const seconds = Math.min(Math.max(length / speed, GraphSignals.SHORTEST_TRIP), GraphSignals.LONGEST_TRIP);
        const phase = GraphLayout.hash(edge.id());
        const backwards = this.presenting ? [false, true] : [GraphLayout.hash(String(edge.data("label"))) < 0.5];
        const lit = edge.hasClass("lit") || edge.hasClass("picked");
        const color = edge.data("added") ? this.colors.added : lit ? this.colors.lit : this.colors.dot;

        return backwards.map((back, index) => {
            const travelled = (now / GraphSignals.MILLISECONDS_PER_SECOND / seconds + phase + index / 2) % 1;
            const at = GraphSignals.pointOnCurve(points, back ? 1 - travelled : travelled);
            return { at: { x: at.x * zoom, y: at.y * zoom }, color, lit, opacity };
        });
    }

    private readonly draw = (now: number): void => {
        this.frame = requestAnimationFrame(this.draw);

        const canvas = this.canvas;
        const scale = devicePixelRatio || 1;
        const width = Math.round(canvas.clientWidth * scale);
        const height = Math.round(canvas.clientHeight * scale);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }

        const context = canvas.getContext("2d");
        if (!context) return;
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, width, height);

        const appear = Math.min(Math.max((now - this.showFrom) / GraphSignals.FADE_IN, 0), 1);
        if (appear === 0) return;

        const zoom = this.cy.zoom();
        const pan = this.cy.pan();
        context.setTransform(scale, 0, 0, scale, pan.x * scale, pan.y * scale);

        const tags = this.cy.nodes().map((node) => {
            const at = node.position();
            const width = node.width() / 2;
            const height = node.height() / 2;
            return {
                left: (at.x - width) * zoom,
                right: (at.x + width) * zoom,
                top: (at.y - height) * zoom,
                bottom: (at.y + height) * zoom,
            };
        });
        const underTag = (point: Point) =>
            tags.some((tag) => point.x > tag.left && point.x < tag.right && point.y > tag.top && point.y < tag.bottom);

        this.cy.edges().forEach((edge) => {
            for (const dot of this.dotsOf(edge, now, appear, zoom)) {
                if (underTag(dot.at)) continue;
                context.globalAlpha = dot.opacity;
                context.beginPath();
                context.arc(dot.at.x, dot.at.y, (dot.lit ? GraphSignals.LIT_DOT_RADIUS : GraphSignals.DOT_RADIUS) * zoom, 0, Math.PI * 2);
                context.fillStyle = dot.color;
                context.fill();

                if (dot.lit) {
                    context.lineWidth = GraphSignals.RING_WIDTH * zoom;
                    context.strokeStyle = this.colors.ring;
                    context.stroke();
                }
            }
        });

        context.globalAlpha = 1;
    };
}
