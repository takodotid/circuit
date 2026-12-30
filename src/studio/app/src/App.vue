<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Format } from "./lib/format";
import { GraphLayer } from "./lib/graph-layer";
import { store } from "./lib/store";
import { fillsWindow, keyOfPage, viewOf } from "./router";
import FieldNote from "./components/FieldNote.vue";

const VIEWS = [
    { id: "graph", label: "Graph", to: "/" },
    { id: "devices", label: "Devices", to: "/devices" },
    { id: "vlans", label: "VLANs", to: "/vlans" },
    { id: "addresses", label: "Addresses", to: "/addresses" },
    { id: "bgp", label: "BGP", to: "/bgp" },
    { id: "cables", label: "Cables", to: "/cables" },
    { id: "tools", label: "Tools", to: "/tools" },
    { id: "compare", label: "Compare", to: "/compare" },
    { id: "secrets", label: "Secrets", to: "/secrets" },
    { id: "problems", label: "Problems", to: "/problems" },
] as const;

const route = useRoute();
const router = useRouter();
const view = computed(() => viewOf(route));

const HINT_OF_LIVE: Record<typeof store.live, string | undefined> = {
    live: "Studio shows each saved file immediately.",
    connecting: undefined,
    offline: "Make sure that circuit studio continues to run.",
};

const errors = computed(() => store.data?.findings.filter((finding) => finding.level === "error").length ?? 0);
const warnings = computed(() => (store.data?.findings.length ?? 0) - errors.value);

const summary = computed(() => [
    { text: Format.count(store.data?.devices.length ?? 0, "device"), state: "neutral" },
    { text: Format.count(errors.value, "error"), state: errors.value ? "error" : "quiet" },
    { text: Format.count(warnings.value, "warning"), state: warnings.value ? "warning" : "quiet" },
]);

const problems = computed(() => (store.data ? store.data.findings.length + GraphLayer.oneSided(store.data).length : 0));

const query = ref("");
let searching: ReturnType<typeof setTimeout> | undefined;
const TYPING_PAUSE_MS = 250;

function search(event: Event): void {
    const text = (event.target as HTMLInputElement).value;
    query.value = text;
    clearTimeout(searching);
    searching = setTimeout(() => {
        if (!text.trim()) return void router.push({ name: "graph" });
        const next = { name: "search", query: { q: text.trim() } };
        void (view.value === "search" ? router.replace(next) : router.push(next));
    }, TYPING_PAUSE_MS);
}

watch(
    () => [view.value, route.query.q] as const,
    ([next, asked]) => {
        if (next !== "search") query.value = "";
        else if (typeof asked === "string" && asked !== query.value.trim()) query.value = asked;
    },
    { immediate: true }
);
</script>

<template>
    <header>
        <RouterLink class="brand" to="/" aria-label="Circuit Studio: go to the graph"
            ><span class="wordmark">Circuit</span><span class="product">Studio</span></RouterLink
        >
        <nav aria-label="Views">
            <RouterLink v-for="item in VIEWS" :key="item.id" :to="item.to" :aria-current="view === item.id ? 'page' : undefined">
                {{ item.label }}<span v-if="item.id === 'problems'" class="count">{{ problems || "" }}</span>
            </RouterLink>
        </nav>
        <input :value="query" type="search" placeholder="Search" aria-label="Search" @input="search" />
        <div class="status-rail" aria-label="Network status">
            <span class="summary">
                <span v-for="item in summary" :key="item.text" :class="['summary-item', item.state]">{{ item.text }}</span>
            </span>
            <span :class="['live', { on: store.live === 'live', beat: store.beat }]" :title="HINT_OF_LIVE[store.live]">{{
                store.live === "live" ? `${store.data?.project ?? ""} · live` : store.live
            }}</span>
        </div>
    </header>

    <pre v-if="store.error" class="banner">{{
        store.data
            ? `Studio cannot read the project, thus it shows the last version without an error. The error is:\n${store.error}`
            : store.error
    }}</pre>

    <main v-if="store.data">
        <RouterView v-slot="{ Component, route: shown }">
            <Transition name="enter" mode="out-in">
                <component :is="Component" v-if="fillsWindow(shown)" :key="keyOfPage(shown)" />
                <div v-else-if="Component" :key="keyOfPage(shown)" class="tables"><component :is="Component" /></div>
            </Transition>
        </RouterView>
    </main>
    <main v-else-if="!store.error" class="tables"><p class="muted">Studio reads the project…</p></main>
    <FieldNote />
</template>
