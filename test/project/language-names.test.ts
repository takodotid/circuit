import { expect, test } from "bun:test";
import { DEVICE, NETWORK } from "../../src/config/keys";
import { MODELS } from "../../src/config/models";
import { presets } from "../../src/config/presets";

const SNAKE_CASE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const EACH_NAME = "*";
const NUMBER = /^\d+$/;
const PLATFORMS = Object.keys(MODELS);

const keysOf = (value: unknown): string[] => {
    if (!value || typeof value !== "object") return [];
    const inside = Object.values(value).flatMap(keysOf);
    return Array.isArray(value) ? inside : [...Object.keys(value), ...inside];
};

test.each([
    ["a device", DEVICE],
    ["a network", NETWORK],
    ["the presets", presets],
])("the names of all fields of %s have only lowercase letters, numbers, and `_`", (_, value) => {
    expect(
        keysOf(value).filter((key) => key !== EACH_NAME && !PLATFORMS.includes(key) && !NUMBER.test(key) && !SNAKE_CASE.test(key))
    ).toEqual([]);
});

test("the presets contain only data and no functions", () => {
    expect(JSON.parse(JSON.stringify(presets))).toEqual(presets);
});
