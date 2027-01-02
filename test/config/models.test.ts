import { afterEach, expect, test } from "bun:test";
import { isPort, modelsOf, portsOf, speedsOf, spell } from "../../src/config/models";
import type { ProjectModel } from "../../src/config/models";
import { Catalog } from "../../src/core/catalog";
import { ProjectModelList } from "../../src/core/project-model-list";

const CCR2116: ProjectModel = {
    ports: { sfp: 4, rj45: 13 },
    spelling: { sfp: "sfp-sfpplus{n}", rj45: "ether{n}" },
    switch_chip: "98DX3255",
};
const add = (spec: ProjectModel, model = "CCR2116-12G-4S+") => ProjectModelList.add({ routeros: { [model]: spec } });

afterEach(() => ProjectModelList.clear());

test("the ports of a model are in the sequence of its types, with the numbers of the device", () => {
    const ports = portsOf("fortios", "FG-3700D");

    expect(ports).toHaveLength(34);
    expect(ports.slice(0, 5)).toEqual(["qsfp-1", "qsfp-2", "qsfp-3", "qsfp-4", "sfp-5"]);
    expect(ports.slice(-3)).toEqual(["sfp-32", "mgmt-1", "mgmt-2"]);
});

test("the port name of the platform has the number of the port", () => {
    expect(spell("fortios", "FG-3700D", "qsfp-2")).toBe("port2");
    expect(spell("fortios", "FG-3700D", "sfp-6")).toBe("port6");
    expect(spell("fortios", "FG-3700D", "mgmt-2")).toBe("mgmt2");
});

test("a name that is not a port of the model stays the same", () => {
    expect(spell("fortios", "FG-3700D", "uplink")).toBe("uplink");
    expect(spell("fortios", "FG-9999", "sfp-2")).toBe("sfp-2");
});

test("an unknown model has no ports", () => {
    expect(portsOf("fortios", "FG-9999")).toEqual([]);
    expect(isPort("unknown", "FG-3700D", "sfp-1")).toBe(false);
});

test("a model of the project has its ports, their names on the device, and its switch chip", () => {
    expect(add(CCR2116)).toEqual([]);

    expect(portsOf("routeros", "CCR2116-12G-4S+")).toHaveLength(17);
    expect(isPort("routeros", "CCR2116-12G-4S+", "sfp-4")).toBe(true);
    expect(isPort("routeros", "CCR2116-12G-4S+", "sfp-5")).toBe(false);
    expect(spell("routeros", "CCR2116-12G-4S+", "sfp-1")).toBe("sfp-sfpplus1");
    expect(Catalog.switchChip("routeros", "CCR2116-12G-4S+")).toBe("98DX3255");
    expect(modelsOf("routeros")).toContain("CCR2116-12G-4S+");
    expect(modelsOf("eos")).not.toContain("CCR2116-12G-4S+");
});

