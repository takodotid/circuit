import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import { MODELS, portsOf, VLANS_WITHOUT_DESCRIPTION } from "../../src/config/models";
import type { Platform as PlatformName } from "../../src/config/models";
import { Utils } from "../../src/core/utils";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import type { Platform } from "../../src/platforms/platform";
import { Fixtures } from "../fixtures";
import { KeyPaths } from "../key-paths";
import type { Held, Step } from "../key-paths";

type ShapeMap = Readonly<Record<string, Shape>>;

/** Keys without an effect, keys without a correct device, and documentation keys that have an effect. */
type PlatformGaps = { silent: string[]; untried: string[]; sent: string[] };

const READ_BY_CIRCUIT: Record<string, string> = {
    site: "the communities and the integrations",
    role: "the NetBox integration",
    connection: "the SSH and console logins",
    "interfaces.*.*.link": "the cable checks and LLDP",
    "interfaces.*.*.exchange": "the PeeringDB integration",
    "switching.vlans.*.untrusted": "the untrusted_vlans check",
    "routing.prefix_sets.*.source": "circuit diff, which gets the prefixes",
};

const WRITTEN_OUT: Record<string, string> = {
    "routing.bgp.*.*.communities": "route policy rules",
    "routing.policies.*[].communities": "route policy rules",
    "routing.policies.*[].accept_requests": "route policy rules",
    "routing.policies.*[].add_tags": "route policy rules",
    "routing.policies.*[].keep_ours": "route policy rules",
    "routing.policies.*[].send_tags": "route policy rules",
    "routing.prefix_sets.*.prefixes.*": "a list of prefixes",
    "firewall.interface_sets": "the interfaces of each set",
    "firewall.**.in_interface_set": "the interfaces of each set",
    "firewall.**.out_interface_set": "the interfaces of each set",
    "qos.marking[].if.in_interface_set": "the interfaces of each set",
    "qos.marking[].if.out_interface_set": "the interfaces of each set",
};

const TAKEN_OUT: Record<string, readonly string[]> = Object.fromEntries(
    VLANS_WITHOUT_DESCRIPTION.map((platform) => [platform, ["switching.vlans.*.description"]])
);

const DOCUMENTATION_ONLY: Partial<Record<PlatformName, Record<string, string>>> = {
    junos: { "services.dhcp_server.*.reservations[].description": "a static binding, `host` in an address pool, has no description" },
    fortios: { "interfaces.bridge.*.description": "a bridge is a forward domain, which is a number on each member" },
    "raisecom-ros": { "services.ntp_server": "the switch answers NTP queries when it has NTP servers" },
};

const MAX_BASE_DEVICES = 4;
const MAX_ENTRIES_OF_EACH_LIST = 3;
const MAX_OTHER_VALUES = 3;
const MAX_DEVICES_FOR_EACH_KEY = 40;

const THROWS = "throws: ";

function matches(path: string, pattern: string): boolean {
    const regex = pattern
        .replace(/[.[\]]/g, "\\$&")
        .replace(/\*\*/g, ".+")
        .replace(/\*/g, "[^.]+");
    return new RegExp(`^${regex}(?=$|\\.|\\[)`).test(path);
}

const skipped = (path: string, platform?: string): boolean =>
    [...Object.keys(READ_BY_CIRCUIT), ...Object.keys(WRITTEN_OUT), ...(TAKEN_OUT[platform ?? ""] ?? [])].some((pattern) =>
        matches(path, pattern)
    );

const at = (value: unknown, steps: readonly Step[]): any => steps.reduce((v: any, step) => v?.[step], value);

const named = (steps: readonly Step[]): string =>
    steps.map((step, i) => (typeof step === "number" ? `[${step}]` : i ? `.${step}` : step)).join("");

function written(device: Device, steps: readonly Step[], value: unknown): Device {
    const copy = structuredClone(device);
    const holder = at(copy, steps.slice(0, -1));
    if (value === undefined) delete holder[steps.at(-1)!];
    else holder[steps.at(-1)!] = structuredClone(value);
    return copy;
}

/** Puts a device on a model of `platform`, and gives its ports the names of that model. */
function moved(device: Device, platform: string): Device {
    const ports = Object.keys(device.interfaces?.ethernet ?? {});
    const models = Object.keys(MODELS[platform as keyof typeof MODELS]);
    const fits = models.find((model) => ports.every((port) => portsOf(platform, model).includes(port)));
    if (fits) return { ...device, platform, model: fits } as Device;

    const model = models.reduce((most, next) => (portsOf(platform, next).length > portsOf(platform, most).length ? next : most));
    const has = portsOf(platform, model);
    const free = has.filter((port) => !ports.includes(port));
    const renamed = new Map(ports.filter((port) => !has.includes(port)).map((port, i) => [port, free[i] ?? port]));
    const json = JSON.stringify(device).replace(/"([^"]*)"/g, (whole, text: string) =>
        renamed.has(text) ? `"${renamed.get(text)}"` : whole
    );
    return { ...(JSON.parse(json) as Device), platform, model } as Device;
}

