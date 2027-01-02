import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COMING_SOON } from "../docs/.vitepress/theme/home/coming-soon";
import { ProjectMaps } from "../docs/.vitepress/theme/diagrams/project-maps";
import { HomeDrawing } from "../docs/.vitepress/theme/home/home-drawing";
import type { HomeContent } from "../docs/.vitepress/theme/home/home-content";
import { MODELS, portsOf, speedsOf, spell } from "../src/config/models";
import type { Device, StaticRoute } from "../src/model";
import { Platforms } from "../src/platforms";
import { Colors } from "../src/platforms/colors";
import { LOGOS } from "../src/platforms/logos";
import { Panel } from "../src/platforms/panel";
import { PANELS } from "../src/platforms/panels";
import { BrowserCode } from "./browser-code";
import type { Node } from "./browser-code";
import { Fixtures } from "./fixtures";

const root = resolve(import.meta.dir, "..");
const theme = "docs/.vitepress/theme";
const models = Object.entries(PANELS).flatMap(([platform, panels]) =>
    Object.entries(panels).map(([model, panel]) => ({ platform, model, panel }))
);

const paintOf = (drawn: Node) =>
    drawn.all("g", "face").map((face) =>
        face.all("path").map(({ props }) => ({
            path: props["d"],
            color: props["fill"],
            ...(props["transform"] ? { transform: props["transform"] } : {}),
        }))
    );

describe("the panel of a model on its platform page", () => {
    for (const { platform, model, panel } of models) {
        test(`${model}: each socket shows its name in Circuit and its name on the device`, async () => {
            const drawn = await BrowserCode.render(`${theme}/diagrams/DevicePanel.vue`, { platform, model });
            const loose = Panel.unplaced(panel, portsOf(platform, model));
            const placed = portsOf(platform, model).filter((port) => !loose.includes(port));

            expect(
                drawn
                    .all("title")
                    .map((title) => title.content)
                    .toSorted()
            ).toEqual(placed.map((port) => `${port}, ${spell(platform, model, port)}`).toSorted());
            expect(drawn.all("rect", "socket")).toHaveLength(Panel.sides(panel).flatMap(({ face }) => Panel.places(face)).length);
            expect(drawn.content.includes("No source shows which port each socket is")).toBe(placed.length === 0);
        });

        test(`${model}: below the panel are all speeds of the ports`, async () => {
            const drawn = await BrowserCode.render(`${theme}/diagrams/DevicePanel.vue`, { platform, model });
            const shown = drawn.all("text", "speed").flatMap((line) => line.content.split(" / "));
            const speeds = new Set(portsOf(platform, model).flatMap((port) => speedsOf(platform, model, port)));
            expect(new Set(shown.map((speed) => speed.replace(" /", "").trim().toLowerCase()))).toEqual(speeds as Set<string>);
        });

        test(`${model}: the panel has the colors and the logo of the device, and tells who has the trademark`, async () => {
            const drawn = await BrowserCode.render(`${theme}/diagrams/DevicePanel.vue`, { platform, model });
            const sides = Panel.sides(panel).map(({ face }) => face);

            expect(paintOf(drawn)).toEqual(sides.map((face) => Panel.body(face)));
            expect(drawn.content.includes("trademark of its vendor")).toBe(sides.some((face) => face.logo));
            expect(drawn.all("text", "word").map((word) => word.props["fill"])).toEqual(
                sides.flatMap((face) =>
                    Panel.parts(face)
                        .filter((part) => Panel.LABELS[part.kind])
                        .map(() => Colors.textOn(face.color))
                )
            );
        });
    }

    test("each socket shows its label on the device", async () => {
        const drawn = await BrowserCode.render(`${theme}/diagrams/DevicePanel.vue`, { platform: "junos", model: "QFX5100-48S-6Q" });
        const labels = drawn.all("text", "number").map((text) => text.content);
        expect(labels.slice(0, 2)).toEqual(["0", "1"]);
        expect(labels.slice(-3)).toEqual(["53", "C0", "C1"]);
    });

    test.each(models)("the page of $platform shows $model", ({ platform, model }) => {
        const page = readFileSync(join(root, `docs/reference/${platform}.md`), "utf8");
        expect(page).toContain(`<DevicePanel platform="${platform}" model="${model}" />`);
    });

    test("a virtual model has no panel", async () => {
        const drawn = await BrowserCode.render(`${theme}/diagrams/DevicePanel.vue`, { platform: "routeros", model: "CHR" });
        expect(drawn.all("svg")).toEqual([]);
    });
});

