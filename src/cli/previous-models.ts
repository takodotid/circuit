import { MODELS, portNamesOf, projectModelKey, rangeOf } from "../config/models";
import type { ModelSpec } from "../config/models";

type PreviousSpec = { ports: NonNullable<ModelSpec["ports"]>; spelling: Readonly<Record<string, string>> };
type Names = "1.13" | "1.14";

/** The port names of the models in Circuit 1.13 and 1.14, which had the speed of the port. */
export class PreviousModels {
    private static readonly IN_1_14: Readonly<Record<string, PreviousSpec>> = {
        "routeros CCR2216-1G-12XS-2XQ": {
            ports: { "100g": 2, "25g": 12, "1g": 1 },
            spelling: { "100g": "qsfp28-{n}-1", "25g": "sfp28-{n}", "1g": "ether{n}" },
        },
        "routeros RB5009UG+S+": {
            ports: { "10g": 1, "2.5g": 1, "1g": { from: 2, to: 8 } },
            spelling: { "10g": "sfp-sfpplus{n}", "2.5g": "ether{n}", "1g": "ether{n}" },
        },
        "vrp CE6855-48S6Q-HI": { ports: { "10g": 48, "40g": 6 }, spelling: { "10g": "10GE1/0/{n}", "40g": "40GE1/0/{n}" } },
        "raisecom-ros RAX721-C-6C48": {
            ports: { "100g": 6, "25g": 24, "10g": 24 },
            spelling: { "100g": "hundredgige 1/1/{n}", "25g": "twenty-fivegige 1/2/{n}", "10g": "tengigabitethernet 1/3/{n}" },
        },
        "junos QFX5100-48S-6Q": {
            ports: { "40g": { from: 48, to: 53 }, "10g": { from: 0, to: 47 }, "1g": { from: 0, to: 1 } },
            spelling: { "40g": "et-0/0/{n}", "10g": "xe-0/0/{n}", "1g": "em{n}" },
        },
        "eos DCS-7060CX-32S": {
            ports: { "100g": 32, "10g": { from: 33, to: 34 }, "1g": 1 },
            spelling: { "100g": "Ethernet{n}/1", "10g": "Ethernet{n}", "1g": "Management{n}" },
        },
        "fortios FG-3700D": {
            ports: { "40g": 4, "10g": { from: 5, to: 32 }, "1g": 2 },
            spelling: { "40g": "port{n}", "10g": "port{n}", "1g": "mgmt{n}" },
        },
    };

    private static readonly found = new Map<string, ReadonlyMap<string, string>>();

    static of(names: Names): ReadonlyMap<string, ModelSpec> {
        const specs = Object.entries(PreviousModels.IN_1_14);
        return new Map(specs.map(([key, spec]) => [key, names === "1.13" ? PreviousModels.fromOne(spec) : spec]));
    }

    static renamed(platform: string, model: string, names: Names): ReadonlyMap<string, string> {
        const key = `${names} ${platform} ${model}`;
        const found = PreviousModels.found.get(key) ?? PreviousModels.compared(platform, model, names);
        PreviousModels.found.set(key, found);
        return found;
    }

    private static compared(platform: string, model: string, names: Names): ReadonlyMap<string, string> {
        const previous = PreviousModels.of(names).get(projectModelKey(platform, model));
        const current = (MODELS as Readonly<Record<string, Readonly<Record<string, ModelSpec>>>>)[platform]?.[model];
        if (!previous || !current) return new Map();

        const byDeviceName = new Map([...portNamesOf(current)].map(([port, onDevice]) => [onDevice, port]));
        return new Map([...portNamesOf(previous)].map(([port, onDevice]) => [port, byDeviceName.get(onDevice)!]));
    }

    private static fromOne({ ports, spelling }: PreviousSpec): PreviousSpec {
        const shifted = (pattern: string, by: number) => (by ? pattern.replace("{n}", `{n${by > 0 ? "+" : ""}${by}}`) : pattern);
        return {
            ports: Object.fromEntries(Object.entries(ports).map(([kind, range]) => [kind, rangeOf(range).count])),
            spelling: Object.fromEntries(
                Object.entries(spelling).map(([kind, pattern]) => [kind, shifted(pattern, rangeOf(ports[kind]!).first - 1)])
            ),
        };
    }
}
