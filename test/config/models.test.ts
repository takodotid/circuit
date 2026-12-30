import { expect, test } from "bun:test";
import { isPort, portsOf, spell } from "../../src/config/models";

test("the ports of a model are in the sequence of its classes, and each class starts at 1", () => {
    const ports = portsOf("fortios", "FG-3700D");

    expect(ports).toHaveLength(34);
    expect(ports.slice(0, 5)).toEqual(["40g-1", "40g-2", "40g-3", "40g-4", "10g-1"]);
    expect(ports.slice(-3)).toEqual(["10g-28", "1g-1", "1g-2"]);
});

test("the port name of the platform includes the offset of the class", () => {
    expect(spell("fortios", "FG-3700D", "40g-2")).toBe("port2");
    expect(spell("fortios", "FG-3700D", "10g-2")).toBe("port6");
    expect(spell("fortios", "FG-3700D", "1g-2")).toBe("mgmt2");
});

test("a name that is not a port of the model stays the same", () => {
    expect(spell("fortios", "FG-3700D", "uplink")).toBe("uplink");
    expect(spell("fortios", "FG-9999", "10g-2")).toBe("10g-2");
});

test("an unknown model has no ports", () => {
    expect(portsOf("fortios", "FG-9999")).toEqual([]);
    expect(isPort("unknown", "FG-3700D", "10g-1")).toBe(false);
});