describe("the maps of the examples", () => {
    for (const [example, map] of Object.entries(ProjectMaps.ALL)) {
        const files = [...new Bun.Glob("**/*.ts").scanSync(join(root, "examples", example))];

        test(`${example}: each device has the model that its file gives`, () => {
            for (const node of map.nodes) {
                if (node.kind !== "device") continue;
                const file = files.find((path) => path.endsWith(`/${node.id}.ts`) || path === `${node.id}.ts`);
                expect(file, node.id).toBeDefined();
                const text = readFileSync(join(root, "examples", example, file!), "utf8");
                const written = ["platform", "model"].map((key) => new RegExp(`^ {4}${key}: "(.+)",$`, "m").exec(text)?.[1]);
                expect(written, node.id).toEqual([...node.model]);
            }
        });

        test(`${example}: each tag is on the map, and there is a space between the tags`, () => {
            const { width, height } = ProjectMaps.SIZE;
            const SPACE = 4;
            for (const [index, a] of map.nodes.entries()) {
                const left = Math.min(a.x - a.w / 2, width - a.x - a.w / 2);
                const top = Math.min(a.y - a.h / 2, height - a.y - a.h / 2);
                expect(Math.min(left, top), a.id).toBeGreaterThanOrEqual(SPACE);
                for (const b of map.nodes.slice(index + 1)) {
                    const across = Math.abs(a.x - b.x) - (a.w + b.w) / 2;
                    const down = Math.abs(a.y - b.y) - (a.h + b.h) / 2;
                    expect(Math.max(across, down), `${a.id} and ${b.id}`).toBeGreaterThanOrEqual(SPACE);
                }
            }
        });

        test(`${example}: the map shows the front of each device`, async () => {
            const drawn = await BrowserCode.render(`${theme}/diagrams/ProjectMap.vue`, { example });
            const devices = map.nodes.filter((node) => node.kind === "device");
            const fronts = devices.map((node) => PANELS[node.model[0]]![node.model[1]]!.front);
            expect(paintOf(drawn)).toEqual(fronts.map((front) => Panel.body(front)));
            expect(drawn.all("rect", "socket")).toHaveLength(fronts.flatMap((front) => Panel.places(front)).length);
        });
    }
});

