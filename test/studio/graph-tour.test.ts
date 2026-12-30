import { describe, expect, test } from "bun:test";
import { GraphTour } from "../../src/studio/app/src/lib/graph-tour";

const busiest = (devices: Record<string, number>) =>
    GraphTour.busiest(
        Object.keys(devices),
        (name) => devices[name]!,
        (name) => name
    );

describe("the views on a large screen", () => {
    test("the view goes to the next layer that has lines", () => {
        expect(GraphTour.nextLayer("l1", { l1: 2, l2: 0, l3: 0, bgp: 4 })).toBe("bgp");
        expect(GraphTour.nextLayer("tunnels", { l2: 1, tunnels: 1 })).toBe("l2");
    });

    test("the layer does not change if no other layer has lines", () => {
        expect(GraphTour.nextLayer("ospf", { ospf: 3 })).toBe("ospf");
        expect(GraphTour.nextLayer("ospf", {})).toBe("ospf");
    });

    test("the devices with the most lines come first, and their names give the sequence for the same number of lines", () => {
        expect(busiest({ "tor-02": 3, "edge-01": 7, "tor-01": 3, "tor-03": 1, "tor-04": 1 })).toEqual([
            "edge-01",
            "tor-01",
            "tor-02",
            "tor-03",
        ]);
    });

    test("a device without a line does not get a view", () => {
        expect(busiest({ "edge-01": 1, "tor-01": 0 })).toEqual(["edge-01"]);
    });
});
