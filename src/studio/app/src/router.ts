import { h } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import type { RouteLocationNormalizedLoaded, RouteRecordRaw, Router, RouterHistory } from "vue-router";
import { store } from "./lib/store";
import AddressesView from "./components/AddressesView.vue";
import CablesView from "./components/CablesView.vue";
import CompareView from "./components/CompareView.vue";
import DeviceView from "./components/DeviceView.vue";
import DevicesView from "./components/DevicesView.vue";
import GraphView from "./components/GraphView.vue";
import ProblemsView from "./components/ProblemsView.vue";
import SearchView from "./components/SearchView.vue";
import SecretsView from "./components/SecretsView.vue";
import SessionsView from "./components/SessionsView.vue";
import ToolsView from "./components/ToolsView.vue";
import VlansView from "./components/VlansView.vue";

type PageMeta = { view?: string; fillsWindow?: boolean };

const data = () => ({ data: store.data });

const tool = (name: string, path: string): RouteRecordRaw => ({
    path,
    name,
    component: ToolsView,
    props: data,
    meta: { view: "tools" } satisfies PageMeta,
});

const routes: RouteRecordRaw[] = [
    { path: "/", name: "graph", component: GraphView, props: data, meta: { fillsWindow: true } satisfies PageMeta },
    {
        path: "/graph/:layer",
        name: "layer",
        component: GraphView,
        props: data,
        meta: { view: "graph", fillsWindow: true } satisfies PageMeta,
    },
    { path: "/devices", name: "devices", component: DevicesView, props: data },
    {
        path: "/devices/:name/:section?",
        name: "device",
        component: DeviceView,
        props: (route) => ({ data: store.data, name: route.params.name, section: route.params.section || "overview" }),
        meta: { view: "devices", fillsWindow: true } satisfies PageMeta,
    },
    { path: "/vlans", name: "vlans", component: VlansView, props: data },
    { path: "/addresses", name: "addresses", component: AddressesView, props: data },
    { path: "/bgp", name: "bgp", component: SessionsView, props: data },
    { path: "/sessions", redirect: { name: "bgp" } },
    { path: "/cables", name: "cables", component: CablesView, props: data },
    { path: "/tools", redirect: { name: "trace" } },
    tool("trace", "/tools/trace/:address?"),
    tool("vlan", "/tools/vlan"),
    tool("firewall", "/tools/firewall"),
    tool("policy", "/tools/policy"),
    { path: "/compare/:ref?", name: "compare", component: CompareView, props: data },
    { path: "/secrets", name: "secrets", component: SecretsView },
    { path: "/problems", name: "problems", component: ProblemsView, props: data },
    {
        path: "/search",
        name: "search",
        component: SearchView,
        props: (route) => ({ data: store.data, query: String(route.query.q ?? "") }),
    },
    {
        path: "/:missing(.*)*",
        name: "missing",
        component: { render: () => h("p", { class: "muted" }, "There is no page at this address.") },
    },
];

export function studioRouter(history: RouterHistory = createWebHistory()): Router {
    return createRouter({ history, routes });
}

export function viewOf(route: RouteLocationNormalizedLoaded): string {
    const { view } = route.meta;
    return typeof view === "string" ? view : String(route.name ?? "");
}

export function fillsWindow(route: RouteLocationNormalizedLoaded): boolean {
    return route.meta.fillsWindow === true;
}

export function keyOfPage(route: RouteLocationNormalizedLoaded): string {
    if (viewOf(route) === "graph") return "graph";
    if (route.name === "device") return `device ${String(route.params.name)}`;
    if (route.name === "compare") return `compare ${String(route.params.ref)}`;
    return String(route.name ?? "");
}
