import { Panel } from "../../../../platforms/panel";
import type { Face } from "../../../../platforms/panel";
import { PANELS } from "../../../../platforms/panels";

export class FrontMark {
    static readonly NAME_Y = 22;
    static readonly SUB_Y = 44;
    static readonly FRONT_Y = 58;
    static readonly PADDING = 16;
    private static readonly PIXELS_PER_MM = 0.36;
    private static readonly INSET_MM = 1.2;

    private constructor(private readonly face: Face) {}
    static of(sub: string): FrontMark | undefined {
        const [platform = "", model = ""] = sub.split(" ");
        const panel = PANELS[platform]?.[model];
        return panel && new FrontMark(panel.front);
    }

    get width(): number {
        return this.face.width * FrontMark.PIXELS_PER_MM;
    }

    get height(): number {
        return this.face.height * FrontMark.PIXELS_PER_MM;
    }
    svg(x: number, y: number, frame: string, lit?: string): string {
        const { width, height } = this.face;
        const body = Panel.body(this.face).map(
            ({ path, color, transform }) => `<path d="${path}" fill="${color}"${transform ? ` transform="${transform}"` : ""}/>`
        );
        return [
            `<g transform="translate(${x} ${y}) scale(${FrontMark.PIXELS_PER_MM})">`,
            ...body,
            `<rect width="${width}" height="${height}" fill="none" stroke="${frame}" stroke-width="2"/>`,
            `<path d="${Panel.holes(this.face, 0)}" fill="${lit ? Panel.HOLE : Panel.CAGE}"/>`,
            `<path d="${Panel.holes(this.face, FrontMark.INSET_MM)}" fill="${lit ?? Panel.HOLE}"/>`,
            "</g>",
        ].join("");
    }
}
