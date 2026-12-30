<script setup lang="ts">
import { computed } from "vue";
import type { StudioData } from "../../../types";
import { Format } from "../lib/format";
import DataTable from "./DataTable.vue";
import type { Row } from "./DataTable.vue";

const props = defineProps<{ data: StudioData; query: string }>();

const MAX_MATCHES = 200;
const MAX_TEXT_LENGTH = 120;
const MAX_CONFIG_LINES = 3;

function sectionOf(path: readonly string[]): string {
    if (path[0] === "interfaces") return path[1] === "ethernet" ? "ports" : "interfaces";
    const sections = ["switching", "routing", "firewall", "management", "system", "monitoring", "services"];
    return sections.includes(path[0] ?? "") ? path[0]! : "overview";
}

const found = computed<Row[]>(() => {
    const query = props.query.toLowerCase();
    if (!query) return [];

    const rows: Row[] = [];
    const add = (device: string, path: string[], text: string) => {
        if (rows.length >= MAX_MATCHES || !text.toLowerCase().includes(query)) return;
        rows.push({
            cells: [
                { device },
                { link: { name: "device", params: { name: device, section: sectionOf(path) } }, label: path.join(" › ") },
                text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text,
            ],
        });
    };

    const walk = (device: string, path: string[], value: unknown): void => {
        if (rows.length >= MAX_MATCHES || value === undefined || value === null) return;
        if (Format.isSecret(value)) return add(device, path, Format.compact(value));
        if (Array.isArray(value)) return value.forEach((item, index) => walk(device, [...path, String(index + 1)], item));
        if (Format.isObject(value)) {
            for (const [key, inner] of Object.entries(value)) {
                if (path.length) add(device, [...path, key], key);
                walk(device, [...path, key], inner);
            }
            return;
        }
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") add(device, path, String(value));
    };

    for (const device of props.data.devices) walk(device.name, [], device);

    for (const device of props.data.devices) {
        const lines = (props.data.rendered[device.name] ?? "").split("\n").filter((line) => line.toLowerCase().includes(query));
        if (!lines.length || rows.length >= MAX_MATCHES) continue;

        rows.push({
            cells: [
                { device: device.name },
                {
                    link: { name: "device", params: { name: device.name, section: "config" } },
                    label: `config, ${Format.count(lines.length, "line")}`,
                },
                lines
                    .slice(0, MAX_CONFIG_LINES)
                    .map((line) => line.trim())
                    .join(" · ") + (lines.length > MAX_CONFIG_LINES ? " …" : ""),
            ],
        });
    }

    return rows;
});
</script>

<template>
    <h2>Search: {{ query }}</h2>
    <p v-if="!found.length" class="muted">No matches.</p>
    <template v-else>
        <p class="muted">
            {{ found.length >= MAX_MATCHES ? `The first ${MAX_MATCHES} matches.` : Format.count(found.length, "match", "matches") + "." }}
        </p>
        <DataTable :head="['Device', 'Location', 'Text']" :rows="found" csv="search" />
    </template>
</template>
