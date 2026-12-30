import { describe, expect, test } from "bun:test";
import { Colors } from "../../src/platforms/colors";

describe("the colors of the panels", () => {
    test("two colors have the value that WCAG gives them", () => {
        expect(Colors.contrast("#000000", "#ffffff")).toBeCloseTo(21);
        expect(Colors.contrast("#ffffff", "#767676")).toBeCloseTo(4.54, 2);
        expect(Colors.contrast("#0a47b8", "#0a47b8")).toBe(1);
    });

    test("the text is dark on a light color, and white on a dark color", () => {
        expect(Colors.textOn("#f8f5ee")).toBe(Colors.INK);
        expect(Colors.textOn("#2a2927")).toBe(Colors.WHITE);
    });

    test("a mix is between its two colors", () => {
        expect(Colors.mix("#000000", "#ffffff", 0)).toBe("#000000");
        expect(Colors.mix("#000000", "#ff8000", 0.5)).toBe("#804000");
        expect(Colors.mix("#0a0a0a", "#ffffff", 1)).toBe("#ffffff");
    });
});
