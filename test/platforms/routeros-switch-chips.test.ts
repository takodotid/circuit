import { afterEach, expect, test } from "bun:test";
import type { ProjectModel } from "../../src/config/models";
import { ProjectModelList } from "../../src/core/project-model-list";
import type { Device, Port } from "../../src/model";
import { Platforms } from "../../src/platforms";

const MODEL = "RB760iGS";
const platform = Platforms.find("routeros")!;

const withChip = (switch_chip: string | undefined, port: Port = {}): Device => {
    const spec: ProjectModel = { ports: { rj45: 5 }, spelling: { rj45: "ether{n}" }, ...(switch_chip ? { switch_chip } : {}) };
    ProjectModelList.clear();
    ProjectModelList.add({ routeros: { [MODEL]: spec } });
    return {
        name: "office-01",
        site: "office",
        platform: "routeros",
        model: MODEL,
        connection: { host: "192.0.2.1", user: "operator" },
        system: { users: {}, hardware_offload: true },
        interfaces: { ethernet: { "rj45-1": port } },
    };
};
const everything: Port = {
    ingress_acl: "edge",
    ethertypes: ["ipv4"],
    storm_control: { broadcast: { percent: 1 } },
};
const experimental = (device: Device) => platform.experimental?.(device) ?? [];
const aboutChip = (lines: string[]) => lines.filter((line) => line.includes("switch chip"));

afterEach(() => ProjectModelList.clear());

test("a Prestera chip routes in hardware, filters with switch rules, and limits storms", () => {
    const device = withChip("98DX3255", everything);

    expect(aboutChip(platform.unsupported(device))).toEqual([]);
    expect(aboutChip(experimental(device))).toEqual([]);
    expect(platform.render(device)).toContain("set switch1 l3-hw-offloading=yes");
});

test("a chip without rules rejects each function that needs them", () => {
    const device = withChip("MT7621", everything);

    expect(aboutChip(platform.unsupported(device))).toEqual([
        "system.hardware_offload: The switch chip of the RB760iGS, MT7621, cannot route in hardware. Remove hardware_offload.",
        "interfaces.ethernet.rj45-1.ingress_acl: The switch chip of the RB760iGS, MT7621, cannot filter with switch rules. Remove ingress_acl.",
        "interfaces.ethernet.rj45-1.ethertypes: The switch chip of the RB760iGS, MT7621, cannot filter with switch rules. Remove ethertypes.",
        "interfaces.ethernet.rj45-1.storm_control: The switch chip of the RB760iGS, MT7621, cannot limit storms. Remove storm_control.",
    ]);
    expect(aboutChip(experimental(device))).toEqual([]);
});

test("a model without a switch chip gets no switch commands", () => {
    const device = withChip(undefined);

    expect(aboutChip(platform.unsupported(device))).toEqual([
        "system.hardware_offload: The RB760iGS has no switch chip, thus it cannot route in hardware. Remove hardware_offload.",
    ]);
    expect(platform.render(device)).not.toContain("/interface ethernet switch");
});

test("the rules of a chip without a test, and all functions of an unknown chip, are experimental", () => {
    expect(aboutChip(experimental(withChip("QCA8337", everything)))).toEqual([
        "interfaces.ethernet.rj45-1.ingress_acl on the switch chip QCA8337",
        "interfaces.ethernet.rj45-1.ethertypes on the switch chip QCA8337",
    ]);

    const unknown = withChip("98DX9999");
    expect(aboutChip(platform.unsupported(unknown))).toEqual([]);
    expect(aboutChip(experimental(unknown))).toEqual(["system.hardware_offload on the switch chip 98DX9999, which Circuit does not know"]);
});