describe("the home page", () => {
    test("the first section shows a device at the correct height, and it highlights the changed ports", () => {
        const { w, h } = HomeDrawing.LAYERS.device;
        for (const {
            panel: { front },
            lit,
            name,
        } of HomeDrawing.CHANGES) {
            expect(Math.abs(h - (w * front.height) / front.width), name).toBeLessThan(1);
            const ports = Panel.places(front).map((place) => place.port);
            expect(
                lit.filter((port) => !ports.includes(port)),
                name
            ).toEqual([]);
        }
    });

    test("the highlighted port in the first section is the port that its file and its plan change", () => {
        const open = HomeDrawing.CHANGES.find((change) => change.lit.length)!;
        const [port] = open.lit;
        expect(open.file.some((line) => line.mark === "added" && line.text.includes(`"${port}"`))).toBe(true);
        expect(open.plan.lines[0]!.text).toBe(`interface ${spell("vrp", "CE6855-48S6Q-HI", port!)}`);
    });

    test("the first section shows the front of the changed model", async () => {
        const drawn = await BrowserCode.render(`${theme}/home/HomeOpening.vue`);
        const { panel } = HomeDrawing.CHANGES[0]!;
        expect(drawn.all("rect", "socket")).toHaveLength(Panel.places(panel.front).length);
        expect(paintOf(drawn)).toEqual([Panel.body(panel.front)]);
    });

    test("the slab of the device has the colors of the model, and its text is clear", async () => {
        const drawn = await BrowserCode.render(`${theme}/home/HomeOpening.vue`);
        const slab = drawn.all("g", "device")[0]!;
        const fills = ["top", "front", "side"].map((face) => (slab.all("rect", face)[0]!.props["style"] as { fill: string }).fill);
        const { top, front, side } = HomeDrawing.metal(HomeDrawing.CHANGES[0]!.panel);
        expect(fills).toEqual([top, front, side]);

        for (const { panel, name } of HomeDrawing.CHANGES) {
            const metal = HomeDrawing.metal(panel);
            expect(metal.front, name).toBe(panel.front.color);
            expect(Colors.contrast(metal.print, metal.top), name).toBeGreaterThanOrEqual(4.5);
            expect(Colors.contrast(Colors.WHITE, metal.side), name).toBeGreaterThan(Colors.contrast(Colors.WHITE, metal.top));
        }
    });

    test("the opening shows the logo of each vendor", async () => {
        const drawn = await BrowserCode.render(`${theme}/home/HomeOpening.vue`);
        const shown = drawn.all("svg", "logo").map((logo) => ({
            box: logo.props["viewBox"],
            paths: logo.all("path").map((path) => path.props["d"]),
        }));
        const { mikrotik, huawei, raisecom, juniper, fortinet, arista, cisco } = LOGOS;
        expect(shown).toEqual(
            [mikrotik, huawei, raisecom, juniper, fortinet, arista, cisco].map(({ width, height, shapes }) => ({
                box: `0 0 ${width} ${height}`,
                paths: shapes.map((shape) => shape.path),
            }))
        );
    });

    test("the opening shows a label on the logo of each platform that is not ready", async () => {
        const drawn = await BrowserCode.render(`${theme}/home/HomeOpening.vue`);
        const labelled = drawn
            .all("span", "soon")
            .map((vendor) => [vendor.all("title")[0]!.content, vendor.all("span", "tag")[0]!.content]);
        expect(labelled).toEqual(COMING_SOON.map(({ name }) => [name, "Coming soon"]));
    });

    test("the rack shows the front of each model that has a panel", async () => {
        const fronts = [...models, ...COMING_SOON].map(({ panel }) => panel.front);
        const drawn = await BrowserCode.render(`${theme}/home/HomeRuns.vue`);
        const heights = drawn.all("rect", "chassis").map((front) => Number(front.props["height"]));
        expect(heights.toSorted((a, b) => a - b)).toEqual(fronts.map((front) => front.height).toSorted((a, b) => a - b));
        expect(paintOf(drawn)).toEqual(expect.arrayContaining(fronts.map((front) => Panel.body(front))));
    });

    test("the page highlights a port on the router when its line is in the file again", async () => {
        const drawn = await BrowserCode.render(`${theme}/home/HomeWhy.vue`);
        expect(drawn.all("rect", "lit")).toHaveLength(1);
        drawn
            .all("button")
            .find((button) => button.content.includes("sfp-2"))!
            .click();
        await Bun.sleep(0);
        expect(drawn.all("rect", "lit")).toHaveLength(2);
    });
});