/** Gives copies of `base` with the key from `source` in each possible position. */
function* grafts(base: Device, source: Device, held: Held): Generator<[Device, Step[]]> {
    function* places(into: any, shape: Shape, i: number, steps: Step[]): Generator<[Step[], number]> {
        const step = held.steps[i]!;
        const last = i === held.steps.length - 1;
        if (typeof step === "number") {
            if (!Array.isArray(into) || last) return;
            for (const [index, item] of into.slice(0, MAX_ENTRIES_OF_EACH_LIST).entries())
                if (item && typeof item === "object") yield* places(item, shape, i + 1, [...steps, index]);
            yield [[...steps, into.length], i + 1];
            return;
        }
        if (!into || typeof into !== "object" || Array.isArray(into)) return;

        const map = shape as ShapeMap;
        const anyName = Object.hasOwn(map, "*");
        const names = anyName && !Object.hasOwn(into, step) ? [...Object.keys(into).slice(0, MAX_ENTRIES_OF_EACH_LIST), step] : [step];
        const inner: Shape = map[anyName ? "*" : step]!;
        const next = at(source, held.steps.slice(0, i + 1));
        for (const name of names) {
            const there = into[name];
            if (!last && there && typeof there === "object" && Array.isArray(there) === Array.isArray(next))
                yield* places(there, Array.isArray(inner) ? (inner as readonly [Shape])[0] : inner, i + 1, [...steps, name]);
            if (name === step) yield [[...steps, name], i + 1];
        }
    }

    for (const [target, from] of places(base, DEVICE, 0, [])) {
        const device = written(base, target, at(source, held.steps.slice(0, from)));
        yield [device, [...target, ...held.steps.slice(from)]];
    }
}

function observe(platform: Platform, device: Device): { render: string; refused: string[] } {
    const attempt = <T>(run: () => T, failed: (message: string) => T): T => {
        try {
            return run();
        } catch (error) {
            return failed(`${THROWS}${error instanceof Error ? error.message : String(error)}`);
        }
    };
    return {
        render: attempt(
            () => platform.render(device),
            (message) => message
        ),
        refused: attempt(
            () => [...platform.unsupported(device), ...(platform.experimental?.(device) ?? [])],
            (message) => [message]
        ),
    };
}

function refused(messages: readonly string[], steps: readonly Step[]): boolean {
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const key = new RegExp(`(^|[ ,])${escape(named(steps))}($|[ ,:])`);
    const holders = steps.map((_, i) => new RegExp(`(^|[ ,])${escape(named(steps.slice(0, i + 1)))}($|[,:]| (?:with|without|on|in|for) )`));
    return messages.some((message) => key.test(message) || holders.some((holder) => holder.test(message)));
}

function valid(device: Device): boolean {
    try {
        return Checks.run([device], undefined).every((finding) => finding.level !== "error");
    } catch {
        return false;
    }
}

function byPath(devices: readonly Device[]): Map<string, { device: Device; held: Held }[]> {
    const found = new Map<string, { device: Device; held: Held }[]>();
    for (const device of devices)
        for (const one of KeyPaths.held(device, DEVICE)) found.set(one.path, [...(found.get(one.path) ?? []), { device, held: one }]);
    return found;
}

const few = <T extends { device: Device }>(found: readonly T[]): T[] =>
    found.filter((one, i) => found.slice(0, i).filter(({ device }) => device === one.device).length < MAX_ENTRIES_OF_EACH_LIST);

function kindOf(path: string): [Shape, string] {
    const keys = path.split(".");
    let shape: Shape = DEVICE;
    for (const key of keys.slice(0, -1)) {
        shape = (shape as ShapeMap)[key.replace(/\[\]$/, "")]!;
        if (key.endsWith("[]")) shape = (shape as readonly [Shape])[0];
    }
    return [shape, keys.at(-1)!];
}

Utils.root = Fixtures.FOLDER;
const devices: Device[] = [...(await KeyPaths.examples(Fixtures.FOLDER)).devices, ...Fixtures.names().map((name) => Fixtures.device(name))];
const paths = KeyPaths.all(DEVICE);
const held = byPath(devices);

const values = new Map<string, unknown[]>();
const kinds = new Map([...held.keys()].map((path) => [path, kindOf(path)]));
for (const [path, [shape, name]] of kinds) {
    const alike = [...kinds].filter(([other, kind]) => other !== path && kind[0] === shape && kind[1] === name).map(([other]) => other);
    const all = [path, ...alike].flatMap((one) => held.get(one)!.map(({ device, held: place }) => at(device, place.steps)));
    values.set(path, [...new Map(all.map((value) => [JSON.stringify(value), value])).values()]);
}

