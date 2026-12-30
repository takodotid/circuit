<script setup lang="ts">
import { computed } from "vue";
import { Colors } from "../../../../src/platforms/colors";
import { Panel } from "../../../../src/platforms/panel";
import type { Face } from "../../../../src/platforms/panel";

const props = defineProps<{ face: Face; lit?: readonly string[] }>();

const look = computed(() => ({ "--print": Colors.textOn(props.face.color), "--cage": Panel.CAGE, "--hole": Panel.HOLE }));
const body = computed(() => Panel.body(props.face));
const parts = computed(() => Panel.parts(props.face));
const places = computed(() => Panel.places(props.face));
</script>

<template>
    <g class="face" :style="look">
        <path v-for="(shape, index) in body" :key="`body ${index}`" :d="shape.path" :fill="shape.color" :transform="shape.transform" />
        <rect class="chassis" :width="face.width" :height="face.height" />
        <rect
            v-for="(part, index) in parts"
            :key="`part ${index}`"
            :class="['part', part.kind]"
            :x="part.x"
            :y="part.y"
            :width="part.w"
            :height="part.h"
            :rx="['led', 'button', 'ground'].includes(part.kind) ? Math.min(part.w, part.h) / 2 : 0"
        />
        <rect
            v-for="(place, index) in places"
            :key="`socket ${index}`"
            class="socket"
            :class="{ lit: place.port && lit?.includes(place.port) }"
            :x="place.x"
            :y="place.y"
            :width="place.w"
            :height="place.h"
        />
    </g>
</template>

<style scoped>
.chassis {
    fill: none;
    stroke: var(--frame, none);
    stroke-width: 1;
}

.part {
    fill: none;
    stroke: var(--print);
    stroke-opacity: 0.6;
    stroke-width: 0.6;
}

.vent {
    fill: var(--hole);
    fill-opacity: 0.6;
    stroke: none;
}

.socket {
    fill: var(--hole);
    stroke: var(--cage);
    stroke-width: 0.8;
    transition: fill 0.25s;
}

.lit {
    fill: var(--circuit-yellow);
    stroke: var(--hole);
}
</style>
