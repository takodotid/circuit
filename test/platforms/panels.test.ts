import { describe, expect, test } from "bun:test";
import { MODELS, portsOf } from "../../src/config/models";
import type { ModelSpec } from "../../src/config/models";
import { Colors } from "../../src/platforms/colors";
import { LOGOS } from "../../src/platforms/logos";
import { Panel } from "../../src/platforms/panel";
import type { Face, Sockets } from "../../src/platforms/panel";
import { PANELS } from "../../src/platforms/panels";

const models = Object.entries(MODELS as Record<string, Record<string, ModelSpec>>).flatMap(([platform, specs]) =>
    Object.entries(specs).map(([model, spec]) => ({ platform, model, spec, panel: PANELS[platform]?.[model] }))
);

const TEXT_CONTRAST = 4.5;
const GRAPHIC_CONTRAST = 3;

const socketOf = (platform: string, model: string, port: string) =>
    Panel.sides(PANELS[platform]![model]!)
        .flatMap(({ name, face }) => Panel.places(face).map((place) => ({ ...place, side: name })))
        .find((place) => place.port === port)!;

describe("the panels of the models", () => {
    test("each model has a panel, but a virtual model has none", () => {
        expect(models.filter(({ spec, panel }) => Boolean(spec.virtual) === Boolean(panel)).map(({ model }) => model)).toEqual([]);

        const known = new Set(models.map(({ platform, model }) => `${platform} ${model}`));
        const drawn = Object.entries(PANELS).flatMap(([platform, panels]) => Object.keys(panels).map((model) => `${platform} ${model}`));
        expect(drawn.filter((name) => !known.has(name))).toEqual([]);
    });

    for (const { platform, model, panel } of models) {
        if (!panel) continue;
        const sides = Panel.sides(panel);

        test(`${model}: a source on the web shows the panel`, () => {
            expect(panel.sources.length).toBeGreaterThan(0);
            for (const source of panel.sources) {
                expect(source).toStartWith("https://");
                expect(URL.canParse(source), source).toBe(true);
            }
        });

        test(`${model}: each port has one socket`, () => {
            const places = sides.flatMap(({ face }) => Panel.places(face));
            const ports = portsOf(platform, model);
            expect(places.map((place) => place.port ?? "a socket without a port").toSorted()).toEqual(ports.toSorted());
        });

        test(`${model}: the text is clear on the chassis, and each socket has a clear edge or a clear hole`, () => {
            for (const { face, name } of sides) {
                const text = Colors.textOn(face.color);
                for (const { color } of [face, ...(face.prints ?? [])]) {
                    expect(color).toMatch(/^#[0-9a-f]{6}$/);
                    expect(Colors.contrast(text, color), `text on the ${name}`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
                    const socket = Math.max(Colors.contrast(Panel.CAGE, color), Colors.contrast(Panel.HOLE, color));
                    expect(socket, `socket on the ${name}`).toBeGreaterThanOrEqual(GRAPHIC_CONTRAST);
                }
            }
        });

        test(`${model}: the logo and all parts are in the chassis, and no part is on top of a different part`, () => {
            for (const { face } of sides) {
                const partsOnPlates = Panel.parts(face).filter((part) => part.kind !== "plate");
                const logo = face.logo && { ...face.logo, h: (face.logo.w * face.logo.image.height) / face.logo.image.width };
                const all = [...Panel.places(face), ...partsOnPlates, ...(logo ? [logo] : [])];
                for (const [index, a] of all.entries()) {
                    expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= face.width && a.y + a.h <= face.height, JSON.stringify(a)).toBe(true);
                    for (const b of all.slice(index + 1)) {
                        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
                        expect(apart, `${JSON.stringify(a)} and ${JSON.stringify(b)}`).toBe(true);
                    }
                }
            }
        });
    }

    test("the first column of a CCR2216 starts at the bottom, and the first column of the other models starts at the top", () => {
        expect(socketOf("routeros", "CCR2216-1G-12XS-2XQ", "25g-1").y).toBeGreaterThan(
            socketOf("routeros", "CCR2216-1G-12XS-2XQ", "25g-2").y
        );
        expect(socketOf("vrp", "CE6855-48S6Q-HI", "10g-7").y).toBeLessThan(socketOf("vrp", "CE6855-48S6Q-HI", "10g-8").y);
        expect(socketOf("fortios", "FG-3700D", "10g-5").y).toBeLessThan(socketOf("fortios", "FG-3700D", "10g-6").y);
        expect(socketOf("eos", "DCS-7060CX-32S", "100g-1").y).toBeLessThan(socketOf("eos", "DCS-7060CX-32S", "100g-2").y);
    });

    test("each socket has the number or the word that the real device shows", () => {
        const labelsOf = (platform: string, model: string) => {
            const labels = new Map<string, string[]>();
            const places = Panel.sides(PANELS[platform]![model]!).flatMap(({ face }) => Panel.places(face));
            for (const { port, label } of places) {
                const speed = port!.split("-")[0]!;
                labels.set(speed, [...(labels.get(speed) ?? []), label!]);
            }
            return Object.fromEntries(labels);
        };
        const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => String(first + index));

        expect(labelsOf("junos", "QFX5100-48S-6Q")).toEqual({ "10g": range(0, 47), "40g": range(48, 53), "1g": ["C0", "C1"] });
        expect(labelsOf("fortios", "FG-3700D")).toEqual({ "1g": ["MGMT 1", "MGMT 2"], "40g": range(1, 4), "10g": range(5, 32) });
        expect(labelsOf("eos", "DCS-7060CX-32S")).toEqual({ "10g": ["33", "34"], "100g": range(1, 32), "1g": ["MGMT"] });
        expect(labelsOf("vrp", "CE6855-48S6Q-HI")).toEqual({ "10g": range(1, 48), "40g": range(1, 6) });
        expect(labelsOf("routeros", "CCR2216-1G-12XS-2XQ")).toEqual({ "100g": ["1", "2"], "25g": range(1, 12), "1g": ["MGMT"] });
        expect(labelsOf("routeros", "RB5009UG+S+")).toEqual({ "10g": ["SFP+"], "2.5g": ["2.5G"], "1g": range(2, 8) });
    });

    test("a RAX721 has its even ports at the top, and its 25G ports have the numbers 25 to 48 at the front", () => {
        const at = (port: string) => socketOf("raisecom-ros", "RAX721-C-6C48", port);

        for (const speed of ["10g", "100g", "25g"]) expect(at(`${speed}-2`).y).toBeLessThan(at(`${speed}-1`).y);
        expect(at("10g-24").x).toBeLessThan(at("100g-1").x);
        expect(at("100g-6").x).toBeLessThan(at("25g-1").x);
        expect(["10g-1", "10g-24", "100g-6", "25g-1", "25g-24"].map((port) => at(port).label)).toEqual(["1", "24", "6", "25", "48"]);
    });

    test("the management ports of a QFX5100 are at the rear: em0 is an RJ45 socket, and em1 is an SFP cage", () => {
        expect(socketOf("junos", "QFX5100-48S-6Q", "1g-0")).toMatchObject({ side: "Rear", cage: "rj45" });
        expect(socketOf("junos", "QFX5100-48S-6Q", "1g-1")).toMatchObject({ side: "Rear", cage: "sfp" });
    });

    test("each side that shows a logo in its source has the logo of its vendor", () => {
        const logos = models.flatMap(({ model, panel }) =>
            (panel ? Panel.sides(panel) : []).map(({ name, face }) => [`${model} ${name}`, face.logo?.image])
        );
        expect(Object.fromEntries(logos)).toEqual({
            "CCR2216-1G-12XS-2XQ Front": LOGOS.mikrotik_before_2022,
            "RB5009UG+S+ Front": undefined,
            "CE6855-48S6Q-HI Front": LOGOS.huawei,
            "RAX721-C-6C48 Front": LOGOS.raisecom,
            "QFX5100-48S-6Q Front": undefined,
            "QFX5100-48S-6Q Rear": LOGOS.juniper,
            "FG-3700D Front": LOGOS.fortinet,
            "DCS-7060CX-32S Front": LOGOS.arista,
        });
    });

    test("a logo keeps the proportions of its image, and the chassis is below the prints and the logo", () => {
        const { front } = PANELS["fortios"]!["FG-3700D"]!;
        const [chassis, print, ...marks] = Panel.body(front);
        const scale = front.logo!.w / LOGOS.fortinet.width;

        expect(chassis).toEqual({ path: `M0 0h${front.width}v${front.height}H0z`, color: front.color });
        expect(print).toEqual(front.prints![0]!);
        expect(marks.map((mark) => mark.path)).toEqual(LOGOS.fortinet.shapes.map((shape) => shape.path));
        expect(marks.map((mark) => mark.color)).toEqual([front.logo!.color, LOGOS.fortinet.shapes[1]!.color!]);
        expect(new Set(marks.map((mark) => mark.transform))).toEqual(
            new Set([`translate(${front.logo!.x} ${front.logo!.y}) scale(${scale})`])
        );
    });

    test("each group of ports with one speed has its first port, its last port, and its width", () => {
        const { front } = PANELS["routeros"]!["CCR2216-1G-12XS-2XQ"]!;
        const spans = Panel.spans(front);
        expect(spans.map(({ speed, first, last }) => [speed, first, last])).toEqual([
            ["100g", "100g-1", "100g-2"],
            ["25g", "25g-1", "25g-12"],
            ["1g", "1g-1", "1g-1"],
        ]);
        for (const { speed, x, w } of spans) {
            const places = Panel.places(front).filter((place) => place.port?.startsWith(`${speed}-`));
            expect(places.every((place) => place.x >= x && place.x + place.w <= x + w)).toBe(true);
            expect(places.some((place) => place.x === x) && places.some((place) => place.x + place.w === x + w)).toBe(true);
        }
    });

    test("the holes of the sockets are one path, and a hole can be smaller than its socket", () => {
        const sockets: Sockets[] = [{ speed: "10g", label: "{n}", from: 1, to: 2, cage: "sfp", x: 10, w: 14, h: 9, step: 20, rows: [5] }];
        const face: Face = { width: 100, height: 44, color: "#ffffff", sockets, parts: [] };
        expect(Panel.holes(face, 0)).toBe("M10 5h14v9h-14zM30 5h14v9h-14z");
        expect(Panel.holes(face, 0.5)).toBe("M10.5 5.5h13v8h-13zM30.5 5.5h13v8h-13z");
    });

    test("the panel tells which ports have no known socket", () => {
        const sockets: Sockets[] = [{ from: 1, to: 2, cage: "sfp", x: 10, w: 14, h: 9, step: 20, rows: [5] }];
        const face: Face = { width: 100, height: 44, color: "#ffffff", sockets, parts: [] };
        expect(Panel.spans(face)).toEqual([]);
        expect(Panel.unplaced({ sources: [], front: face }, ["100g-1"])).toEqual(["100g-1"]);
        expect(Panel.unplaced(PANELS["vrp"]!["CE6855-48S6Q-HI"], ["10g-1", "10g-49"])).toEqual(["10g-49"]);
        expect(Panel.unplaced(undefined, ["virtual-1"])).toEqual(["virtual-1"]);
    });
});