const seen = new Map<string, WeakMap<Device, ReturnType<typeof observe>>>();

/** Tells if a key has an effect, or gives no result when the device cannot show it. */
function reacts(platform: Platform, device: Device, steps: Step[], path: string): boolean | undefined {
    if (!seen.has(platform.name)) seen.set(platform.name, new WeakMap());
    const cache = seen.get(platform.name)!;
    if (!cache.has(device)) cache.set(device, observe(platform, device));
    const before = cache.get(device)!;
    if (refused(before.refused, steps)) return true;

    const value = at(device, steps);
    const others = values
        .get(path)!
        .filter((other) => JSON.stringify(other) !== JSON.stringify(value))
        .slice(0, MAX_OTHER_VALUES);
    if (typeof value === "boolean" && !others.includes(!value)) others.push(!value);
    if (typeof value === "number" && !others.length) others.push(value + 1);

    for (const other of [undefined, ...others]) {
        const after = observe(platform, written(device, steps, other));
        if (after.render !== before.render || JSON.stringify(after.refused) !== JSON.stringify(before.refused)) return true;
    }
    return !before.render.startsWith(THROWS) && valid(device) ? false : undefined;
}

function gapsOf(platform: Platform): PlatformGaps {
    const own = devices.filter((device) => device.platform === platform.name);
    const here = byPath([...own, ...devices.filter((device) => !own.includes(device)).map((device) => moved(device, platform.name))]);
    function* tries(path: string): Generator<[Device, Step[]]> {
        for (const { device, held: one } of few(here.get(path) ?? [])) yield [device, one.steps];
        for (const { device, held: one } of few(held.get(path)!))
            for (const base of own.slice(0, MAX_BASE_DEVICES)) if (device.platform !== platform.name) yield* grafts(base, device, one);
    }

    const handled = new Set<string>();
    const silent: string[] = [];
    const untried: string[] = [];
    for (const path of [...paths].reverse()) {
        if (skipped(path, platform.name) || !held.has(path)) continue;
        if (paths.some((inner) => KeyPaths.inside(inner, path) && handled.has(inner))) {
            handled.add(path);
            continue;
        }

        let result: boolean | undefined;
        for (const [device, steps] of tries(path).take(MAX_DEVICES_FOR_EACH_KEY)) {
            result = reacts(platform, device, steps, path) ?? result;
            if (result) break;
        }
        if (result) handled.add(path);
        else (result === false ? silent : untried).push(path);
    }

    const documented = (path: string) =>
        Object.keys(DOCUMENTATION_ONLY[platform.name as PlatformName] ?? {}).some((pattern) => matches(path, pattern));
    const silentAtTop = KeyPaths.topmost(silent.reverse());
    return {
        silent: silentAtTop.filter((path) => !documented(path)),
        untried: KeyPaths.topmost(untried.reverse()).filter((path) => !silentAtTop.some((outer) => KeyPaths.inside(path, outer))),
        sent: [...handled].filter(documented),
    };
}

for (const platform of Platforms.all()) {
    test(`${platform.name} renders or rejects each key`, () => {
        const found = gapsOf(platform);
        const list = `platforms.${platform.name}`;

        expect([
            ...KeyPaths.ratchet(
                found.silent,
                `${list}.silent`,
                `${platform.name} does not render it and does not reject it. Render it, or write its name in unsupported() in src/platforms/${platform.name}/.`
            ),
            ...KeyPaths.ratchet(
                found.untried,
                `${list}.untried`,
                `no correct device on ${platform.name} has it. Write it in an example on ${platform.name}.`
            ),
            ...found.sent.map(
                (path) =>
                    `${path}: ${platform.name} renders or rejects it. Remove it from DOCUMENTATION_ONLY, and remove the platform from its doc comment in src/config/.`
            ),
        ]).toEqual([]);
    }, 60_000);
}

test("a device contains each key that a platform reads, thus the test can check the key", () => {
    const noExample = KeyPaths.listed("examples");
    const unwritten = paths.filter(
        (path) =>
            !held.has(path) &&
            !skipped(path) &&
            !KeyPaths.experimentalEverywhere(path) &&
            !noExample.some((gap) => gap === path || KeyPaths.inside(path, gap))
    );

    expect(unwritten.map((path) => `${path}: no device has it. Write it in an example project in examples/.`)).toEqual([]);
});

test("the key lists of Circuit contain only keys of the language", () => {
    const patterns = [
        ...Object.keys(READ_BY_CIRCUIT),
        ...Object.keys(WRITTEN_OUT),
        ...Object.values(DOCUMENTATION_ONLY).flatMap((keys) => Object.keys(keys)),
    ];

    expect(patterns.filter((pattern) => !paths.some((path) => matches(path, pattern)))).toEqual([]);
});
