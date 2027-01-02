import { models as eos } from "../platforms/eos/models";
import { models as fortios } from "../platforms/fortios/models";
import { models as junos } from "../platforms/junos/models";
import { models as raisecom } from "../platforms/raisecom-ros/models";
import { models as routeros } from "../platforms/routeros/models";
import { models as vrp } from "../platforms/vrp/models";

/** The limits of the hardware of a model. They are here only if a real device had a lower limit than its datasheet shows. `circuit validate` compares the config with these limits. */
export type ModelLimits = {
    /** The maximum number of member ports in one LAG. A higher number is an error. */
    readonly lag_members?: number;
    /** The approximate number of switch rules that the switch chip can hold. A higher number causes a warning. If the chip cannot hold a rule, that rule and all rules after it have no effect. The device does not log this problem. */
    readonly switch_rules?: number;
    /** The number of different port ranges that the switch rules can hold. A higher number causes a warning, for the same cause. */
    readonly switch_port_ranges?: number;
};

/** The ports of one type: their number, if the first port of the device is 1, or the first and the last number. For example, a QFX5100 has `{ from: 0, to: 47 }`. */
export type PortNumbers = number | { readonly from: number; readonly to: number };

export const PORT_SPEEDS = ["10m", "100m", "1g", "2.5g", "5g", "10g", "25g", "40g", "50g", "100g", "200g", "400g", "800g"] as const;

/** A speed of a port in the data of a model. */
export type PortSpeed = (typeof PORT_SPEEDS)[number];

/** One value for all ports of a type, or one value for each range of numbers, such as `{ "1-24": ..., "25-48": ... }`. */
export type ForPorts<T> = T | { readonly [numbers: string]: T };

/** One model: the number of ports of each type, the port names of the platform, and the limits of the hardware. */
export type ModelSpec = {
    /** The port name of the platform for each type. `{n}` is the number in the name of the port. `{n+4}` and `{n-1}` move the number, if the name on the platform has a different number. If the ports of one type have different names, write a name for each range of numbers: `{ "1-24": "tengigabitethernet 1/3/{n}", "25-48": "twenty-fivegige 1/2/{n-24}" }`. A type with one port can have a name without `{n}`, such as `dmz`. */
    readonly spelling: Readonly<Record<string, ForPorts<string>>>;
    /** All speeds that the ports of each type can have, such as `["1g", "10g", "25g"]`, or the speeds of each range of numbers. The checks of `speed` and `fec` use the highest speed, and `circuit studio` shows all speeds. */
    readonly speeds?: Readonly<Record<string, ForPorts<readonly PortSpeed[]>>>;
    /** The limits of the hardware, if a real device had a lower limit than its datasheet shows. */
    readonly limits?: ModelLimits;
    /** `false` if the model does not have a serial console, such as the RB5009. Circuit then writes no console settings, and rejects `connection.console`. If you do not write this field, the model has a serial console. */
    readonly serial_console?: false;
    /** The switch chip of the model, as the device shows it, such as `98DX3255`. The chip sets which functions the hardware has. On RouterOS, `/interface ethernet switch print` shows it as `type`, after the name of its vendor. If the model does not have a switch chip, do not write this field. */
    readonly switch_chip?: string;
} & (
    | {
          /** The ports of each type, with the numbers that the real device shows. The types are `rj45`, `sfp`, `qsfp`, `qsfpdd`, `osfp`, and `mgmt` for the management ports. `{ sfp: 48 }` is the ports 1 to 48, and `{ sfp: { from: 0, to: 47 } }` is the ports 0 to 47. The name of a port is `<type>-<number>`, for example `sfp-4`. */
          readonly ports: Readonly<Record<string, PortNumbers>>;
          readonly virtual?: never;
      }
    | {
          readonly ports?: never;
          /** A virtual machine, such as the CHR of MikroTik. Its ports are the network adapters of the machine, and Circuit has no limit on their number. It does not have a bootloader, thus Circuit writes no bootloader settings. */
          readonly virtual: true;
      }
);

/** All models of all platforms. The list of each platform is in its folder in `src/platforms/`. */
export const MODELS = { routeros, vrp, "raisecom-ros": raisecom, junos, fortios, eos } as const satisfies Record<
    string,
    Record<string, ModelSpec>
>;

type Models = typeof MODELS;

/** A model that a project adds: its ports, their names on the platform, and the functions of its hardware. */
export type ProjectModel = Required<Pick<ModelSpec, "ports" | "spelling">> & Pick<ModelSpec, "speeds" | "serial_console" | "switch_chip">;

/** The models that a project adds, by platform and by name. A name must not be the name of a model that Circuit has. */
export type ProjectModels = { readonly [P in Platform]?: Readonly<Record<string, ProjectModel>> };

/** The models of the project that Circuit reads at this time. */
export const projectModels = new Map<string, ModelSpec>();

export const projectModelKey = (platform: string, model: string): string => `${platform} ${model}`;

/** The operating system of a device. It sets the adapter that renders and applies the config. */
export type Platform = keyof Models;

type AddedTo<P extends string, Added> = Added extends { readonly [K in P]: infer Specs } ? Specs : {};

type BuiltIn<P extends string> = P extends Platform ? Models[P] : {};

/** A hardware model of the platform, from Circuit, from the `models` of the network, or from an adapter of the project. It sets the names of the ports. */
export type Model<P extends string, Added = {}> = P extends string ? (keyof BuiltIn<P> | keyof AddedTo<P, Added>) & string : never;

type Upto<N extends number, A extends unknown[] = [], R = never> = A["length"] extends N
    ? R
    : Upto<N, [...A, 0], R | `${[...A, 0]["length"]}`>;
