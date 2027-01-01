import type { Secret } from "./common";
import type { AnyDevice } from "./device";
import type { ProjectModel } from "./models";

/**
 * The type of a key that an adapter adds to the language:
 *
 * - `"string"`, `"number"`, and `"boolean"` are one value.
 * - `"active|passive"` is one of the values between the `|` signs.
 * - `"secret"` is a `secret("NAME")` or a `secretFile("path")`.
 * - `["string"]` is a list of values with that type.
 * - `{ domain: "number", "peer_gateway?": "boolean" }` is a map of keys. A key with `?` at its end is optional.
 * - `{ "*": "number" }` is a map with names that you select.
 */
export type KeyType = string | readonly [KeyType] | { readonly [key: string]: KeyType };

type Choice<T extends string> = T extends `${infer First}|${infer Rest}` ? First | Choice<Rest> : T;

type Words = { string: string; number: number; boolean: boolean; secret: Secret };

type Joined<T> = { [K in keyof T]: T[K] };

/** The value that a device writes for a `KeyType`. */
export type KeyValue<T> = T extends keyof Words
    ? Words[T]
    : T extends `${string}|${string}`
      ? Choice<T>
      : T extends readonly [infer Item]
        ? readonly KeyValue<Item>[]
        : T extends { readonly "*": infer Item }
          ? Readonly<Record<string, KeyValue<Item>>>
          : Joined<
                { readonly [K in keyof T as K extends `${string}?` ? never : K]: KeyValue<T[K]> } & {
                    readonly [K in keyof T as K extends `${infer Key}?` ? Key : never]?: KeyValue<T[K]>;
                }
            >;

/** The keys that an adapter adds to a device, below the name of its platform. */
export type KeysOf<Name extends string, Keys> = string extends Name
    ? unknown
    : [keyof Keys] extends [never]
      ? unknown
      : {} extends KeyValue<Keys>
        ? { readonly [N in Name]?: KeyValue<Keys> }
        : { readonly [N in Name]: KeyValue<Keys> };

type Optional<T> = T extends readonly unknown[] | Secret ? T : T extends object ? { readonly [K in keyof T]?: Optional<T[K]> } : T;

type Joint<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer All) => void ? All : never;

/** The keys of the adapters in a part, where each key is optional. */
export type PartKeys<Keys> = [keyof Keys] extends [never] ? unknown : Joint<{ [K in keyof Keys]: Optional<Keys[K]> }[keyof Keys]>;

/** The functions that `render` gets from Circuit. */
export type RenderTools = {
    /** The name of a port on the device, from the `spelling` of the model. For example, `portName("10g-1")` is `Ethernet1/1`. A name that is not a port stays the same. */
    portName: (port: string) => string;
    /** The text for a secret in the config. Circuit never shows the value of the secret. Each line with a secret must agree with a pattern in `secrets`. */
    secretText: (secret: Secret) => string;
};

/** The questions of a device on its serial console. */
export type AdapterConsole = {
    /** The question for the name of the user, for example `/login: $/`. */
    login: RegExp;
    /** The question for the password, for example `/Password: $/`. */
    password: RegExp;
    /** The command that closes the session, for example `exit`. */
    logout: string;
};

/** The command that gives all permissions to the user after the login. */
export type AdapterEnable = {
    /** The command, for example `enable`. */
    command: string;
    /** The question for the password, for example `/Password: $/`. Circuit replies with `management.privilege_password` of the device. If the device shows no question, Circuit continues. */
    password: RegExp;
};

/** The CLI of the device, which Circuit uses through SSH or through a serial console. A pattern cannot have the flag `g` or `y`. */
export type AdapterCli = {
    /** The prompt after which the device waits for a command. The pattern must end with `$`, and also agree with the prompt of the configuration mode. An example is `/^[\w.-]+(\([\w-]+\))?# $/m`. */
    prompt: RegExp;
    /** The serial console. Without this field, Circuit connects to the device only through SSH. */
    console?: AdapterConsole;
    /** The command for all permissions, if the login does not give them. `prompt` must agree with the prompt before this command and after it. */
    enable?: AdapterEnable;
    /** The commands that Circuit sends after each login, for example `terminal length 0`, which stops the pages of the output. */
    start?: readonly string[];
    /** The command that shows the OS, and a pattern for the answer. If the answer does not agree, Circuit stops. Include the version, because the syntax can change between versions. */
    identify: { command: string; answer: RegExp };
    /** The pattern of an answer that rejects a command, for example `/^% /m`. */
    refused: RegExp;
    /** The commands that `circuit exec` can send. The pattern must start with `^` and end with `$`. It must agree only with commands that cannot change the device. Circuit always rejects `;`, `>`, `?`, and line breaks. */
    read_only: RegExp;
};

