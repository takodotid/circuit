<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import type { StudioData } from "../../../types";
import { FieldDocs } from "../lib/field-docs";
import { Format } from "../lib/format";
import { showInGraph } from "../lib/store";
import DataTable from "./DataTable.vue";
import type { Row } from "./DataTable.vue";

const props = defineProps<{ data: StudioData }>();
const router = useRouter();

const idsOnCables = computed(() => new Set(props.data.graph.edges.flatMap((edge) => (edge.vlans ?? []).map((vlan) => vlan.id))));

const columns = [
    FieldDocs.column("VLAN", "switching.vlans"),
    FieldDocs.column("ID", "switching.vlans.*.id"),
    FieldDocs.column("Description", "switching.vlans.*.description"),
    "Devices",
    FieldDocs.column("Gateways", "interfaces.vlan_interface"),
    "Ports",
    "",
];

type Entry = { ids: Set<number>; descriptions: Set<string>; devices: string[]; gateways: string[]; ports: string[] };

const rows = computed<Row[]>(() => {
    const byName = new Map<string, Entry>();

    for (const device of props.data.devices) {
        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {})) {
            if (!vlan) continue;
            const entry = byName.get(name) ?? { ids: new Set(), descriptions: new Set(), devices: [], gateways: [], ports: [] };
            entry.ids.add(vlan.id);
            if (vlan.description) entry.descriptions.add(vlan.description);
            entry.devices.push(device.name);
            byName.set(name, entry);
        }

        for (const [holder, settings] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            if (!settings) continue;
            const addresses = Format.compact(settings.addresses);
            byName.get(settings.vlan)?.gateways.push(`${device.name} ${holder}${addresses ? ` ${addresses}` : ""}`);
        }

        const lagsAndPortsWithoutLag = [
            ...Object.values(device.interfaces?.ethernet ?? {}).filter((port) => port && !port.in_lag),
            ...Object.values(device.interfaces?.lag ?? {}),
        ];
        for (const [name, entry] of byName) {
            if (!entry.devices.includes(device.name)) continue;

            const access = lagsAndPortsWithoutLag.filter((carrier) => carrier?.access_vlan === name).length;
            const trunk = lagsAndPortsWithoutLag.filter(
                (carrier) => carrier?.trunk_vlans?.includes(name) || carrier?.native_vlan === name
            ).length;
            const counts = [access ? `${access} access` : "", trunk ? `${trunk} trunk` : ""].filter(Boolean).join(", ");
            if (counts) entry.ports.push(`${device.name}: ${counts}`);
        }
    }

    return [...byName]
        .sort(([, a], [, b]) => Math.min(...a.ids) - Math.min(...b.ids))
        .map(([name, entry]) => ({
            cells: [
                name,
                [...entry.ids].join(", ") + (entry.ids.size > 1 ? " (not the same on all devices)" : ""),
                [...entry.descriptions].join(" / "),
                { devices: entry.devices },
                entry.gateways.join(" · "),
                entry.ports.join(" · "),
                [...entry.ids].some((id) => idsOnCables.value.has(id))
                    ? { action: () => showInGraph(router, "l2", { vlan: Math.min(...entry.ids) }), label: "Show in the graph" }
                    : "",
            ],
        }));
});
</script>

<template>
    <h2>VLANs</h2>
    <DataTable :head="columns" :rows="rows" csv="vlans" />
</template>
