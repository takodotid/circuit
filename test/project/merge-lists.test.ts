// `merge` of single maps lands in a list field as a list of them, never as one map: the field's path tells `resolve`. Every list of maps in the language must be on its list, or `merge([rule_a, rule_b])` there turns into one rule.

import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import { made, resolve } from "../../src/config/merge";

type ShapeMap = Readonly<Record<string, Shape>>;

const isMapShape = (shape: Shape): shape is ShapeMap => typeof shape === "object" && !Array.isArray(shape);

/** The path of each list of maps under `shape`, with a name for each `*`, as a device's value has it. */
function mapLists(shape: Shape, path = ""): string[] {
    if (Array.isArray(shape)) {
        const item = (shape as readonly [Shape])[0];
        return isMapShape(item) ? [path, ...mapLists(item, `${path}[]`)] : [];
    }
    if (!isMapShape(shape)) return [];
    return Object.entries(shape).flatMap(([key, inner]) => mapLists(inner, `${path ? `${path}.` : ""}${key === "*" ? "x" : key}`));
}

test("a merge of single maps lands as a list of them in every list of maps", () => {
    const lists = mapLists(DEVICE);
    expect(lists).toContain("firewall.flood_limits");

    const merged = lists.filter((path) => {
        const landed = resolve(made([{ first: 1 }, { second: 2 }], "device.ts"), path);
        return !Array.isArray(landed) || landed.length !== 2;
    });
    expect(merged).toEqual([]);
});

test("two rule lists in a merge below the top level are an error, not one list", () => {
    const accept = { then: "accept" };
    const drop = { then: "drop" };
    const filter = made([{ input: { rules: [accept] } }, { input: { rules: [drop] } }], "device.ts:5");
    const policies = made([{ export: [accept] }, { export: [drop] }], "device.ts:9");

    expect(() => resolve({ firewall: { filter } }, "")).toThrow("firewall.filter.input.rules is an ordered list");
    expect(() => resolve({ routing: { policies } }, "")).toThrow("routing.policies.export is an ordered list");
});
