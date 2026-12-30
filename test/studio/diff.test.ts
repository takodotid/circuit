import { expect, test } from "bun:test";
import { Diff } from "../../src/studio/app/src/lib/diff";

const numbers = (count: number) => Array.from({ length: count }, (_, index) => `line ${index}`);

test("a diff has the smallest number of changed lines", () => {
    expect(Diff.lines(["a", "b", "c"], ["a", "x", "c", "d"])).toEqual([
        { kind: "same", text: "a" },
        { kind: "removed", text: "b" },
        { kind: "added", text: "x" },
        { kind: "same", text: "c" },
        { kind: "added", text: "d" },
    ]);
    expect(Diff.lines([], [])).toEqual([]);
    expect(Diff.lines([], ["a"])).toEqual([{ kind: "added", text: "a" }]);
    expect(Diff.lines(["a"], [])).toEqual([{ kind: "removed", text: "a" }]);
});

test("a diff with more than 4000 changed lines has no result", () => {
    expect(Diff.lines(numbers(4000), [])).toHaveLength(4000);
    expect(Diff.lines(numbers(4001), [])).toBeUndefined();
});

test("a diff shows 3 lines before and after each change, and the number of the other lines", () => {
    const before = numbers(20);
    const lines = Diff.lines(before, before.with(10, "changed"))!;
    expect(Diff.shown(lines).map((line) => (line.kind === "fold" ? line.count : line.text))).toEqual([
        7,
        "line 7",
        "line 8",
        "line 9",
        "line 10",
        "changed",
        "line 11",
        "line 12",
        "line 13",
        6,
    ]);
});
