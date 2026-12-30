import type { Layer } from "../../../../core/graph";
import { GraphLayer } from "./graph-layer";

export class GraphTour {
    static readonly DEVICES_PER_LAYER = 4;

    static nextLayer(layer: Layer, lineCounts: Readonly<Record<string, number>>): Layer {
        const at = GraphLayer.LAYERS.indexOf(layer);
        const after = [...GraphLayer.LAYERS.slice(at + 1), ...GraphLayer.LAYERS.slice(0, at + 1)];
        return after.find((name) => lineCounts[name]) ?? layer;
    }

    static busiest<Device>(devices: readonly Device[], linesOf: (device: Device) => number, nameOf: (device: Device) => string): Device[] {
        return devices
            .filter((device) => linesOf(device) > 0)
            .sort((a, b) => linesOf(b) - linesOf(a) || nameOf(a).localeCompare(nameOf(b)))
            .slice(0, GraphTour.DEVICES_PER_LAYER);
    }
}