/** The comparison of the rendered config and the config of the device. Circuit compares the lines of each block. Spaces at the start of a line show its block. A pattern reads a line without these spaces. */
export type AdapterPlan = {
    /** The lines that are not config, for example `/^end$/`. Circuit ignores them in the two configs. */
    ignore?: readonly RegExp[];
    /** The lines of the device that the adapter can remove. If the device has a different line that is not in the rendered config, Circuit shows it and does not remove it. */
    known: readonly RegExp[];
    /** The start of each setting that has only one value, for example `/^neighbor \S+ remote-as /`. A new line then replaces the old line, and Circuit does not remove the old line first. */
    replaces?: readonly RegExp[];
    /** The command that removes a line. `block` is the lines that contain it. Without this function, or if it gives `undefined`, Circuit puts `no` before the line, or removes `no` from it. In a line with a secret, the secret is `<redacted>`, thus the command must not contain it. */
    undo?: (line: string, block: readonly string[]) => string | undefined;
};

/** The rollback that the device starts itself, if a change stops the connection. */
export type AdapterRollback = {
    /** The commands that save the config and start the timer. `minutes` is the time until the device loads the saved config. Circuit sends these commands before the first change. */
    arm: (minutes: number) => readonly string[];
    /** The commands that stop the timer. Circuit sends them only after a new login. */
    disarm: readonly string[];
};

/** The commands of `circuit apply` around the changes. Circuit arms the rollback, sends the changes, and logs in again. Then it disarms the rollback and saves the config. */
export type AdapterApply = {
    /** The commands that go into the configuration mode, for example `configure terminal`. */
    enter: readonly string[];
    /** The commands that go out of the configuration mode, from each block of the config. An example is `end`. */
    leave: readonly string[];
    /** The commands that save the config, thus it stays after a restart. An example is `copy running-config startup-config`. */
    save: readonly string[];
    /** The rollback. If the adapter does not have it, `circuit apply` needs `--experimental`. */
    rollback?: AdapterRollback;
};

/** The input of `adapter()`. */
export type AdapterSettings<Name extends string, Models extends Readonly<Record<string, ProjectModel>>, Keys extends KeyType> = {
    /** The name of the platform, for `platform` of a device. It is also the name of the keys that the adapter adds. Use lowercase letters, numbers, and `-`. */
    name: Name;
    /** The OS and its version, for example `Cisco NX-OS 9.3`. */
    os: string;
    /** The hardware models, by name: the ports, and their names on the device. */
    models: Models;
    /** The keys that the adapter adds to the language, with their types. A device writes them below the name of the platform: `nxos: { vpc: { domain: 10 } }`. Add a key only if the language does not have the function. */
    keys?: Keys;
    /** The CLI of the device. */
    cli: AdapterCli;
    /** The command that shows the full config, for example `show running-config`. */
    read: string;
    /** The lines with a secret. Each pattern agrees with the text before the secret, for example `/^snmp-server community /`. Circuit then hides the next word in all output. Caution: Circuit shows each secret that no pattern finds. */
    secrets: readonly RegExp[];
    /** The comparison of the two configs. */
    plan: AdapterPlan;
    /** The commands that `circuit apply` sends around the changes. Without this field, `circuit apply` is not available. No command can ask a question. */
    apply?: AdapterApply;
    /** Makes the full config of a device. Circuit sends the blocks in this sequence, thus write a policy before the session that uses it. Read only the fields that you write in the config. If the device has a field that this function does not read, `circuit validate` shows an error. */
    render(device: AnyDevice & KeysOf<Name, Keys>, tools: RenderTools): string;
};

/** An adapter that a project adds, for an OS that Circuit does not have. */
export type Adapter<
    Name extends string = string,
    Models extends Readonly<Record<string, ProjectModel>> = Readonly<Record<string, ProjectModel>>,
    Keys extends KeyType = KeyType,
> = Readonly<AdapterSettings<Name, Models, Keys>>;

/** The models of the adapters, by platform. */
export type AdapterModels<Adapters extends readonly Adapter[]> = { readonly [A in Adapters[number] as A["name"]]: A["models"] };

/** The keys that the adapters add, by platform. */
export type AdapterKeys<Adapters extends readonly Adapter[]> = {
    readonly [A in Adapters[number] as A["name"]]: A extends Adapter<infer Name, infer _, infer Keys> ? KeysOf<Name, Keys> : unknown;
};

/**
 * Declares an adapter for an OS that Circuit does not have, in a file of the project such as `adapters/nxos/index.ts`. Put it in the `adapters` of `circuit()`: `circuit({ asn: 64500, adapters: [nxos] })`. A device then uses its name in `platform`.
 *
 * The types of a device come from the adapter: its models, their ports, and the `keys` that it adds.
 */
export function adapter<
    const Name extends string,
    const Models extends Readonly<Record<string, ProjectModel>>,
    const Keys extends KeyType = {},
>(settings: AdapterSettings<Name, Models, Keys>): Adapter<Name, Models, Keys> {
    return settings;
}
