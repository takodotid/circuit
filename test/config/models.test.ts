import { afterEach, expect, test } from "bun:test";
import { isPort, modelsOf, portsOf, spell } from "../../src/config/models";
import type { ProjectModel } from "../../src/config/models";
import { Catalog } from "../../src/core/catalog";
import { ProjectModelList } from "../../src/core/project-model-list";

const CCR2116: ProjectModel = {
    ports: { "10g": 4, "1g": 13 },
    spelling: { "10g": "sfp-sfpplus{n}", "1g": "ether{n}" },
    switch_chip: "98DX3255",
};
const add = (spec: ProjectModel, model = "CCR2116-12G-4S+") => ProjectModelList.add({ routeros: { [model]: spec } });

afterEach(() => ProjectModelList.clear());

test("the ports of a model are in the sequence of its classes, with the numbers of the device", () => {
    const ports = portsOf("fortios", "FG-3700D");

    expect(ports).toHaveLength(34);
    expect(ports.slice(0, 5)).toEqual(["40g-1", "40g-2", "40g-3", "40g-4", "10g-5"]);
    expect(ports.slice(-3)).toEqual(["10g-32", "1g-1", "1g-2"]);
});

test("the port name of the platform has the number of the port", () => {
    expect(spell("fortios", "FG-3700D", "40g-2")).toBe("port2");
    expect(spell("fortios", "FG-3700D", "10g-6")).toBe("port6");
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

test("a model of the project has its ports, their names on the device, and its switch chip", () => {
    expect(add(CCR2116)).toEqual([]);

    expect(portsOf("routeros", "CCR2116-12G-4S+")).toHaveLength(17);
    expect(isPort("routeros", "CCR2116-12G-4S+", "10g-4")).toBe(true);
    expect(isPort("routeros", "CCR2116-12G-4S+", "10g-5")).toBe(false);
    expect(spell("routeros", "CCR2116-12G-4S+", "10g-1")).toBe("sfp-sfpplus1");
    expect(Catalog.switchChip("routeros", "CCR2116-12G-4S+")).toBe("98DX3255");
    expect(modelsOf("routeros")).toContain("CCR2116-12G-4S+");
    expect(modelsOf("eos")).not.toContain("CCR2116-12G-4S+");
});

test("a model of the project can start at a different number", () => {
    expect(add({ ports: { "10g": { from: 0, to: 47 } }, spelling: { "10g": "sfp{n}" } }, "LAB-48")).toEqual([]);

    expect(portsOf("routeros", "LAB-48")).toHaveLength(48);
    expect(isPort("routeros", "LAB-48", "10g-48")).toBe(false);
    expect(spell("routeros", "LAB-48", "10g-0")).toBe("sfp0");
});

test("two networks of a project can have the same model only with the same data", () => {
    expect(add(CCR2116)).toEqual([]);
    expect(add({ ...CCR2116 })).toEqual([]);
    expect(add({ ...CCR2116, switch_chip: "98DX8525" })).toEqual([
        "models.routeros.CCR2116-12G-4S+: A different network of this project has other data for this model. Write the same data.",
    ]);
});

test("a model that Circuit has cannot be in the project", () => {
    expect(add(CCR2116, "RB5009UG+S+")).toEqual(["models.routeros.RB5009UG+S+: Circuit has this model. Remove it from models."]);
});

test("each problem in a model gives its correction", () => {
    const problems = (spec: object) => add(spec as ProjectModel, "RB760iGS").map((line) => line.replace("models.routeros.RB760iGS", ""));

    expect(problems({ ports: { "1g": 5 } })).toEqual([
        ": Write ports, with the number of ports in each class, and spelling, with their names on the device.",
    ]);
    expect(problems({ ports: { "1g": 0 }, spelling: { "1g": "ether{n}" } })).toEqual([
        ".ports.1g 0: Write the number of ports, 1 or more, or the first and the last number, such as { from: 0, to: 47 }.",
    ]);
    for (const range of [{ from: 5, to: 4 }, { from: -1, to: 4 }, { from: 0.5, to: 4 }, { from: 0 }])
        expect(problems({ ports: { "1g": range }, spelling: { "1g": "ether{n}" } })).toEqual([
            `.ports.1g ${JSON.stringify(range)}: Write the number of ports, 1 or more, or the first and the last number, such as { from: 0, to: 47 }.`,
        ]);
    expect(problems({ ports: { "1g": 5, sfp: 1 }, spelling: { "1g": "ether{n}" } })).toEqual([
        ".ports.sfp: spelling does not have this class. Write the port name of the platform there.",
    ]);
    expect(problems({ ports: { "1g": 5 }, spelling: { "1g": "ether{n}", sfp: "sfp{n}" } })).toEqual([
        ".spelling.sfp: ports does not have this class. Add it to ports, or remove it here.",
    ]);
    expect(problems({ ports: { "1g": 5 }, spelling: { "1g": "ether" } })).toEqual([
        ".spelling.1g: The name must have {n}, the number of the port. An example is ether{n}.",
    ]);
    expect(problems({ ports: { "1g": 5, dmz: 1 }, spelling: { "1g": "port{n}", dmz: "dmz" } })).toEqual([]);
    ProjectModelList.clear();
    expect(problems({ ports: { "sfp-plus": 1 }, spelling: { "sfp-plus": "sfp{n}" } })).toEqual([
        ".spelling.sfp-plus: The name of a class cannot have a hyphen. Write a speed, such as 10g.",
    ]);
    expect(problems({ ports: { "2.5g": 1, "1g": 1 }, spelling: { "2.5g": "ether{n}", "1g": "ether{n}" } })).toEqual([
        ".spelling: The ports 2.5g-1 and 1g-1 have the same name on the device, ether1. Correct the spelling.",
    ]);
});
