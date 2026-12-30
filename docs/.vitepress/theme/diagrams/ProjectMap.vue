<script setup lang="ts">
import { computed } from "vue";
import PanelFace from "./PanelFace.vue";
import { ProjectMaps } from "./project-maps";
import type { Example } from "./project-maps";

const props = defineProps<{ example: Example }>();

const { SIZE } = ProjectMaps;
const map = computed(() => ProjectMaps.ALL[props.example]);
const label = computed(() => `Map: ${map.value.cables.map((cable) => cable.id.replace(">", " to ")).join(", ")}.`);
</script>

<template>
    <svg class="map" :viewBox="`0 0 ${SIZE.width} ${SIZE.height}`" role="img" :aria-label="label">
        <line v-for="cable in map.cables" :key="cable.id" class="cable" :x1="cable.x1" :y1="cable.y1" :x2="cable.x2" :y2="cable.y2" />
        <g
            v-for="node in map.nodes"
            :key="node.id"
            :class="node.kind"
            :transform="`translate(${node.x - node.w / 2} ${node.y - node.h / 2})`"
        >
            <rect class="tag" :width="node.w" :height="node.h" :rx="node.kind === 'vlan' ? 14 : 8" />
            <g v-if="'front' in node" :transform="node.front.transform">
                <PanelFace :face="node.front.face" />
            </g>
            <text
                :x="node.kind === 'device' ? 10 : node.w / 2"
                :y="node.kind === 'device' ? 20 : node.h / 2 + 5.5"
                :text-anchor="node.kind === 'device' ? 'start' : 'middle'"
            >
                {{ node.id }}
            </text>
        </g>
    </svg>
</template>

<style scoped>
.map {
    --frame: var(--circuit-ink);

    display: block;
    width: 100%;
    height: auto;
    background: radial-gradient(circle, var(--circuit-line) 1.4px, transparent 1.6px) 0 0 / 24px 24px var(--circuit-mist);
}

.cable {
    stroke: #7b86a0;
    stroke-width: 2;
    transition: stroke 0.25s;
}

.tag {
    fill: var(--circuit-paper);
    stroke: var(--circuit-ink);
    stroke-width: 2;
}

.outside .tag {
    stroke: var(--circuit-soft);
    stroke-dasharray: 2 4;
}

.vlan .tag {
    fill: color-mix(in srgb, var(--circuit-yellow) 28%, var(--circuit-paper));
    stroke: var(--circuit-yellow-deep);
}

.map text {
    fill: var(--circuit-ink);
    font: 700 17px var(--circuit-font);
}

.outside text {
    fill: var(--circuit-soft);
    font-size: 15px;
    font-weight: 600;
}

.vlan text {
    font: 15px var(--circuit-mono);
}
</style>
