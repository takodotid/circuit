import { reactive } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import type { Comparison } from "./graph-layer";
import type { StudioData } from "../../../types";

export type GraphFocus = {
    comparison?: Comparison;
    vlan?: number;
    path?: string[];
    device?: string;
};

export const store = reactive({
    data: undefined as StudioData | undefined,
    error: "",
    live: "connecting" as "connecting" | "live" | "offline",
    beat: false,
    graphFocus: {} as GraphFocus,
});

export function showInGraph(router: Router, layer: string, focus: GraphFocus): void {
    store.graphFocus = { ...(store.graphFocus.comparison ? { comparison: store.graphFocus.comparison } : {}), ...focus };
    void router.push({ name: "layer", params: { layer } });
}

export function paramOf(route: RouteLocationNormalizedLoaded, name: string): string {
    const value = route.params[name];
    return Array.isArray(value) ? value.join("/") : (value ?? "");
}

export function queryOf(route: RouteLocationNormalizedLoaded): URLSearchParams {
    const pairs = Object.entries(route.query).flatMap(([key, value]) =>
        [value].flat().flatMap((item) => (item === null ? [] : [[key, item]]))
    );
    return new URLSearchParams(pairs);
}

export const still = matchMedia("(prefers-reduced-motion: reduce)");

export class Saved {
    static get<T>(key: string): T | undefined {
        try {
            const value = localStorage.getItem(`circuit-studio:${key}`);
            return value === null ? undefined : (JSON.parse(value) as T);
        } catch {
            return undefined;
        }
    }

    static set(key: string, value: unknown): boolean {
        try {
            localStorage.setItem(`circuit-studio:${key}`, JSON.stringify(value));
            return true;
        } catch {
            return false;
        }
    }
}

export async function api<T>(path: string, reachesDevice = false): Promise<T> {
    const response = await fetch(path, reachesDevice ? { method: "POST", headers: { "x-circuit-studio": "1" } } : {});
    if (!response.ok) throw new Error(`The server sent the status ${response.status}.`);

    const body = (await response.json()) as T | { error: string };
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") throw new Error(body.error);
    return body as T;
}

async function load(): Promise<void> {
    try {
        const body = (await (await fetch("/api/data")).json()) as StudioData | { error: string };
        if ("error" in body) {
            store.error = body.error;
            return;
        }
        store.data = body;
        store.error = "";
    } catch (error) {
        store.error = (error as Error).message;
    }
}

const BEAT_MS = 1200;

async function update(): Promise<void> {
    await load();
    store.beat = true;
    setTimeout(() => (store.beat = false), BEAT_MS);
}

export function connect(): void {
    void load();

    const events = new EventSource("/api/events");
    events.addEventListener("open", () => (store.live = "live"));
    events.addEventListener("error", () => (store.live = "offline"));
    events.addEventListener("message", () => void update());
}
