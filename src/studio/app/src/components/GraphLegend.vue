<script setup lang="ts">
import type { Layer } from "../../../../core/graph";

defineProps<{ layer: Layer; comparing: boolean }>();
</script>

<template>
    <ul class="legend">
        <li>
            <svg width="34" height="12" aria-hidden="true">
                <line x1="2" y1="6" x2="32" y2="6" stroke-width="2" style="stroke: var(--edge)" />
                <circle cx="20" cy="6" r="3" style="fill: var(--accent)" />
            </svg>
            The two ends declare the line.
        </li>
        <li>
            <svg width="34" height="12" aria-hidden="true">
                <line x1="2" y1="6" x2="32" y2="6" stroke-width="3" stroke-dasharray="4 4" style="stroke: var(--warning)" />
            </svg>
            Only one end declares the line.
        </li>
        <template v-if="comparing">
            <li>
                <svg width="34" height="12" aria-hidden="true">
                    <line x1="2" y1="6" x2="32" y2="6" stroke-width="4" style="stroke: var(--ok)" />
                </svg>
                The line is new since the other commit.
            </li>
            <li>
                <svg width="34" height="18" aria-hidden="true">
                    <line x1="2" y1="9" x2="19" y2="9" stroke-width="4" stroke-dasharray="7 3" style="stroke: var(--error)" />
                    <rect
                        x="20"
                        y="3"
                        width="12"
                        height="12"
                        rx="3"
                        fill="none"
                        stroke-width="2"
                        stroke-dasharray="3 2"
                        style="stroke: var(--muted)"
                    />
                </svg>
                The line or the device is only in the other commit.
            </li>
        </template>
        <li>
            <svg width="34" height="18" aria-hidden="true">
                <rect x="2" y="2" width="30" height="14" rx="3" fill="none" stroke-width="3" style="stroke: var(--error)" />
            </svg>
            The device has an error.
        </li>
        <li>
            <svg width="34" height="18" aria-hidden="true">
                <rect
                    x="2"
                    y="2"
                    width="30"
                    height="14"
                    rx="3"
                    fill="none"
                    stroke-width="3"
                    stroke-dasharray="6 3"
                    style="stroke: var(--warning)"
                />
            </svg>
            The device has a warning.
        </li>
        <li v-if="layer === 'l3'">
            <svg width="34" height="18" aria-hidden="true">
                <rect x="2" y="2" width="30" height="14" rx="6" stroke-width="2" style="fill: var(--segment); stroke: var(--yellow-deep)" />
            </svg>
            The prefix has three or more addresses on your devices.
        </li>
        <li>
            <svg width="34" height="18" aria-hidden="true">
                <rect
                    x="2"
                    y="2"
                    width="30"
                    height="14"
                    rx="3"
                    fill="none"
                    stroke-width="2"
                    stroke-dasharray="2 3"
                    style="stroke: var(--edge)"
                />
            </svg>
            The item is external to the network.
        </li>
    </ul>
</template>
