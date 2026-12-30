import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import { made, resolve } from "../../src/config/merge";

type ShapeMap = Readonly<Record<string, Shape>>;

const isMapShape = (shape: Shape): shape is ShapeMap => typeof shape === "object" && !Array.isArray(shape);

function mapLists(shape: Shape, path = ""): string[] {
    if (Array.isArray(shape)) {
        const item = (shape as readonly [Shape])[0];
        return isMapShape(item) ? [path, ...mapLists(item, `${path}[]`)] : [];
    }
    if (!isMapShape(shape)) return [];
    return Object.entries(shape).flatMap(([key, inner]) => mapLists(inner, `${path ? `${path}.` : ""}${key === "*" ? "x" : key}`));
}

test("in each list of maps, merge keeps two maps as two items, and does not make one map from them", () => {
    const lists = mapLists(DEVICE);
    expect(lists).toContain("firewall.flood_limits");

    const merged = lists.filter((path) => {
        const landed = resolve(made([{ first: 1 }, { second: 2 }], "device.ts"), path);
        return !Array.isArray(landed) || landed.length !== 2;
    });
    expect(merged).toEqual([]);
});
