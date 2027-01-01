import type { KeyType } from "../config/adapter";
import { SECRET } from "../config/keys";
import type { Shape } from "../config/keys";

export type KeyProblem = { path: string; message: string };

type KeyMap = Readonly<Record<string, KeyType>>;

/** The checks of the keys that an adapter adds: their types, and the values of a device. */
export class AdapterKeys {
    static readonly ANY = "*";

    private static readonly WORDS: readonly string[] = ["string", "number", "boolean"];
    private static readonly SECRET_WORD = "secret";
    private static readonly NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*\??$/;
    private static readonly TYPES = `"string", "number", "boolean", "secret", choices such as "active|passive", a list such as ["string"], or a map of keys`;

    private static isList(type: KeyType): type is readonly [KeyType] {
        return Array.isArray(type);
    }

    private static at(path: string, key: string): string {
        return `${path}.${key}`;
    }

    private static choices(type: string): string[] {
        return type.split("|");
    }

    static typeProblems(type: unknown, path: string): KeyProblem[] {
        if (typeof type === "string") {
            if (AdapterKeys.WORDS.includes(type) || type === AdapterKeys.SECRET_WORD) return [];
            const choices = AdapterKeys.choices(type);
            if (choices.length > 1 && choices.every((choice) => choice !== "" && choice === choice.trim())) return [];
            return [{ path, message: `${JSON.stringify(type)} is not a type of a key. Write ${AdapterKeys.TYPES}.` }];
        }
        if (Array.isArray(type)) {
            if (type.length !== 1) return [{ path, message: 'A list has one type for all its items, such as ["string"].' }];
            return AdapterKeys.typeProblems(type[0], `${path}[0]`);
        }
        if (!type || typeof type !== "object") return [{ path, message: `Write ${AdapterKeys.TYPES}.` }];

        const entries = Object.entries(type);
        return entries.flatMap(([key, inner]) => {
            const at = AdapterKeys.at(path, key);
            if (key === AdapterKeys.ANY) {
                if (entries.length === 1) return AdapterKeys.typeProblems(inner, at);
                return [{ path: at, message: "A map with `*` cannot have other keys. Remove `*`, or remove the other keys." }];
            }
            if (!AdapterKeys.NAME.test(key))
                return [{ path: at, message: "Write the name of a key with lowercase letters, numbers, and `_`, such as peer_gateway." }];
            if (!key.endsWith("?") && `${key}?` in type) return [{ path: at, message: `The map also has ${key}?. Remove one of the two.` }];
            return AdapterKeys.typeProblems(inner, at);
        });
    }

    static shapeOf(type: KeyType): Shape {
        if (typeof type === "string") return type === AdapterKeys.SECRET_WORD ? SECRET : 0;
        if (AdapterKeys.isList(type)) return [AdapterKeys.shapeOf(type[0])];
        return Object.fromEntries(Object.entries(type).map(([key, inner]) => [key.replace(/\?$/, ""), AdapterKeys.shapeOf(inner)]));
    }

    /** `Project` finds the unknown keys and the secrets in plain text, thus this function does not show them. */
    static valueProblems(value: unknown, type: KeyType, path: string): KeyProblem[] {
        if (typeof type === "string") return AdapterKeys.wordProblems(value, type, path);
        if (AdapterKeys.isList(type)) {
            if (!Array.isArray(value)) return [{ path, message: `Write a list, and not ${AdapterKeys.shown(value)}.` }];
            return value.flatMap((item, i) => AdapterKeys.valueProblems(item, type[0], `${path}[${i}]`));
        }
        if (!value || typeof value !== "object" || Array.isArray(value))
            return [{ path, message: `Write a map, and not ${AdapterKeys.shown(value)}.` }];

        return AdapterKeys.mapProblems(value as Readonly<Record<string, unknown>>, type, path);
    }

    private static mapProblems(value: Readonly<Record<string, unknown>>, type: KeyMap, path: string): KeyProblem[] {
        const any = type[AdapterKeys.ANY];
        if (any !== undefined)
            return Object.entries(value).flatMap(([key, item]) => AdapterKeys.valueProblems(item, any, AdapterKeys.at(path, key)));

        return Object.entries(type).flatMap(([written, inner]) => {
            const key = written.replace(/\?$/, "");
            const item = value[key];
            if (item !== undefined) return AdapterKeys.valueProblems(item, inner, AdapterKeys.at(path, key));
            return key === written ? [{ path, message: `The key ${key} is mandatory. Write it.` }] : [];
        });
    }

    private static wordProblems(value: unknown, type: string, path: string): KeyProblem[] {
        if (type === AdapterKeys.SECRET_WORD) {
            if (typeof value !== "object" || (value !== null && ("secret" in value || "secret_file" in value))) return [];
            return [{ path, message: 'Write secret("NAME") or secretFile("path").' }];
        }
        if (AdapterKeys.WORDS.includes(type))
            return typeof value === type ? [] : [{ path, message: `Write a ${type}, and not ${AdapterKeys.shown(value)}.` }];

        const choices = AdapterKeys.choices(type);
        if (choices.includes(value as string)) return [];
        return [{ path, message: `The value cannot be ${AdapterKeys.shown(value)}. It can be ${choices.join(", ")}.` }];
    }

    private static shown(value: unknown): string {
        return JSON.stringify(value) ?? "an empty value";
    }
}
