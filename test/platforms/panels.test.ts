import { describe, expect, test } from "bun:test";
import { MODELS, portsOf, speedsOf, spell } from "../../src/config/models";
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

        test(`${model}: the number in the name of each port is the number that the device shows`, () => {
            const numbered = sides.flatMap(({ face }) => Panel.places(face)).filter(({ label }) => /^\d+$/.test(label ?? ""));
            expect(numbered.length).toBeGreaterThan(0);
            expect(numbered.filter(({ port, label }) => port!.split("-")[1] !== label)).toEqual([]);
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
        expect(socketOf("routeros", "CCR2216-1G-12XS-2XQ", "sfp-1").y).toBeGreaterThan(
            socketOf("routeros", "CCR2216-1G-12XS-2XQ", "sfp-2").y
        );
        expect(socketOf("vrp", "CE6855-48S6Q-HI", "sfp-7").y).toBeLessThan(socketOf("vrp", "CE6855-48S6Q-HI", "sfp-8").y);
        expect(socketOf("fortios", "FG-3700D", "sfp-5").y).toBeLessThan(socketOf("fortios", "FG-3700D", "sfp-6").y);
        expect(socketOf("eos", "DCS-7060CX-32S", "qsfp-1").y).toBeLessThan(socketOf("eos", "DCS-7060CX-32S", "qsfp-2").y);
    });

    test("each socket has the number or the word that the real device shows", () => {
        const labelsOf = (platform: string, model: string) => {
            const labels = new Map<string, string[]>();
            const places = Panel.sides(PANELS[platform]![model]!).flatMap(({ face }) => Panel.places(face));
            for (const { port, label } of places) {
                const kind = port!.split("-")[0]!;
                labels.set(kind, [...(labels.get(kind) ?? []), label!]);
            }
            return Object.fromEntries(labels);
        };
        const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => String(first + index));

        expect(labelsOf("junos", "QFX5100-48S-6Q")).toEqual({ sfp: range(0, 47), qsfp: range(48, 53), mgmt: ["C0", "C1"] });
        expect(labelsOf("fortios", "FG-3700D")).toEqual({ mgmt: ["MGMT 1", "MGMT 2"], qsfp: range(1, 4), sfp: range(5, 32) });
        expect(labelsOf("eos", "DCS-7060CX-32S")).toEqual({ sfp: ["33", "34"], qsfp: range(1, 32), mgmt: ["MGMT"] });
        expect(labelsOf("vrp", "CE6855-48S6Q-HI")).toEqual({ sfp: range(1, 48), qsfp: range(1, 6) });
        expect(labelsOf("routeros", "CCR2216-1G-12XS-2XQ")).toEqual({ qsfp: ["1", "2"], sfp: range(1, 12), mgmt: ["MGMT"] });
        expect(labelsOf("routeros", "RB5009UG+S+")).toEqual({ sfp: ["SFP+"], rj45: ["2.5G", ...range(2, 8)] });
    });

    test("a RAX721 has its even ports at the top, and its 25G ports are the ports 25 to 48", () => {
        const at = (port: string) => socketOf("raisecom-ros", "RAX721-C-6C48", port);

        for (const [even, odd] of [
            ["sfp-2", "sfp-1"],
            ["qsfp-2", "qsfp-1"],
            ["sfp-26", "sfp-25"],
        ] as const)
            expect(at(even).y).toBeLessThan(at(odd).y);
        expect(at("sfp-24").x).toBeLessThan(at("qsfp-1").x);
        expect(at("qsfp-6").x).toBeLessThan(at("sfp-25").x);
        expect(spell("raisecom-ros", "RAX721-C-6C48", "sfp-25")).toBe("twenty-fivegige 1/2/1");
    });

    test("the management ports of a QFX5100 are at the rear: em0 is an RJ45 socket, and em1 is an SFP cage", () => {
        expect(socketOf("junos", "QFX5100-48S-6Q", "mgmt-0")).toMatchObject({ side: "Rear", cage: "rj45" });
        expect(socketOf("junos", "QFX5100-48S-6Q", "mgmt-1")).toMatchObject({ side: "Rear", cage: "sfp" });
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

    const spansOf = (platform: string, model: string) =>
        Panel.sides(PANELS[platform]![model]!).flatMap(({ face }) =>
            Panel.spans(face, (port) => speedsOf(platform, model, port)).map((span) => ({ ...span, face }))
        );
    const captionOf = (platform: string, model: string) =>
        spansOf(platform, model).map(({ first, last, speeds }) => `${first} to ${last}: ${speeds.join(" ")}`);

    test("each group of ports with the same type and the same speeds shows all its speeds", () => {
        expect(captionOf("routeros", "CCR2216-1G-12XS-2XQ")).toEqual([
            "qsfp-1 to qsfp-2: 40g 50g 100g",
            "sfp-1 to sfp-12: 1g 2.5g 10g 25g",
            "mgmt-1 to mgmt-1: 10m 100m 1g",
        ]);
        expect(captionOf("raisecom-ros", "RAX721-C-6C48")).toEqual([
            "sfp-1 to sfp-24: 1g 10g",
            "qsfp-1 to qsfp-6: 40g 100g",
            "sfp-25 to sfp-48: 1g 10g 25g",
        ]);
        expect(captionOf("fortios", "FG-3700D")).toContain("sfp-25 to sfp-32: 10g");
    });

    test.each(models.filter(({ panel }) => panel))(
        "$model: each port has speeds, and each group is as wide as its sockets",
        ({ platform, model }) => {
            for (const { first, last, speeds, x, w, face } of spansOf(platform, model)) {
                expect(speeds.length).toBeGreaterThan(0);
                const [kind, from, to] = [first.split("-")[0], Number(first.split("-")[1]), Number(last.split("-")[1])];
                const places = Panel.places(face).filter(
                    (place) => place.port?.startsWith(`${kind}-`) && place.position! >= from && place.position! <= to
                );
                expect(places.every((place) => place.x >= x && place.x + place.w <= x + w)).toBe(true);
                expect(places.some((place) => place.x === x) && places.some((place) => place.x + place.w === x + w)).toBe(true);
            }
        }
    );

    test("the text below a small group of ports uses more lines", () => {
        const span = { first: "sfp-1", last: "sfp-4", speeds: ["1g", "2.5g", "10g", "25g"], x: 0 };
        expect(Panel.caption({ ...span, w: 200 })).toEqual({ names: ["sfp-1 to sfp-4"], speeds: ["1G / 2.5G / 10G / 25G"] });
        expect(Panel.caption({ ...span, w: 44 })).toEqual({ names: ["sfp-1 to", "sfp-4"], speeds: ["1G / 2.5G /", "10G / 25G"] });
        expect(Panel.caption({ ...span, last: "sfp-1", speeds: [], w: 10 })).toEqual({ names: ["sfp-1"], speeds: [] });
    });

    test("the holes of the sockets are one path, and a hole can be smaller than its socket", () => {
        const sockets: Sockets[] = [{ kind: "sfp", label: "{n}", from: 1, to: 2, cage: "sfp", x: 10, w: 14, h: 9, step: 20, rows: [5] }];
        const face: Face = { width: 100, height: 44, color: "#ffffff", sockets, parts: [] };
        expect(Panel.holes(face, 0)).toBe("M10 5h14v9h-14zM30 5h14v9h-14z");
        expect(Panel.holes(face, 0.5)).toBe("M10.5 5.5h13v8h-13zM30.5 5.5h13v8h-13z");
    });

    test("the panel tells which ports have no known socket", () => {
        const sockets: Sockets[] = [{ from: 1, to: 2, cage: "sfp", x: 10, w: 14, h: 9, step: 20, rows: [5] }];
        const face: Face = { width: 100, height: 44, color: "#ffffff", sockets, parts: [] };
        expect(Panel.spans(face, () => [])).toEqual([]);
        expect(Panel.unplaced({ sources: [], front: face }, ["qsfp-1"])).toEqual(["qsfp-1"]);
        expect(Panel.unplaced(PANELS["vrp"]!["CE6855-48S6Q-HI"], ["sfp-1", "sfp-49"])).toEqual(["sfp-49"]);
        expect(Panel.unplaced(undefined, ["virtual-1"])).toEqual(["virtual-1"]);
    });
});
