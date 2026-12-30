import { DEVICE } from "./keys";
import type { Shape } from "./keys";

const WRITTEN = Symbol("written in");

/** For a key that a function in `lib/` writes, the line of that function. */
const INNER = Symbol("written through");

type Obj = Record<string, unknown>;
const isMap = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const CIRCUIT = decodeURIComponent(new URL("..", import.meta.url).pathname)
    .replace(/^\/([A-Za-z]:)/, "$1")
    .toLowerCase();

const isCircuit = (file: string) => file.replaceAll("\\", "/").toLowerCase().startsWith(CIRCUIT);

export function userFrames(error: Error = new Error()): string[] {
    return (error.stack ?? "")
        .split("\n")
        .filter((line) => /^\s*at\s/.test(line))
        .map((line) => /(?:^|\()((?:[A-Za-z]:)?[^():]+\.ts):(\d+)/.exec(line.replace(/^\s*at\s+/, "")))
        .filter((m): m is RegExpExecArray => !!m && !isCircuit(m[1]!))
        .map((m) => `${m[1]!.trim()}:${m[2]}`);
}

/** The line of the project that is farthest from Circuit in the stack, such as the line of a tenant that calls `lib/`. */
export const caller = (): string => userFrames().at(-1) ?? "?";

/** The line of the project that is nearest to Circuit in the stack, such as the line in `lib/` that calls `part`. */
export const innerCaller = (): string => userFrames()[0] ?? "?";

export function mark<T>(value: T, file: string, inner = file): T {
    if (Array.isArray(value)) value.forEach((v) => mark(v, file, inner));
    else if (isMap(value)) {
        if (!Object.hasOwn(value, WRITTEN)) {
            Object.defineProperty(value, WRITTEN, { value: Object.fromEntries(Object.keys(value).map((k) => [k, file])) });
            if (inner !== file)
                Object.defineProperty(value, INNER, { value: Object.fromEntries(Object.keys(value).map((k) => [k, inner])) });
        }
        for (const v of Object.values(value)) mark(v, file, inner);
    }
    return value;
}

export const writtenIn = (map: object, key: string): string => (map as { [WRITTEN]?: Record<string, string> })[WRITTEN]?.[key] ?? "?";

const innerIn = (map: object, key: string): string | undefined => (map as { [INNER]?: Record<string, string> })[INNER]?.[key];

/** Reads a file of the project. `src/project.ts` sets this function, because the editor types cannot use Node. */
export const source = { read: (_file: string): string => "" };

const lines = new Map<string, string[]>();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds the line that writes the last key of `path`, at or after the line `written`. */
function find(written: string, path: string[]): string | undefined {
    const colon = written.lastIndexOf(":");
    if (colon === -1) return undefined;
    const file = written.slice(0, colon);
    let line = Number(written.slice(colon + 1)) - 1;
    if (!lines.has(file))
        try {
            lines.set(file, source.read(file).split("\n"));
        } catch {
            lines.set(file, []);
        }
    const text = lines.get(file)!;
    let found = -1;
    path.forEach((name, p) => {
        const writes = new RegExp(`(^|[\\s{,])(["']?)${escape(name)}\\2\\s*:`);
        const i = text.findIndex((t, n) => n >= line && !t.trim().startsWith("//") && writes.test(t));
        if (i !== -1) {
            line = i;
            found = i;
        } else if (p === path.length - 1) {
            found = -1;
        }
    });
    return found >= 0 ? `${file}:${found + 1}` : undefined;
}

/** Gives the line that writes a key, as the first part of an error message. */
export function writtenAt(map: unknown, key: string, path: string[] = [key]): string {
    const outer = writtenIn(map as object, key);
    const inner = innerIn(map as object, key);
    const at = (inner && find(inner, path)) ?? find(outer, path) ?? (outer === "?" ? undefined : outer);
    return at ? `${at}: ` : "";
}

export const lineOf = (written: string, path: string[]): string => `${find(written, path) ?? written}: `;

/** The paths of the rule lists, which Circuit does not join. */
const ORDERED =
    /(^|\.)(firewall\.filter\.[^.]+\.rules|firewall\.nat\.(source|destination)|switching\.acls\.[^.]+|routing\.policies\.[^.]+|routing\.policy_routing|qos\.marking|firewall\.flood_limits)$/;
export const isOrdered = (path: string) => ORDERED.test(path);

const isOneValue = (key: string, v: Obj) =>
    key === "link" ||
    "secret" in v ||
    "secret_file" in v ||
    "pps" in v ||
    "percent" in v ||
    ("min" in v && "max" in v && Object.keys(v).length === 2);

const RULE_LIST = Symbol("rule list");
export const ruleList = <T extends object>(list: T): T => Object.defineProperty(list, RULE_LIST, { value: true });
const isRuleList = (v: unknown) => Array.isArray(v) && Object.hasOwn(v, RULE_LIST);

function mergeTwo(a: Obj, b: Obj, path: string): Obj {
    const out: Obj = { ...a };
    const written: Record<string, string> = {};
    const inner: Record<string, string> = {};
    const note = (from: Obj, key: string) => {
        written[key] = writtenIn(from, key);
        const through = innerIn(from, key);
        if (through) inner[key] = through;
        else delete inner[key];
    };
    for (const key of Object.keys(a)) note(a, key);

    for (const [key, value] of Object.entries(b)) {
        const here = path ? `${path}.${key}` : key;
        if (!(key in out)) {
            out[key] = value;
            note(b, key);
            continue;
        }
        const old = out[key];
        const both = `${written[key]} and in ${writtenIn(b, key)}`;
        if (Array.isArray(old) && Array.isArray(value) && isOrdered(here))
            throw new Error(
                `${here} is a rule list, but it is written in ${both}. Write the full list in one location, and use merge to add the other rules.`
            );
        if (isRuleList(old) && isRuleList(value)) out[key] = ruleList([...(old as unknown[]), ...(value as unknown[])]);
        else if (Array.isArray(old) && Array.isArray(value)) out[key] = [...old, ...value.filter((v) => !old.some((o) => same(o, v)))];
        else if (isMap(old) && isMap(value) && !isOneValue(key, old) && !isOneValue(key, value)) out[key] = mergeTwo(old, value, here);
        else if (!same(old, value))
            throw new Error(
                `${here} has two values: ${JSON.stringify(old)} in ${written[key]}, and ${JSON.stringify(value)} in ${writtenIn(b, key)}. A name can have only one value. Change one of the names, or make the two values the same.`
            );
    }

    Object.defineProperty(out, WRITTEN, { value: written });
    if (Object.keys(inner).length) Object.defineProperty(out, INNER, { value: inner });
    return out;
}

export function mergeAll(parts: readonly unknown[], file: string, path = ""): Obj {
    let out: Obj = {};
    for (const part of parts) if (part !== undefined) out = mergeTwo(out, mark(part as Obj, file), path);
    return out;
}

const MADE = Symbol("merge items");
type Made = { [MADE]: { values: readonly unknown[]; file: string } };
const madeBy = (v: unknown) => (v && typeof v === "object" && Object.hasOwn(v, MADE) ? (v as Made)[MADE] : undefined);

const flat = (items: readonly unknown[]): unknown[] => items.flatMap((v) => (Array.isArray(v) ? flat(v) : [v]));

/** Gives the result of a `merge` before Circuit knows the field that contains it. */
export function made(items: readonly unknown[], file: string): object {
    const values = flat(items);
    if (values.some((v, i) => isMap(v) && values.indexOf(v) !== i))
        throw new Error(`${file}: merge has the same value two times. Write each value one time.`);
    const isList = items.some(Array.isArray) || values.some((v) => !isMap(v));
    let out: object = [...values];
    if (!isList)
        try {
            out = mergeAll(values, file);
        } catch (error) {
            const clash = `${file}: merge: ${error instanceof Error ? error.message : String(error)}`;
            for (const key of new Set(values.flatMap((v) => Object.keys(v as object))))
                if (key !== "then")
                    Object.defineProperty(out, key, {
                        get: () => {
                            throw new Error(clash, { cause: error });
                        },
                    });
        }
    return Object.defineProperty(out, MADE, { value: { values, file } });
}

function mapLists(shape: Shape, path: string): string[] {
    if (shape === 0) return [];
    if (Array.isArray(shape)) {
        const item = (shape as readonly [Shape])[0];
        return item !== 0 && !Array.isArray(item) ? [path, ...mapLists(item, `${path}\\[\\]`)] : [];
    }
    return Object.entries(shape as Readonly<Record<string, Shape>>).flatMap(([key, inner]) =>
        mapLists(inner, `${path ? `${path}\\.` : ""}${key === "*" ? "[^.]+" : key}`)
    );
}

const MAP_LISTS = new RegExp(`(^|\\.)(${mapLists(DEVICE, "").join("|")})$`);

function mergedAt(value: unknown, path: string): unknown {
    const by = madeBy(value);
    if (!by) return value;

    const { values, file } = by;
    if (isOrdered(path)) return [...values];
    if (MAP_LISTS.test(path) || values.some((v) => !isMap(v))) return values.filter((v, i, all) => all.findIndex((o) => same(o, v)) === i);
    if (!Array.isArray(value) && !path) return value;

    try {
        return mergeAll(values, file, path);
    } catch (error) {
        throw new Error(`${file}: merge: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
}

/** Calculates each `merge` in a value again, with the path of the field that contains it. */
export function resolve(value: unknown, path: string): unknown {
    const merged = mergedAt(value, path);
    if (Array.isArray(merged)) merged.forEach((v, i) => (merged[i] = resolve(v, `${path}[]`)));
    else if (isMap(merged))
        for (const [k, v] of Object.entries(merged)) if (v && typeof v === "object") merged[k] = resolve(v, path ? `${path}.${k}` : k);
    return merged;
}

/** The type of two parts after `merge` joins them. */
export type Merge2<A, B> = [A] extends [readonly (infer X)[]]
    ? [B] extends [readonly (infer Y)[]]
        ? readonly (X | Y)[]
        : B
    : [A] extends [object]
      ? [B] extends [object]
          ? {
                [K in keyof A | keyof B]: K extends WrittenKeys<A>
                    ? K extends WrittenKeys<B>
                        ? Merge2<A[K], B[K]>
                        : A[K]
                    : K extends WrittenKeys<B>
                      ? B[K]
                      : (K extends keyof A ? A[K] : never) | (K extends keyof B ? B[K] : never);
            }
          : B
      : B;

export type Merged<T extends readonly unknown[], Acc = {}> = T extends readonly [infer H, ...infer R] ? Merged<R, Merge2<Acc, H>> : Acc;

type Take<T extends readonly unknown[], N extends number, Acc extends unknown[] = []> = Acc["length"] extends N
    ? Acc
    : T extends readonly [infer H, ...infer R]
      ? Take<R, N, [...Acc, H]>
      : Acc;

export type Before<T extends readonly unknown[], I, First = {}> = I extends `${infer N extends number}`
    ? Merged<[First, ...Take<T, N>]>
    : First;

type WrittenKeys<A> = keyof { [K in keyof A as number extends K ? never : string extends K ? never : K]: 0 };

type Keys<B> = keyof B & (string | number);

type OrderedPath =
    | `${string}firewall.filter.${string}.rules`
    | `${string}firewall.nat.${"source" | "destination"}`
    | `${string}switching.acls.${string}`
    | `${string}routing.policies.${string}`
    | `${string}routing.policy_routing`
    | `${string}qos.marking`
    | `${string}firewall.flood_limits`;

type ClashPaths<B, A, Path extends string = ""> = {
    [K in Keys<B>]: K extends WrittenKeys<A>
        ? [B[K]] extends [readonly unknown[]]
            ? `${Path}${K}` extends OrderedPath
                ? `${Path}${K} is a rule list written in two locations`
                : never
            : [B[K]] extends [object]
              ? ClashPaths<B[K], A[K & keyof A], `${Path}${K}.`>
              : [B[K]] extends [A[K & keyof A]]
                ? never
                : [A[K & keyof A]] extends [B[K]]
                  ? never
                  : `${Path}${K} is written two times`
        : never;
}[Keys<B>];

/** The type error for a part `B` that writes the same rule list as `A`, or a different value at one path. */
export type Clash<B, A> = [ClashPaths<B, A>] extends [never] ? unknown : { [P in ClashPaths<B, A>]: true };
