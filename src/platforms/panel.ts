import { withNumber } from "../config/models";
import { Colors } from "./colors";
import type { Color } from "./colors";
import type { Logo } from "./logos";

type Rect = { x: number; y: number; w: number; h: number };

type Ports =
    | {
          speed: string;
          /** The text that the device shows at each socket, where `{n}` is the number in the name of the port. */
          label: string;
      }
    | { speed?: never; label?: never };

export type Sockets = Ports & {
    from: number;
    to: number;
    cage: "rj45" | "sfp" | "qsfp";
    x: number;
    w: number;
    h: number;
    step: number;
    /** The top edge of each row, in the sequence of the port numbers. */
    rows: number[];
};

export type Part = Rect & {
    kind: "console" | "usb" | "led" | "button" | "ground" | "power" | "fan" | "vent" | "plate";
    times?: number;
    step?: number;
};

export type Face = {
    width: number;
    height: number;
    color: Color;
    prints?: Shape[];
    logo?: { image: Logo; x: number; y: number; w: number; color: Color };
    sockets: Sockets[];
    parts: Part[];
};

export type PanelSpec = { sources: string[]; lid?: Color; front: Face; rear?: Face };

export type Shape = { path: string; color: Color; transform?: string };

export type Place = Rect & { cage: Sockets["cage"]; port?: string; position?: number; label?: string };

export class Panel {
    static readonly CAGE: Color = "#b4bac4";
    static readonly HOLE: Color = Colors.INK;
    static readonly LABELS: Partial<Record<Part["kind"], string>> = { console: "CON", usb: "USB", power: "PWR" };

    static sides(panel: PanelSpec): { name: "Front" | "Rear"; face: Face }[] {
        return [{ name: "Front", face: panel.front }, ...(panel.rear ? [{ name: "Rear" as const, face: panel.rear }] : [])];
    }

    static body({ width, height, color, prints = [], logo }: Face): Shape[] {
        const chassis = { path: `M0 0h${width}v${height}H0z`, color };
        const transform = logo && `translate(${logo.x} ${logo.y}) scale(${logo.w / logo.image.width})`;
        const marks = logo?.image.shapes.map((shape) => ({ color: logo.color, ...shape, transform: transform! })) ?? [];
        return [chassis, ...prints, ...marks];
    }

    static places(face: Face): Place[] {
        return face.sockets.flatMap(({ speed, label, from, to, cage, x, w, h, step, rows }) =>
            Array.from({ length: to - from + 1 }, (_, index) => ({
                x: x + Math.floor(index / rows.length) * step,
                y: rows[index % rows.length]!,
                w,
                h,
                cage,
                ...(speed ? { port: `${speed}-${from + index}`, position: from + index, label: withNumber(label, from + index) } : {}),
            }))
        );
    }

    static parts(face: Face): (Rect & { kind: Part["kind"] })[] {
        return face.parts.flatMap(({ kind, x, y, w, h, times = 1, step = 0 }) =>
            Array.from({ length: times }, (_, index) => ({ kind, x: x + index * step, y, w, h }))
        );
    }

    static spans(face: Face): { speed: string; first: string; last: string; x: number; w: number }[] {
        const speeds = new Map<string, Place[]>();
        for (const place of Panel.places(face)) {
            const speed = place.port?.split("-")[0];
            if (speed) speeds.set(speed, [...(speeds.get(speed) ?? []), place]);
        }

        return [...speeds].map(([speed, places]) => {
            const x = Math.min(...places.map((place) => place.x));
            const right = Math.max(...places.map((place) => place.x + place.w));
            const ports = places.toSorted((a, b) => a.position! - b.position!).map((place) => place.port!);
            return { speed, first: ports[0]!, last: ports.at(-1)!, x, w: right - x };
        });
    }

    static unplaced(panel: PanelSpec | undefined, ports: readonly string[]): string[] {
        const known = new Set(panel && Panel.sides(panel).flatMap(({ face }) => Panel.places(face).map((place) => place.port)));
        return ports.filter((port) => !known.has(port));
    }

    static holes(face: Face, inset: number): string {
        const n = (value: number) => Number(value.toFixed(1));
        return Panel.places(face)
            .map(({ x, y, w, h }) => `M${n(x + inset)} ${n(y + inset)}h${n(w - 2 * inset)}v${n(h - 2 * inset)}h${n(2 * inset - w)}z`)
            .join("");
    }
}
