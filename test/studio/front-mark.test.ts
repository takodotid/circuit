import { afterAll, beforeAll, expect, test } from "bun:test";
import { Panel } from "../../src/platforms/panel";
import type { Face } from "../../src/platforms/panel";
import { PANELS } from "../../src/platforms/panels";
import { FrontMark } from "../../src/studio/app/src/lib/front-mark";

type Look = { tag: (node: object, colors: object) => { width: number; height: number; lift: number; image?: string; picked?: string } };

const lookFile = "../../src/studio/app/src/lib/graph-look";
const page = globalThis as { document?: unknown };
const colors = { cobalt: "#0a47b8", yellow: "#f7e445", navy: "#0a1a36", muted: "#49536a", font: "sans-serif", mono: "monospace" };
let look: Look;

beforeAll(async () => {
    page.document = { createElement: () => ({ getContext: () => null }) };
    look = ((await import(lookFile)) as { GraphLook: Look }).GraphLook;
});
afterAll(() => {
    delete page.document;
});

const sockets = (face: Face) => Panel.places(face).length;
const tag = (sub: string) => look.tag({ kind: "device", label: "tor-01", detail: [sub] }, colors);

test("the front of each model has all its sockets, its colors, and its logo", () => {
    for (const [platform, panels] of Object.entries(PANELS)) {
        for (const [model, { front }] of Object.entries(panels)) {
            const svg = FrontMark.of(`${platform} ${model}`)!.svg(0, 0, "#7b86a0");
            const drawn = [...svg.matchAll(/<path d="([^"]+)" fill="([^"]+)"/g)].map(([, path, color]) => [path, color]);
            const body = Panel.body(front).map(({ path, color }) => [path, color]);
            expect(drawn.slice(0, -2)).toEqual(body);
            expect(drawn.slice(-2).map(([path]) => path!.match(/M/g)!.length)).toEqual([sockets(front), sockets(front)]);
        }
    }
});

test("the fronts have one scale, thus a device of three rack units is three times as high", () => {
    const one = FrontMark.of("vrp CE6855-48S6Q-HI")!;
    const three = FrontMark.of("fortios FG-3700D")!;
    expect(three.height / one.height).toBeCloseTo(133 / 43.6);
    expect(FrontMark.of("routeros RB5009UG+S+")!.width).toBeLessThan(one.width);
});

test("a tag is as high as its front makes it, and a virtual machine has only its text", () => {
    const [virtual, one, three] = [tag("routeros CHR"), tag("vrp CE6855-48S6Q-HI"), tag("fortios FG-3700D")];
    expect(virtual.height).toBeLessThan(one.height);
    expect(one.height).toBeLessThan(three.height);
    expect(FrontMark.of("routeros CHR")).toBeUndefined();
    expect(decodeURIComponent(virtual.image!)).not.toContain("<path");
    expect(decodeURIComponent(one.image!)).toContain("<path");
    for (const { height, lift } of [virtual, one, three]) expect(height / 2 + lift).toBe(FrontMark.NAME_Y);
});

test("the sockets of a selected device are yellow with a dark edge", () => {
    const { image, picked } = tag("vrp CE6855-48S6Q-HI");
    expect(decodeURIComponent(image!)).not.toContain(colors.yellow);
    expect(decodeURIComponent(picked!)).toMatch(new RegExp(`fill="${Panel.HOLE}"/><path d="[^"]+" fill="${colors.yellow}"`));
});