test("a model of the project can start at a different number", () => {
    expect(add({ ports: { sfp: { from: 0, to: 47 } }, spelling: { sfp: "sfp{n}" } }, "LAB-48")).toEqual([]);

    expect(portsOf("routeros", "LAB-48")).toHaveLength(48);
    expect(isPort("routeros", "LAB-48", "sfp-48")).toBe(false);
    expect(spell("routeros", "LAB-48", "sfp-0")).toBe("sfp0");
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

test("the ports of one type can have different names on the device and different speeds", () => {
    const spec: ProjectModel = {
        ports: { sfp: 48, mgmt: 1 },
        spelling: { sfp: { "1-24": "ten{n}", "25-48": "twentyfive{n-24}" }, mgmt: "ether{n}" },
        speeds: { sfp: { "1-24": ["1g", "10g"], "25-48": ["10g", "25g"] } },
    };
    expect(add(spec, "LAB-48")).toEqual([]);

    const names = ["sfp-1", "sfp-24", "sfp-25", "sfp-48", "mgmt-1"].map((port) => spell("routeros", "LAB-48", port));
    expect(names).toEqual(["ten1", "ten24", "twentyfive1", "twentyfive24", "ether1"]);
    const speeds = ["sfp-24", "sfp-25", "mgmt-1"].map((port) => speedsOf("routeros", "LAB-48", port));
    expect(speeds).toEqual([["1g", "10g"], ["10g", "25g"], []]);
});

test("a type with the name of a speed has that speed, because projects from Circuit 1.14 have such types", () => {
    expect(add({ ports: { "2.5g": 1, "1g": 5, dmz: 1 }, spelling: { "2.5g": "fast{n}", "1g": "ether{n}", dmz: "dmz" } }, "LAB-7")).toEqual(
        []
    );
    expect(["2.5g-1", "1g-5", "dmz-1"].map((port) => speedsOf("routeros", "LAB-7", port))).toEqual([["2.5g"], ["1g"], []]);
});

test("each problem in a model gives its correction", () => {
    const problems = (spec: object) => add(spec as ProjectModel, "RB760iGS").map((line) => line.replace("models.routeros.RB760iGS", ""));
    const spelling = { rj45: "ether{n}" };

    expect(problems({ ports: { rj45: 5 } })).toEqual([
        ": Write ports, with the number of ports of each type, and spelling, with their names on the device.",
    ]);
    for (const range of [0, { from: 5, to: 4 }, { from: -1, to: 4 }, { from: 0.5, to: 4 }, { from: 0 }])
        expect(problems({ ports: { rj45: range }, spelling })).toEqual([
            `.ports.rj45 ${JSON.stringify(range)}: Write the number of ports, 1 or more, or the first and the last number, such as { from: 0, to: 47 }.`,
        ]);
    expect(problems({ ports: { rj45: 5, sfp: 1 }, spelling })).toEqual([
        ".ports.sfp: spelling does not have this type. Write the port name of the platform there.",
    ]);
    expect(problems({ ports: { rj45: 5 }, spelling: { ...spelling, sfp: "sfp{n}" } })).toEqual([
        ".spelling.sfp: ports does not have this type. Add it to ports, or remove it here.",
    ]);
    expect(problems({ ports: { rj45: 5 }, spelling: { rj45: "ether" } })).toEqual([
        ".spelling.rj45: The name must have {n}, the number of the port. An example is `ether{n}`.",
    ]);
    expect(problems({ ports: { rj45: 5, dmz: 1 }, spelling: { rj45: "port{n}", dmz: "dmz" } })).toEqual([]);
    ProjectModelList.clear();
    expect(problems({ ports: { "sfp-plus": 1 }, spelling: { "sfp-plus": "sfp{n}" } })).toEqual([
        ".spelling.sfp-plus: The name of a type cannot have a hyphen. Write a type of port, such as `sfp`.",
    ]);
    expect(problems({ ports: { rj45: 1, mgmt: 1 }, spelling: { ...spelling, mgmt: "ether{n}" } })).toEqual([
        ".spelling: The ports rj45-1 and mgmt-1 have the same name on the device, ether1. Correct the spelling.",
    ]);
});

test("each number of a type is in one range, and each speed is a known speed", () => {
    const problems = (names: object, speeds: object = {}) =>
        add({ ports: { sfp: 4 }, spelling: { sfp: names }, speeds } as ProjectModel, "RB760iGS").map((line) =>
            line.replace("models.routeros.RB760iGS", "")
        );
    const incomplete = 'Write each number from 1 to 4 in one range, such as "1-24" and "25-48".';

    for (const ranges of [["1-3"], ["1-2", "2-4"], ["0-3"], ["1-2", "3-5"], ["all"]])
        expect(problems(Object.fromEntries(ranges.map((range) => [range, "sfp{n}"])))).toEqual([`.spelling.sfp: ${incomplete}`]);
    expect(problems({ "1-3": "sfp", "4": "uplink" })).toEqual([
        ".spelling.sfp.1-3: The name must have {n}, the number of the port. An example is `ether{n}`.",
    ]);
    expect(problems({ "1-4": "sfp{n}" }, { sfp: { "1-3": ["10g"] } })).toEqual([`.speeds.sfp: ${incomplete}`]);
    expect(problems({ "1-4": "sfp{n}" }, { sfp: ["10g", "11g"], rj45: ["1g"] })).toEqual([
        ".speeds.sfp 11g: Write one of 10m, 100m, 1g, 2.5g, 5g, 10g, 25g, 40g, 50g, 100g, 200g, 400g, 800g.",
        ".speeds.rj45: ports does not have this type. Add it to ports, or remove it here.",
    ]);
    expect(problems({ "1-3": "sfp{n}", "4": "uplink" }, { sfp: ["10g"] })).toEqual([]);
});