type Between<From extends number, To extends number> = Exclude<Upto<To> | "0", Exclude<Upto<From> | "0", `${From}`>>;
type NumbersOf<Range> = Range extends { from: infer From extends number; to: infer To extends number }
    ? Between<From, To>
    : Upto<Range & number>;
type SpecOf<P extends string, M extends string, Added> = P extends string
    ? M extends keyof BuiltIn<P>
        ? BuiltIn<P>[M]
        : M extends keyof AddedTo<P, Added>
          ? AddedTo<P, Added>[M]
          : never
    : never;
type PortsOf<P extends string, M extends string, Added> = SpecOf<P, M, Added> extends { ports: infer Ports } ? Ports : never;
type SpellingOf<P extends string, M extends string, Added> = SpecOf<P, M, Added> extends { spelling: infer Spelling } ? Spelling : never;

/** A port of the model, `<type>-<number>`, with the number that the real device shows. For example, a QFX5100 has `sfp-0` to `sfp-47`. On a virtual model, all numbers from 1 are correct. */
export type PortName<P extends string, M extends string, Added = {}> =
    SpecOf<P, M, Added> extends { virtual: true }
        ? `${keyof SpellingOf<P, M, Added> & string}-${number}`
        : {
              [S in keyof PortsOf<P, M, Added>]: `${S & string}-${NumbersOf<PortsOf<P, M, Added>[S]>}`;
          }[keyof PortsOf<P, M, Added>];

/** The names of the models of a platform, from Circuit and from the project. */
export const modelsOf = (platform: string): string[] => [
    ...Object.keys((MODELS as Record<string, object>)[platform] ?? {}),
    ...[...projectModels.keys()].filter((key) => key.startsWith(`${platform} `)).map((key) => key.slice(platform.length + 1)),
];

/** To read a project with the port names of a previous version, Circuit puts the previous models here for a short time. */
export const previousModels = new Map<string, ModelSpec>();

/** The data of a model, from Circuit or from the project. */
export function specOf(platform: string, model: string): ModelSpec | undefined {
    const key = projectModelKey(platform, model);
    const builtIn = (MODELS as Record<string, Record<string, ModelSpec>>)[platform]?.[model];
    return previousModels.get(key) ?? builtIn ?? projectModels.get(key);
}

/** The first number of a type, and its number of ports. */
export const rangeOf = (range: PortNumbers): { first: number; count: number } =>
    typeof range === "number" ? { first: 1, count: range } : { first: range.from, count: range.to - range.from + 1 };

/** All ports of a model, in sequence. For a virtual model, the list is empty, because the ports are the adapters of the machine. */
export const portsOf = (platform: string, model: string): string[] => portsIn(specOf(platform, model));

function portsIn(spec: ModelSpec | undefined): string[] {
    return Object.entries(spec?.ports ?? {}).flatMap(([kind, range]) => {
        const { first, count } = rangeOf(range);
        return Array.from({ length: count }, (_, index) => `${kind}-${first + index}`);
    });
}

/** True if the model has a port with this name. On a virtual model, all numbers from 1 of a known type are correct. */
export function isPort(platform: string, model: string, port: string): boolean {
    const spec = specOf(platform, model);
    if (!spec?.virtual) return portsOf(platform, model).includes(port);

    const kind = /^(.+)-[1-9]\d*$/.exec(port)?.[1];
    return kind !== undefined && kind in spec.spelling;
}

/** Puts the number of a port in a pattern. For example, `{n-1}` gives `0` for the number 1. */
export const withNumber = (pattern: string, number: number): string =>
    pattern.replace(/\{n([+-]\d+)?\}/g, (_, shift: string | undefined) => String(number + Number(shift ?? 0)));

/** The first and the last number of a range, such as `25-48`, or of one number. */
export function numbersIn(range: string): { from: number; to: number } | undefined {
    const [, from, to = from] = /^(\d+)(?:-(\d+))?$/.exec(range) ?? [];
    return from === undefined ? undefined : { from: Number(from), to: Number(to) };
}

function valueFor<T extends string | readonly string[]>(values: ForPorts<T> | undefined, number: number): T | undefined {
    if (values === undefined || typeof values === "string" || Array.isArray(values)) return values as T | undefined;
    return Object.entries(values as Readonly<Record<string, T>>).find(([range]) => {
        const numbers = numbersIn(range);
        return numbers && number >= numbers.from && number <= numbers.to;
    })?.[1];
}

function nameIn(spec: ModelSpec | undefined, port: string): string {
    const [kind = "", n = ""] = port.split("-");
    const pattern = valueFor(spec?.spelling[kind], Number(n));
    return pattern === undefined ? port : withNumber(pattern, Number(n));
}

/** The port name of the platform. For example, `sfp-6` on an FG-3700D is `port6`. If the model has no name for the port, the result is the initial name. */
export const spell = (platform: string, model: string, port: string): string => nameIn(specOf(platform, model), port);

/** Each port of a model, with its name on the device. */
export const portNamesOf = (spec: ModelSpec): ReadonlyMap<string, string> =>
    new Map(portsIn(spec).map((port) => [port, nameIn(spec, port)]));

/** All speeds of a port. In a model of a project without `speeds`, a type with the name of a speed has that speed. */
export function speedsOf(platform: string, model: string, port: string): readonly string[] {
    const [kind = "", n = ""] = port.split("-");
    return valueFor(specOf(platform, model)?.speeds?.[kind], Number(n)) ?? (/^[\d.]+[mg]$/.test(kind) ? [kind] : []);
}

/** The platforms where a VLAN does not have a description. In Raisecom ROS and FortiOS, a VLAN has only a number. In EOS, a VLAN has a number and a name. */
export const VLANS_WITHOUT_DESCRIPTION: readonly Platform[] = ["raisecom-ros", "fortios", "eos"];
