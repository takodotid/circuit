import type { Point } from "./graph-layout";

export type View = { zoom: number; pan: Point };

/** The value `z` is the logarithm of the zoom, thus the zoom changes smoothly. */
type Place = { x: number; y: number; z: number };

export type Motion = { from: Place; to: Place; speed: Place };

export type GlideOptions = {
    time?: number;
    since?: number;
    done?: () => void;
};

export class GraphGlide {
    static readonly TIME = 700;
    static readonly LONGEST_FRAME = 1000 / 30;
    static readonly AT_REST: Place = { x: 0, y: 0, z: 0 };

    static at(motion: Motion, s: number, time: number): Place {
        const eased = s < 0.5 ? 4 * s ** 3 : 1 - (-2 * s + 2) ** 3 / 2;
        const carried = s * (1 - s) ** 2 * time;
        return GraphGlide.each(motion, (from, to, speed) => from + (to - from) * eased + speed * carried);
    }

    static speedAt(motion: Motion, s: number, time: number): Place {
        const eased = s < 0.5 ? 12 * s ** 2 : 3 * (-2 * s + 2) ** 2;
        const carried = (1 - s) * (1 - 3 * s);
        return GraphGlide.each(motion, (from, to, speed) => ((to - from) * eased) / time + speed * carried);
    }

    private static each(motion: Motion, one: (from: number, to: number, speed: number) => number): Place {
        const { from, to, speed } = motion;
        return { x: one(from.x, to.x, speed.x), y: one(from.y, to.y, speed.y), z: one(from.z, to.z, speed.z) };
    }

    static placeOf(view: View, size: { width: number; height: number }): Place {
        return { x: (size.width / 2 - view.pan.x) / view.zoom, y: (size.height / 2 - view.pan.y) / view.zoom, z: Math.log(view.zoom) };
    }

    static viewAt(place: Place, size: { width: number; height: number }): View {
        const zoom = Math.exp(place.z);
        return { zoom, pan: { x: size.width / 2 - place.x * zoom, y: size.height / 2 - place.y * zoom } };
    }

    readonly time: number;
    private elapsed = 0;
    private last: number | undefined;
    private stopped = false;
    private gone = 0;

    constructor(
        private readonly step: (s: number) => void,
        private readonly frame: (next: (now: number) => void) => void,
        private readonly options: GlideOptions = {}
    ) {
        this.time = options.time ?? GraphGlide.TIME;
        frame(this.tick);
    }

    get share(): number {
        return this.gone;
    }

    get lastFrame(): number | undefined {
        return this.last;
    }

    stop(): void {
        this.stopped = true;
    }

    private readonly tick = (now: number): void => {
        if (this.stopped) return;

        const since = this.last ?? this.options.since;
        this.elapsed += since === undefined ? 0 : Math.min(now - since, GraphGlide.LONGEST_FRAME);
        this.last = now;
        this.gone = Math.min(this.elapsed / this.time, 1);
        this.step(this.gone);

        if (this.gone < 1) this.frame(this.tick);
        else this.options.done?.();
    };
}
