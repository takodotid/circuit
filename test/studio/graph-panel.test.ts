import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { BrowserCode } from "../browser-code";
import type { ShownEdge, ShownNode } from "../../src/studio/app/src/lib/graph-layer";

const page = globalThis as { matchMedia?: unknown };
const hadMatchMedia = "matchMedia" in page;
if (!hadMatchMedia) page.matchMedia = () => ({ matches: false });
const missingRouterWarnings = spyOn(console, "warn").mockImplementation(() => {});
afterAll(() => {
    missingRouterWarnings.mockRestore();
    if (!hadMatchMedia) delete page.matchMedia;
});

const node = (id: string, more: object = {}): ShownNode => ({ id: `device:${id}`, kind: "device", label: id, detail: [], ...more });
const line = (more: object = {}): ShownEdge => ({
    layer: "l2",
    from: "device:edge-01",
    to: "device:tor-01",
    label: "1 to 2",
    detail: [],
    id: "line",
    keys: ["line"],
    ...more,
});
const vlan = (id: number) => ({ name: `vlan-${id}`, id, untagged: false });

const draw = (props: object = {}) =>
    BrowserCode.render("src/studio/app/src/components/GraphPanel.vue", {
        data: {
            findings: [
                { level: "warning", device: "tor-01", message: "The port has no description." },
                { level: "error", device: "tor-01", message: "The address occurs two times." },
                { level: "error", device: "edge-01", message: "The AS is missing." },
            ],
        },
        layer: "l2",
        shown: { nodes: [node("edge-01"), node("tor-01")], edges: [line()] },
        selected: {},
        ...props,
    });

describe("the panel next to the graph", () => {
    test("a device shows its lines, and its errors before its warnings", async () => {
        const drawn = await draw({ selected: { node: node("tor-01") } });
        const items = drawn.all("li").map((item) => item.content);

        expect(items).toHaveLength(3);
        expect(items[0]).toContain("The address occurs two times.");
        expect(items[1]).toContain("The port has no description.");
        expect(items[2]).toMatch(/1 to 2\s*with edge-01/);
    });

    test("a click on a line of a device selects the line", async () => {
        const selected: unknown[] = [];
        const drawn = await draw({ selected: { node: node("tor-01") }, onSelect: (next: unknown) => selected.push(next) });
        drawn.all("button", "link")[0]!.click();

        expect(selected).toEqual([{ edge: "line" }]);
    });

    test("the cable layer shows the number of ports without a link, and a device shows their names", async () => {
        const ethernet = { "sfp-1": {}, "sfp-2": {}, "sfp-3": { link: { outside: "Example ISP" } } };
        const data = { findings: [], devices: [{ name: "edge-01", interfaces: { ethernet } }] };
        const all = await draw({ data, layer: "l1" });
        expect(
            all
                .all("p")
                .map((item) => item.content)
                .join(" ")
        ).toMatch(/2 ports in the config without a\s*link/);

        const one = await draw({ data, layer: "l1", selected: { node: node("edge-01") } });
        expect(one.all("p").map((item) => item.content)).toContain("sfp-1, sfp-2");
    });

    test("a device without a line shows that it has none", async () => {
        const drawn = await draw({ selected: { node: node("tor-01") }, shown: { nodes: [node("tor-01")], edges: [] } });
        expect(drawn.all("p", "muted").map((text) => text.content)).toEqual(["None."]);
    });

    test("a line shows that only one end declares it", async () => {
        const selected = (more: object) => draw({ selected: { edge: line(more) } });
        expect((await selected({ oneSided: true })).content).toContain("Only one end declares the line.");
        expect((await selected({})).content).not.toContain("Only one end declares the line.");
    });

    test("a click on a VLAN highlights the VLAN, and a second click stops the highlight", async () => {
        const drawn = await draw({ selected: { edge: line({ vlans: [vlan(10)] }) } });
        const chip = () => drawn.all("div", "chips")[0]!.all("button")[0]!;
        const { nextTick } = await import("vue");

        chip().click();
        await nextTick();
        expect(chip().props["aria-pressed"]).toBe(true);

        chip().click();
        await nextTick();
        expect(chip().props["aria-pressed"]).toBe(false);
    });
});
