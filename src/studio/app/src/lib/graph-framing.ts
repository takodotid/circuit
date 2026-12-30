import type { View } from "./graph-glide";
import type { Point } from "./graph-layout";

type Size = { width: number; height: number };

export class GraphFraming {
    static readonly SMALLEST_READABLE_ZOOM = 0.6;
    static readonly LARGEST_ZOOM = 1.2;

    static of(
        tags: readonly (Point & Size)[],
        canvas: Size,
        { padding, smallestZoom, readableAt }: { padding: number; smallestZoom: number; readableAt?: Point }
    ): View | undefined {
        if (!tags.length) return undefined;

        const left = Math.min(...tags.map((tag) => tag.x - tag.width / 2));
        const right = Math.max(...tags.map((tag) => tag.x + tag.width / 2));
        const top = Math.min(...tags.map((tag) => tag.y - tag.height / 2));
        const bottom = Math.max(...tags.map((tag) => tag.y + tag.height / 2));

        const zoomToFit = Math.min((canvas.width - padding * 2) / (right - left), (canvas.height - padding * 2) / (bottom - top));
        const zoom = Math.max(Math.min(zoomToFit, GraphFraming.LARGEST_ZOOM), smallestZoom);
        if (readableAt && zoom < GraphFraming.SMALLEST_READABLE_ZOOM)
            return GraphFraming.around(readableAt, canvas, GraphFraming.SMALLEST_READABLE_ZOOM);

        return GraphFraming.around({ x: (left + right) / 2, y: (top + bottom) / 2 }, canvas, zoom);
    }

    static around(center: Point, canvas: Size, zoom: number): View {
        return { zoom, pan: { x: canvas.width / 2 - center.x * zoom, y: canvas.height / 2 - center.y * zoom } };
    }
}
