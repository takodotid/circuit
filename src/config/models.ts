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

/** One model: the number of ports in each class, the port names of the platform, and the limits of the hardware. */
export type ModelSpec = {
    /** The port name of the platform for each class. `{n}` is the position in the class. `{n+4}` and `{n-1}` move the number, because some platforms count all ports together, or start at 0. A class with one port can have a name without `{n}`, such as `dmz`. */
    readonly spelling: Readonly<Record<string, string>>;
    /** The limits of the hardware, if a real device had a lower limit than its datasheet shows. */
    readonly limits?: ModelLimits;
    /** `false` if the model does not have a serial console, such as the RB5009. Circuit then writes no console settings, and rejects `connection.console`. If you do not write this field, the model has a serial console. */
    readonly serial_console?: false;
    /** The switch chip of the model, as the device shows it, such as `98DX3255`. The chip sets which functions the hardware has. On RouterOS, `/interface ethernet switch print` shows it as `type`, after the name of its vendor. If the model does not have a switch chip, do not write this field. */
    readonly switch_chip?: string;
} & (
    | {
          /** The number of ports in each speed class, for example `{ "10g": 48 }`. The name of a port is `<class>-<position>`, for example `10g-4`. */
          readonly ports: Readonly<Record<string, number>>;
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
export type ProjectModel = Required<Pick<ModelSpec, "ports" | "spelling">> & Pick<ModelSpec, "serial_console" | "switch_chip">;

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
type SpecOf<P extends string, M extends string, Added> = P extends string
    ? M extends keyof BuiltIn<P>
        ? BuiltIn<P>[M]
        : M extends keyof AddedTo<P, Added>
          ? AddedTo<P, Added>[M]
          : never
    : never;
type PortsOf<P extends string, M extends string, Added> = SpecOf<P, M, Added> extends { ports: infer Ports } ? Ports : never;
type SpellingOf<P extends string, M extends string, Added> = SpecOf<P, M, Added> extends { spelling: infer Spelling } ? Spelling : never;

/** A port of the model, `<class>-<position>`. For example, a model with 48 ports of 10G has `10g-1` to `10g-48`. On a virtual model, all positions are correct. */
export type PortName<P extends string, M extends string, Added = {}> =
    SpecOf<P, M, Added> extends { virtual: true }
        ? `${keyof SpellingOf<P, M, Added> & string}-${number}`
        : {
              [S in keyof PortsOf<P, M, Added>]: `${S & string}-${Upto<PortsOf<P, M, Added>[S] & number>}`;
          }[keyof PortsOf<P, M, Added>];

/** The names of the models of a platform, from Circuit and from the project. */
export const modelsOf = (platform: string): string[] => [
    ...Object.keys((MODELS as Record<string, object>)[platform] ?? {}),
    ...[...projectModels.keys()].filter((key) => key.startsWith(`${platform} `)).map((key) => key.slice(platform.length + 1)),
];

/** The data of a model, from Circuit or from the project. */
export const specOf = (platform: string, model: string): ModelSpec | undefined =>
    (MODELS as Record<string, Record<string, ModelSpec>>)[platform]?.[model] ?? projectModels.get(projectModelKey(platform, model));

/** All ports of a model, in sequence. For a virtual model, the list is empty, because the ports are the adapters of the machine. */
export function portsOf(platform: string, model: string): string[] {
    const ports = specOf(platform, model)?.ports ?? {};
    return Object.entries(ports).flatMap(([speed, count]) => Array.from({ length: count }, (_, i) => `${speed}-${i + 1}`));
}

/** True if the model has a port with this name. On a virtual model, all positions of a known class are correct. */
export function isPort(platform: string, model: string, port: string): boolean {
    const spec = specOf(platform, model);
    if (!spec?.virtual) return portsOf(platform, model).includes(port);

    const kind = /^(.+)-[1-9]\d*$/.exec(port)?.[1];
    return kind !== undefined && kind in spec.spelling;
}

/** Puts the position of a port in a pattern. For example, `{n-1}` gives `0` for position 1. */
export const atPosition = (pattern: string, position: number): string =>
    pattern.replace(/\{n([+-]\d+)?\}/g, (_, shift: string | undefined) => String(position + Number(shift ?? 0)));

/** The port name of the platform. For example, `10g-2` on an FG-3700D is `port6`. If the model has no name for the port, the result is the initial name. */
export function spell(platform: string, model: string, port: string): string {
    const [kind = "", n = ""] = port.split("-");
    const pattern = specOf(platform, model)?.spelling[kind];
    return pattern ? atPosition(pattern, Number(n)) : port;
}

/** The platforms where a VLAN does not have a description. In Raisecom ROS and FortiOS, a VLAN has only a number. In EOS, a VLAN has a number and a name. */
export const VLANS_WITHOUT_DESCRIPTION: readonly Platform[] = ["raisecom-ros", "fortios", "eos"];
