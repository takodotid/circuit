<script setup lang="ts">
import circuit from "../../../../package.json";

const entries = [
    { heading: "Core" },
    { label: "Validate", hint: "check the full project", lit: true },
    { label: "Diff", hint: "show the changes to a device" },
    { label: "Apply", hint: "send the changes to a device" },
    { heading: "Utilities" },
    { label: "Execute", hint: "run read-only commands on a device" },
    { label: "BGP", hint: "show the BGP sessions of a device" },
    { label: "Access console", hint: "open the serial console of a device" },
    { label: "Learn", hint: "add the model of a new device to circuit.ts" },
    { label: "Communities", hint: "print the description of each BGP community" },
    { label: "Addresses", hint: "show used and free address space" },
    { label: "Sync", hint: "update NetBox, LibreNMS, PeeringDB, or Prometheus" },
    { label: "Studio", hint: "open the project in your browser" },
    { label: "Rename", hint: "rename a device in all files of the project" },
    { label: "Format files", hint: "correct the spaces and the line breaks" },
    { heading: "Secrets" },
    { label: "Secrets", hint: "edit the secrets in a text editor" },
    { heading: "Circuit" },
    { label: "Update Circuit" },
    { label: "Uninstall Circuit", hint: "Circuit does not remove your projects" },
    { label: "Exit" },
];

const row = 26;
</script>

<template>
    <figure class="circuit-diagram">
        <svg :viewBox="`0 0 760 ${entries.length * row + 90}`" role="img" aria-labelledby="menu-title">
            <title id="menu-title">The menu of the circuit command has four groups: Core, Utilities, Secrets, and Circuit.</title>
            <rect x="0" y="0" width="760" :height="entries.length * row + 90" class="code-box" />
            <text x="24" y="34" class="code-dim">┌ Circuit {{ circuit.version }}</text>
            <text x="24" y="60" class="code">◆ Select a command.</text>
            <g v-for="(entry, index) in entries" :key="index" :transform="`translate(0, ${index * row + 86})`">
                <text v-if="entry.heading" x="24" y="0" class="code-dim">│ ── {{ entry.heading }} ──</text>
                <template v-else>
                    <text x="24" y="0" :class="entry.lit ? 'code-lit' : 'code'">│ {{ entry.lit ? "●" : "○" }} {{ entry.label }}</text>
                    <text v-if="entry.hint" x="290" y="0" class="code-dim">{{ entry.hint }}</text>
                </template>
            </g>
        </svg>
    </figure>
</template>