describe("the text of the home page", () => {
    type Content = typeof HomeContent;
    type Edit = (device: Device) => unknown;

    const content = async () => (await BrowserCode.load(`${theme}/home/home-content.ts`))["HomeContent"] as Content;

    const planOf = (device: Device, before: Edit, after: Edit) => {
        const [old, changed] = [structuredClone(device), structuredClone(device)];
        before(old);
        after(changed);
        const adapter = Platforms.get(device.platform);
        const { steps } = adapter.plan(adapter.render(changed), adapter.render(old), { secrets: false, rollback: 10 });
        return {
            counts: `${steps.reduce((count, step) => count + step.send.length, 0)} command(s) in ${steps.length} step(s)`,
            lines: steps.flatMap((step) => [step.title, ...step.show]),
        };
    };

    const asOnThePage = (change: string) => {
        const { device, plan } = HomeDrawing.CHANGES.find((entry) => entry.name === change)!;
        return { counts: plan.title.replace(`${device}: `, ""), lines: plan.lines.map((line) => line.text) };
    };

    const addSirius: Edit = (device) => void (device.switching!.vlans!["sirius"] = { id: 1012 });
    const openPort: Edit = (device) => {
        addSirius(device);
        device.interfaces!.ethernet!["sfp-7"] = { description: "Sirius", access_vlan: "sirius" };
    };
    const closePort: Edit = (device) => {
        addSirius(device);
        delete device.interfaces!.ethernet!["sfp-7"];
    };

    test("the plan that adds a VLAN is the plan of the RouterOS adapter", async () => {
        const { router } = await Fixtures.example("single-site");
        const plan = planOf(
            router!,
            () => {},
            (device) => {
                addSirius(device);
                device.interfaces!.vlan_interface!["sirius"] = { vlan: "sirius", addresses: ["198.51.100.169/29"] };
            }
        );
        expect(asOnThePage("Add a VLAN")).toEqual(plan);
    });

    test("the plan that enables a port is the plan of the VRP adapter, in the drawing and in the terminal", async () => {
        const { switch: tor } = await Fixtures.example("single-site");
        const plan = planOf(tor!, closePort, openPort);
        const { STEPS } = await content();
        const terminal = STEPS.find((step) => step.command === "circuit apply tor-b1")!.output.map((line) => line.text.trim());

        expect(asOnThePage("Enable a port")).toEqual(plan);
        expect(terminal).toEqual([`tor-b1: ${plan.counts}`, ...plan.lines]);
    });

    test("the plan that removes a route is the plan of the Junos adapter", async () => {
        const { "core-01": core } = await Fixtures.example("backbone");
        const kept: StaticRoute = { prefix: "0.0.0.0/0", next_hop: "10.0.0.254" };
        const removed: StaticRoute = { prefix: "10.9.0.0/16", next_hop: "10.0.0.9" };
        const plan = planOf(
            core!,
            (device) => void (device.routing!.static_routes = [kept, removed]),
            (device) => void (device.routing!.static_routes = [kept])
        );
        expect(asOnThePage("Remove a route")).toEqual(plan);
    });

    test("each command for a removed line of the file is a command of the RouterOS adapter", async () => {
        const { router } = await Fixtures.example("single-site");
        const port: Edit = (device) => void (device.interfaces!.ethernet!["sfp-2"] = { description: "Sirius" });
        const user: Edit = (device) => void (device.system!.users!["noc"] = { role: "read-only", password: { secret: "NOC" } });
        const ntp: Edit = (device) => delete device.services!.ntp_server;
        const [offPort, offUser, offNtp] = [
            planOf(router!, port, () => {}),
            planOf(router!, user, () => {}),
            planOf(router!, () => {}, ntp),
        ].map((plan) => plan.lines[1]!);

        const drawn = await BrowserCode.render(`${theme}/home/HomeWhy.vue`);
        for (const line of ["noc:", "ntp_server"])
            drawn
                .all("button")
                .find((button) => button.content.includes(line))!
                .click();
        await Bun.sleep(0);
        const commands = drawn.all("li", "out").flatMap((row) => row.all("code").map((code) => code.content));
        expect(commands.filter((command) => /^[-~]/.test(command))).toEqual([offPort!, offUser!, offNtp!]);
    });

    test("the terminal shows the messages that Circuit prints", async () => {
        const { STEPS } = await content();
        const source = readFileSync(join(root, "src/cli/project-commands.ts"), "utf8");
        const shown = STEPS.flatMap((step) => step.output).map((line) => line.text);
        const printed = [
            ["✔ 5 device(s), no errors.", "`${this.devices.length} device(s), no errors.`"],
            ["◆ Send these changes to tor-b1?", "`Send these changes to ${device.name}?`"],
            ["✔ Circuit applied the changes to tor-b1.", "`Circuit applied the changes to ${device.name}.`"],
        ] as const;
        for (const [text, template] of printed) {
            expect(shown).toContain(text);
            expect(source).toContain(template);
        }
    });

    test("the reference has a test for each model that the rack shows", async () => {
        const { PLATFORMS } = await content();
        const rows = readFileSync(join(root, "docs/reference/platforms.md"), "utf8").split("\n");

        expect(PLATFORMS.map((entry) => entry.platform).toSorted()).toEqual(Object.keys(MODELS).toSorted());
        for (const { platform, models: listed } of PLATFORMS) {
            const tested = rows.find((row) => row.startsWith(`| \`${platform}\``))?.split("|")[4];
            for (const model of listed) expect(tested, platform).toContain(model);
        }
    });

    test("the logo of each user has the size of its image", async () => {
        const { USERS } = await content();
        const PNG_WIDTH_AT = 16;
        const PNG_HEIGHT_AT = 20;
        for (const { logo, width, height } of USERS) {
            const image = readFileSync(join(root, "docs/public", logo));
            expect([image.readUInt32BE(PNG_WIDTH_AT), image.readUInt32BE(PNG_HEIGHT_AT)], logo).toEqual([width, height]);
        }
    });

    test("each level of the Academy shows more lessons than the level before it", async () => {
        const { LEVELS } = await content();
        const counts = LEVELS.map((level) => level.first.length);
        expect(counts).toEqual([...new Set(counts)].toSorted((a, b) => a - b));
    });

    test("each rule of the shared styles applies only to the home page", () => {
        const styles = readFileSync(join(root, theme, "home/home.css"), "utf8");
        const selectors = [...styles.matchAll(/^ *([^\s@}][^{};]*) \{$/gm)].map((match) => match[1]!);
        expect(selectors.length).toBeGreaterThan(0);
        expect(selectors.filter((selector) => !/^(\.dark )?\.home\b|^(from|to)$/.test(selector))).toEqual([]);
    });
});

