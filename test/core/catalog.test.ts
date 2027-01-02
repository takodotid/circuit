import { expect, test } from "bun:test";
import { Catalog } from "../../src/core/catalog";

test("a virtual model accepts all adapters with a valid name, and a hardware model accepts only its ports", () => {
    const chr = ["virtual-1", "virtual-64", "virtual-0", "virtual-01", "mgmt-1", "virtual"];
    expect(chr.map((port) => Catalog.isPort("routeros", "CHR", port))).toEqual([true, true, false, false, false, false]);
    expect(Catalog.spell("routeros", "CHR", "virtual-4")).toBe("ether4");
    expect(Catalog.ports("routeros", "CHR")).toEqual([]);
    expect(["mgmt-1", "mgmt-2"].map((port) => Catalog.isPort("routeros", "CCR2216-1G-12XS-2XQ", port))).toEqual([true, false]);
});
