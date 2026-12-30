import { plugin } from "bun";
import { afterAll, expect, test } from "bun:test";
import { createMemoryHistory } from "vue-router";
import type { RouteLocationNormalizedLoaded, Router, RouterHistory } from "vue-router";
import { OldAddress } from "../../src/studio/app/src/lib/old-address";

plugin({
    name: "Studio pages as empty components",
    setup(build) {
        build.onLoad({ filter: /\.vue$/ }, () => ({ contents: "export default {};", loader: "js" }));
    },
});
const page = globalThis as { matchMedia?: unknown };
const hadMatchMedia = "matchMedia" in page;
if (!hadMatchMedia) page.matchMedia = () => ({ matches: false });
afterAll(() => {
    if (!hadMatchMedia) delete page.matchMedia;
});

const routerFile = "../../src/studio/app/src/router";
const { fillsWindow, keyOfPage, studioRouter, viewOf } = (await import(routerFile)) as {
    studioRouter: (history: RouterHistory) => Router;
    viewOf: (route: RouteLocationNormalizedLoaded) => string;
    keyOfPage: (route: RouteLocationNormalizedLoaded) => string;
    fillsWindow: (route: RouteLocationNormalizedLoaded) => boolean;
};

test("the BGP table is at /bgp, and /sessions also opens it", async () => {
    const router = studioRouter(createMemoryHistory());

    await router.push("/bgp");
    expect(viewOf(router.currentRoute.value)).toBe("bgp");

    await router.push("/sessions");
    expect(router.currentRoute.value.path).toBe("/bgp");
});

test("the bookmark #bgp opens the BGP layer of the graph, and #sessions opens the BGP table", async () => {
    const router = studioRouter(createMemoryHistory());

    await router.push(OldAddress.path("#bgp")!);
    expect(router.currentRoute.value.path).toBe("/graph/bgp");
    expect(viewOf(router.currentRoute.value)).toBe("graph");

    await router.push(OldAddress.path("#sessions")!);
    expect(router.currentRoute.value.path).toBe("/bgp");
});

test("the graph and the page of a device fill the window, and a table does not", async () => {
    const router = studioRouter(createMemoryHistory());

    for (const [path, isFull] of [
        ["/", true],
        ["/graph/l2", true],
        ["/devices/edge-01", true],
        ["/devices", false],
    ] as const) {
        await router.push(path);
        expect(fillsWindow(router.currentRoute.value), path).toBe(isFull);
    }
});

test("a different tab of a device is the same page, and a different device is a new page", async () => {
    const router = studioRouter(createMemoryHistory());
    const keyAt = async (path: string) => {
        await router.push(path);
        return keyOfPage(router.currentRoute.value);
    };

    expect(await keyAt("/devices/edge-01/ports")).toBe(await keyAt("/devices/edge-01"));
    expect(await keyAt("/devices/tor-01")).not.toBe(await keyAt("/devices/edge-01"));
    expect(await keyAt("/graph/l2")).toBe(await keyAt("/"));
    expect(viewOf(router.currentRoute.value)).toBe("graph");
});

test("each comparison is a new page, and the pages of the tools have different keys", async () => {
    const router = studioRouter(createMemoryHistory());
    const keyAt = async (path: string) => {
        await router.push(path);
        return keyOfPage(router.currentRoute.value);
    };

    expect(await keyAt("/compare/main")).toBe("compare main");
    expect(await keyAt("/compare/v1")).toBe("compare v1");
    expect(await keyAt("/tools/vlan")).toBe("vlan");
    expect(viewOf(router.currentRoute.value)).toBe("tools");
});

test("a page gets its values from its address", async () => {
    const router = studioRouter(createMemoryHistory());
    const propsAt = async (path: string) => {
        await router.push(path);
        const { matched } = router.currentRoute.value;
        const props = matched[0]!.props["default"] as (route: RouteLocationNormalizedLoaded) => Record<string, unknown>;
        return props(router.currentRoute.value);
    };

    expect(await propsAt("/devices/edge-01")).toMatchObject({ name: "edge-01", section: "overview" });
    expect(await propsAt("/devices/edge-01/ports")).toMatchObject({ name: "edge-01", section: "ports" });
    expect(await propsAt("/search?q=edge+01")).toMatchObject({ query: "edge 01" });
    expect(await propsAt("/search")).toMatchObject({ query: "" });
    expect(Object.keys(await propsAt("/vlans"))).toEqual(["data"]);
});

test("an unknown address shows that there is no page", async () => {
    const router = studioRouter(createMemoryHistory());
    await router.push("/nothing/at/all");

    const page = router.currentRoute.value.matched[0]!.components!["default"] as { render: () => { children: unknown } };
    expect(page.render().children).toBe("There is no page at this address.");
});