describe("the parts of the home page in a browser", () => {
    const replaced = new Map<string, PropertyDescriptor | undefined>();
    const replace = (name: string, value: unknown) => {
        if (!replaced.has(name)) replaced.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    };

    afterEach(() => {
        for (const [name, before] of replaced) {
            if (before) Object.defineProperty(globalThis, name, before);
            else Reflect.deleteProperty(globalThis, name);
        }
        replaced.clear();
    });

    const part = (top: number) => {
        const classes = new Set<string>();
        const classList = {
            add: (name: string) => void classes.add(name),
            replace: (before: string, after: string) => {
                if (classes.delete(before)) classes.add(after);
            },
        };
        return { classes, classList, getBoundingClientRect: () => ({ top }) };
    };

    const open = async (parts: ReturnType<typeof part>[], reducedMotion: boolean) => {
        const observed = new Set<unknown>();
        let scrolled: (entries: { isIntersecting: boolean; target: unknown }[]) => void = () => {};
        replace("matchMedia", () => ({ matches: reducedMotion }));
        replace("window", { innerHeight: 900 });
        replace("IntersectionObserver", function (callback: typeof scrolled) {
            scrolled = callback;
            return {
                observe: (target: unknown) => observed.add(target),
                unobserve: (target: unknown) => observed.delete(target),
                disconnect: () => observed.clear(),
            };
        });
        const { Reveal } = (await BrowserCode.load(`${theme}/home/reveal.ts`)) as { Reveal: { onScroll(page: object): () => void } };
        const stop = Reveal.onScroll({ querySelectorAll: () => parts });
        return { observed, stop, scrollTo: (target: unknown) => scrolled([{ isIntersecting: true, target }]) };
    };

    test("a part below the window comes into view one time, and a part in the first view does not move", async () => {
        const [first, second, third] = [part(100), part(1200), part(2400)];
        const page = await open([first, second, third], false);
        expect([first, second, third].map(({ classes }) => [...classes])).toEqual([[], ["waiting"], ["waiting"]]);

        page.scrollTo(second);
        expect([...second.classes]).toEqual(["shown"]);
        expect([...page.observed]).toEqual([third]);

        page.stop();
        expect(page.observed.size).toBe(0);
    });

    test("if the reader set reduced-motion, all parts are in view immediately", async () => {
        const below = part(1200);
        expect((await open([below], true)).observed.size).toBe(0);
        expect(below.classes.size).toBe(0);
    });

    test("a click copies the command, and each button with the same command shows it", async () => {
        const written: string[] = [];
        replace("navigator", { clipboard: { writeText: async (text: string) => void written.push(text) } });
        const command = "brew install takodotid/tap/circuit";
        const [clicked, same, different] = await Promise.all(
            [command, command, "circuit new"].map((text) => BrowserCode.render(`${theme}/home/CommandCopy.vue`, { command: text }))
        );

        clicked!.all("button")[0]!.click();
        await Bun.sleep(0);
        expect(written).toEqual([command]);
        expect([clicked, same, different].map((page) => page!.all("span", "copied")[0]!.content)).toEqual(["Copied", "Copied", ""]);
    });

    test("the install command is the command for the system of the reader", async () => {
        replace("navigator", { platform: "Win32", userAgent: "" });
        const page = await BrowserCode.render(`${theme}/home/HomeClose.vue`);
        await Bun.sleep(0);
        expect(page.all("button", "command")[0]!.content).toContain("install.ps1");
    });
});
