import { expect, test } from "bun:test";
import { CHECKS, DEVICE, NETWORK } from "../../src/config/keys";
import { KeyPaths } from "../key-paths";

const SETTINGS = { ...NETWORK, checks: CHECKS, models: { "*": NETWORK.models.routeros } };

const examples = await KeyPaths.examples();
const held = [
    ...examples.written.flatMap((device) => KeyPaths.held(device, DEVICE)),
    ...examples.settings.flatMap((settings) => KeyPaths.held(settings, SETTINGS)),
];
const written = new Set(held.map(({ path }) => path));
const keys = [...KeyPaths.all(SETTINGS), ...KeyPaths.all(DEVICE)];

test("an example contains each key of the language", () => {
    const unwritten = keys.filter((path) => !written.has(path) && !KeyPaths.experimentalEverywhere(path));

    expect(
        KeyPaths.ratchet(KeyPaths.topmost(unwritten), "examples", "no example contains it. Write it in an example project in examples/.")
    ).toEqual([]);
});

test("no example contains a key that is experimental on all platforms", () => {
    const wrong = Object.keys(KeyPaths.EXPERIMENTAL_EVERYWHERE).flatMap((path) => {
        if (!keys.includes(path)) return [`${path}: not a key. Remove it from KeyPaths.EXPERIMENTAL_EVERYWHERE.`];
        if ([...written].some((one) => one === path || KeyPaths.inside(one, path)))
            return [`${path}: an example contains it, thus a platform has it. Remove it from KeyPaths.EXPERIMENTAL_EVERYWHERE.`];
        return [];
    });

    expect(wrong).toEqual([]);
});
