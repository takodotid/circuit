import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { Mock } from "bun:test";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { StudioServer } from "../../src/studio/server";

type Store = {
    api: (path: string, reachesDevice?: boolean) => Promise<unknown>;
    Saved: { get: (key: string) => unknown; set: (key: string, value: unknown) => boolean };
    showInGraph: (router: Router, layer: string, focus: object) => void;
    paramOf: (route: RouteLocationNormalizedLoaded, name: string) => string;
    queryOf: (route: RouteLocationNormalizedLoaded) => URLSearchParams;
    connect: () => void;
    store: { graphFocus: object; data: unknown; error: string; live: string; beat: boolean };
};

const storeFile = "../../src/studio/app/src/lib/store";
const page = globalThis as { matchMedia?: unknown; EventSource?: unknown };
const matchMediaBefore = page.matchMedia;
const storageBefore = Object.getOwnPropertyDescriptor(page, "localStorage");
const useStorage = (value: object) => Object.defineProperty(page, "localStorage", { configurable: true, value });
let code: Store;

beforeAll(async () => {
    page.matchMedia = () => ({ matches: false });
    code = (await import(storeFile)) as Store;
});
afterAll(() => {
    if (matchMediaBefore) page.matchMedia = matchMediaBefore;
    else delete page.matchMedia;
    if (storageBefore) Object.defineProperty(page, "localStorage", storageBefore);
    else Reflect.deleteProperty(page, "localStorage");
});

test("only a request that connects to a device has the header of Studio", async () => {
    const fetched = spyOn(globalThis, "fetch");
    fetched.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({}));
    await code.api("/api/refs");
    await code.api("/api/read", true);
    expect(fetched.mock.calls.map(([, init]) => init)).toEqual([{}, { method: "POST", headers: { [StudioServer.REQUEST_HEADER]: "1" } }]);
    fetched.mockRestore();
});

test("the page gets each error of the server", async () => {
    const fetched = spyOn(globalThis, "fetch");
    fetched.mockResolvedValueOnce(Response.json({ error: "The project has no device x." }));
    await expect(code.api("/api/history")).rejects.toThrow("The project has no device x.");
    fetched.mockResolvedValueOnce(new Response("", { status: 403 }));
    await expect(code.api("/api/read")).rejects.toThrow("The server sent the status 403.");
    fetched.mockRestore();
});

test("the page runs without the storage of the browser", () => {
    const reject = () => {
        throw new Error("no storage");
    };
    useStorage({ getItem: reject, setItem: reject });
    expect(code.Saved.set("layer", "l2")).toBe(false);
    expect(code.Saved.get("layer")).toBeUndefined();

    const kept = new Map<string, string>();
    useStorage({ getItem: (key: string) => kept.get(key) ?? null, setItem: kept.set.bind(kept) });
    expect(code.Saved.set("layer", "l2")).toBe(true);
    expect(code.Saved.get("layer")).toBe("l2");
});

test("the graph keeps a comparison when a different view opens the graph", () => {
    const pushed: unknown[] = [];
    const router = { push: (to: unknown) => Promise.resolve(pushed.push(to)) } as unknown as Router;
    const comparison = { name: "main", added: [], removed: [], removedNodes: [] };
    code.showInGraph(router, "l1", { comparison });
    code.showInGraph(router, "l2", { vlan: 10 });
    expect(code.store.graphFocus).toEqual({ comparison, vlan: 10 });
    expect(pushed.at(-1)).toEqual({ name: "layer", params: { layer: "l2" } });
});

test("a page reads the parts of its address as text", () => {
    const route = { params: { name: "edge-01", missing: ["a", "b"] }, query: { q: "edge", port: ["1", null, "2"], empty: null } };
    const at = route as unknown as RouteLocationNormalizedLoaded;
    expect(code.paramOf(at, "name")).toBe("edge-01");
    expect(code.paramOf(at, "missing")).toBe("a/b");
    expect(code.paramOf(at, "section")).toBe("");
    expect(code.queryOf(at).toString()).toBe("q=edge&port=1&port=2");
});

describe("the connection of the page to the server", () => {
    const hear = new Map<string, () => unknown>();
    const eventSourceBefore = page.EventSource;
    const addresses: string[] = [];

    beforeAll(() => {
        page.EventSource = function EventSource(address: string) {
            addresses.push(address);
            return { addEventListener: hear.set.bind(hear) };
        };
    });
    afterAll(() => {
        if (eventSourceBefore) page.EventSource = eventSourceBefore;
        else delete page.EventSource;
        Object.assign(code.store, { data: undefined, error: "", live: "connecting", beat: false });
    });

    const answers = async (work: (fetched: Mock<typeof fetch>, timer: Mock<typeof setTimeout>) => Promise<void>) => {
        const fetched = spyOn(globalThis, "fetch");
        const timer = spyOn(globalThis, "setTimeout").mockImplementation((() => 0) as unknown as typeof setTimeout);
        try {
            await work(fetched, timer);
        } finally {
            fetched.mockRestore();
            timer.mockRestore();
        }
    };
    const changed = async () => {
        code.store.beat = false;
        hear.get("message")!();
        while (!code.store.beat) await Bun.sleep(1);
    };

    test("the page shows the data, the state of the connection, and each change", () =>
        answers(async (fetched, timer) => {
            fetched.mockResolvedValueOnce(Response.json({ project: "first" }));
            code.connect();
            expect(addresses).toEqual(["/api/events"]);
            expect(code.store.live).toBe("connecting");
            hear.get("open")!();
            expect(code.store.live).toBe("live");
            while (!code.store.data) await Bun.sleep(1);
            expect(code.store.data).toEqual({ project: "first" });

            fetched.mockResolvedValueOnce(Response.json({ project: "second" }));
            await changed();
            expect(code.store.data).toEqual({ project: "second" });
            (timer.mock.calls.at(-1)![0] as () => void)();
            expect(code.store.beat).toBe(false);

            hear.get("error")!();
            expect(code.store.live).toBe("offline");
        }));

    test("the page keeps the last data and shows the error, until the project is correct again", () =>
        answers(async (fetched) => {
            fetched.mockResolvedValueOnce(Response.json({ error: "edge-01.ts:3: The port is not correct." }));
            await changed();
            expect(code.store.error).toBe("edge-01.ts:3: The port is not correct.");
            expect(code.store.data).toEqual({ project: "second" });

            fetched.mockRejectedValueOnce(new Error("The server does not reply."));
            await changed();
            expect(code.store.error).toBe("The server does not reply.");

            fetched.mockResolvedValueOnce(Response.json({ project: "third" }));
            await changed();
            expect(code.store.error).toBe("");
            expect(code.store.data).toEqual({ project: "third" });
        }));
});
