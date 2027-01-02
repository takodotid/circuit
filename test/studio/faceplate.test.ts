import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { MODELS, portsOf, spell } from "../../src/config/models";
import { Colors } from "../../src/platforms/colors";
import { Panel } from "../../src/platforms/panel";
import { PANELS } from "../../src/platforms/panels";
import { BrowserCode } from "../browser-code";

const FACEPLATE = "src/studio/app/src/components/Faceplate.vue";
const NOTE = "No source shows which socket each of these ports is.";
const page = globalThis as { document?: unknown };
const portRowFile = "../../src/studio/app/src/lib/port-row";
const { PortRow } = (await import(portRowFile)) as { PortRow: { id: (port: string) => string; show: (port: string) => void } };

const draw = (platform: string, model: string, ethernet: object = {}, ports = portsOf(platform, model)) =>
    BrowserCode.render(FACEPLATE, {
        device: { name: "tor-01", platform, model, interfaces: { ethernet } },
        ports,
        portNames: Object.fromEntries(ports.map((port) => [port, spell(platform, model, port)])),
    });

afterEach(() => {
    delete page.document;
});

describe("the drawing of a device", () => {
    const models = Object.entries(MODELS as Record<string, object>).flatMap(([platform, specs]) =>
        Object.keys(specs).map((model) => ({ platform, model, panel: PANELS[platform]?.[model] }))
    );

    for (const { platform, model, panel } of models) {
        test(`${model}: each port is one button`, async () => {
            const drawn = await draw(platform, model);
            const names = drawn.all("button").map((button) => String(button.props["aria-label"]).split(",")[0]!);
            expect(names.toSorted()).toEqual(portsOf(platform, model).toSorted());
        });

        test(`${model}: a port without a known socket is below the drawing, with a note`, async () => {
            const drawn = await draw(platform, model);
            const loose = Panel.unplaced(panel, portsOf(platform, model));
            expect(drawn.all("div", "ports").flatMap((group) => group.all("button"))).toHaveLength(loose.length);
            expect(drawn.content.includes(NOTE)).toBe(Boolean(panel) && loose.length > 0);
        });

        test(`${model}: each side has its real proportions`, async () => {
            const chassis = (await draw(platform, model)).all("div", "chassis");
            const faces = panel ? Panel.sides(panel).map(({ face }) => face) : [];
            expect(chassis.map((side) => side.props["style"])).toEqual(
                faces.map(({ width, height, color }) => ({ aspectRatio: `${width} / ${height}`, "--print": Colors.textOn(color) }))
            );
        });

        test(`${model}: each side has the colors and the logo of the device, with a sentence about the trademark`, async () => {
            const drawn = await draw(platform, model);
            const faces = panel ? Panel.sides(panel).map(({ face }) => face) : [];
            const painted = drawn.all("div", "chassis").map((side) => side.all("path").map(({ props }) => [props["d"], props["fill"]]));
            expect(painted).toEqual(faces.map((face) => Panel.body(face).map(({ path, color }) => [path, color])));
            expect(drawn.content.includes("trademark of its vendor")).toBe(faces.some((face) => face.logo));
        });
    }

    test("a socket shows its label on the device, and a port without a known socket shows the number of its name", async () => {
        const labelOf = async (platform: string, model: string, name: string) => {
            const buttons = (await draw(platform, model)).all("button");
            return buttons.find((button) => String(button.props["title"]).startsWith(`${name},`))!.content;
        };

        expect(await labelOf("junos", "QFX5100-48S-6Q", "10g-0")).toBe("0");
        expect(await labelOf("junos", "QFX5100-48S-6Q", "40g-48")).toBe("48");
        expect(await labelOf("junos", "QFX5100-48S-6Q", "1g-0")).toBe("C0");
        expect(await labelOf("raisecom-ros", "RAX721-C-6C48", "25g-1")).toBe("25");

        const loose = await draw("vrp", "CE6855-48S6Q-HI", {}, ["10g-49"]);
        expect(loose.all("button").map((button) => button.content)).toEqual(["49"]);
        expect(loose.content).toContain(NOTE);
    });

    test("a port shows its use", async () => {
        const model = "CE6855-48S6Q-HI";
        const drawn = await draw("vrp", model, {
            "10g-1": { access_vlan: "sirius", description: "Sirius" },
            "10g-2": { trunk_vlans: ["sirius"], link: { device: "edge-01", port: "25g-1" } },
            "10g-3": { in_lag: "core" },
            "10g-4": { addresses: ["192.0.2.1/31"] },
            "10g-5": {},
        });
        const port = (name: string) => drawn.all("button").find((button) => String(button.props["title"]).startsWith(`${name},`))!;

        expect(port("10g-1").props["title"]).toBe(`10g-1, ${spell("vrp", model, "10g-1")}, access, Sirius`);
        expect(port("10g-2").props["title"]).toBe(`10g-2, ${spell("vrp", model, "10g-2")}, trunk, to edge-01 25g-1`);
        expect(port("10g-2").classes).toContain("linked");
        expect(["10g-1", "10g-2", "10g-3", "10g-4", "10g-5", "10g-6"].map((name) => port(name).classes[2])).toEqual([
            "access",
            "trunk",
            "lag",
            "routed",
            "plain",
            "shut",
        ]);
    });

    test("a click on a port shows its row, and highlights the row", async () => {
        const classes = new Set<string>();
        const scrolled: string[] = [];
        page.document = {
            getElementById: (id: string) => ({
                scrollIntoView: () => scrolled.push(id),
                classList: { add: classes.add.bind(classes), remove: () => {} },
            }),
        };

        const drawn = await draw("vrp", "CE6855-48S6Q-HI");
        drawn.all("button")[6]!.click();

        expect(scrolled).toEqual([PortRow.id("10g-7")]);
        expect([...classes]).toEqual(["flash"]);
    });

    test("the highlight of a row stops after a short time, and a port without a row gives no error", () => {
        const classes = new Set<string>();
        const classList = { add: classes.add.bind(classes), remove: classes.delete.bind(classes) };
        const rows: Record<string, object> = { [PortRow.id("10g-7")]: { scrollIntoView: () => {}, classList } };
        page.document = { getElementById: (id: string) => rows[id] ?? null };
        const timer = spyOn(globalThis, "setTimeout").mockImplementation((() => 0) as unknown as typeof setTimeout);
        try {
            PortRow.show("10g-7");
            PortRow.show("10g-8");
            expect([...classes]).toEqual(["flash"]);
            for (const [end] of timer.mock.calls) (end as () => void)();
            expect([...classes]).toEqual([]);
        } finally {
            timer.mockRestore();
        }
    });
});
