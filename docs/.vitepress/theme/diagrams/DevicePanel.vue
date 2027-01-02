<script setup lang="ts">
import { computed } from "vue";
import { speedsOf, spell } from "../../../../src/config/models";
import { Colors } from "../../../../src/platforms/colors";
import { Panel } from "../../../../src/platforms/panel";
import { PANELS } from "../../../../src/platforms/panels";
import PanelFace from "./PanelFace.vue";

const props = defineProps<{ platform: string; model: string }>();

const RACK_WIDTH = 443;
const FIRST_LINE = 8;
const LINE_HEIGHT = 7.5;
const LONGEST_NUMBER = 2;

const panel = computed(() => PANELS[props.platform]?.[props.model]);

const sides = computed(() =>
    (panel.value ? Panel.sides(panel.value) : []).map(({ name, face }) => {
        const spans = Panel.spans(face, (port) => speedsOf(props.platform, props.model, port)).map((span) => {
            const range = span.first === span.last ? span.first : `${span.first} to ${span.last}`;
            const { names, speeds } = Panel.caption(span);
            return {
                ...span,
                range,
                lines: [...names.map((text) => ({ text, kind: "name" })), ...speeds.map((text) => ({ text, kind: "speed" }))],
            };
        });
        const lines = Math.max(0, ...spans.map((span) => span.lines.length));
        return {
            name,
            face,
            print: Colors.textOn(face.color),
            spans,
            height: face.height + (lines ? FIRST_LINE + lines * LINE_HEIGHT : 0),
            numbers: Panel.places(face).filter((place) => place.port),
            words: Panel.parts(face).flatMap((part) => (Panel.LABELS[part.kind] ? [{ ...part, text: Panel.LABELS[part.kind] }] : [])),
            label: `${name} of the ${props.model}${spans.length ? `: ${spans.map((span) => span.range).join(", ")}` : ""}`,
        };
    })
);

const marked = computed(() => sides.value.some((side) => side.face.logo));
const numbered = computed(() => sides.value.some((side) => side.numbers.length));
</script>

<template>
    <figure v-if="panel" class="device-panel">
        <div v-for="side in sides" :key="side.name" class="scroll" tabindex="0" role="group" :aria-label="side.label">
            <p>{{ side.name }} of the {{ model }}</p>
            <svg
                :viewBox="`-1 -1 ${side.face.width + 2} ${side.height + 2}`"
                :style="{ '--width': side.face.width, width: `${(side.face.width / RACK_WIDTH) * 100}%` }"
                role="img"
                :aria-label="side.label"
            >
                <PanelFace :face="side.face" />
                <text
                    v-for="(word, index) in side.words"
                    :key="index"
                    class="word"
                    :fill="side.print"
                    :x="word.x + word.w / 2"
                    :y="word.y + word.h / 2"
                >
                    {{ word.text }}
                </text>
                <g v-for="place in side.numbers" :key="place.port">
                    <title>{{ place.port }}, {{ spell(platform, model, place.port!) }}</title>
                    <rect class="hit" :x="place.x" :y="place.y" :width="place.w" :height="place.h" />
                    <text
                        :class="['number', { long: place.label!.length > LONGEST_NUMBER }]"
                        :x="place.x + place.w / 2"
                        :y="place.y + place.h / 2"
                    >
                        {{ place.label }}
                    </text>
                </g>
                <g v-for="span in side.spans" :key="span.first">
                    <path class="span" :d="`M${span.x} ${side.face.height + 3}h${span.w}`" />
                    <text
                        v-for="(line, index) in span.lines"
                        :key="index"
                        :class="['caption', line.kind]"
                        :x="span.x + span.w / 2"
                        :y="side.face.height + FIRST_LINE + index * LINE_HEIGHT"
                    >
                        {{ line.text }}
                    </text>
                </g>
            </svg>
        </div>
        <figcaption v-if="numbered">
            The drawing is to scale. The number in a socket is the number on the real device. Below the drawing are the names in Circuit and
            all speeds of the ports. Point to a socket to see the two names of its port.
        </figcaption>
        <figcaption v-else>
            The drawing is to scale. No source shows which port each socket is. Thus the sockets have no numbers.
        </figcaption>
        <figcaption v-if="marked">The logo is a trademark of its vendor. The vendor does not sponsor or endorse Circuit.</figcaption>
    </figure>
</template>

<style scoped>
.device-panel {
    --frame: var(--circuit-ink);

    margin: 20px 0;
}

.scroll {
    overflow-x: auto;
}

.scroll + .scroll {
    margin-top: 14px;
}

.vp-doc .scroll p {
    position: sticky;
    left: 0;
    margin: 0 0 6px;
    color: var(--circuit-soft);
    font-size: 14px;
    line-height: 1.4;
}

svg {
    display: block;
    min-width: calc(var(--width) * 1.45px);
    height: auto;
}

text {
    font: 600 6.4px var(--circuit-font);
    text-anchor: middle;
    dominant-baseline: central;
    pointer-events: none;
}

.word {
    font-size: 4px;
}

.number {
    fill: #ffffff;
}

.long {
    font-size: 4px;
}

.caption {
    fill: var(--circuit-soft);
    font: 6.4px var(--circuit-mono);
}

.caption.name {
    font-weight: 600;
}

.span {
    stroke: #7b86a0;
    stroke-width: 1;
}

.hit {
    fill: transparent;
}

g:hover > .hit {
    fill: var(--circuit-yellow);
}

g:hover > .number {
    fill: #11141b;
}

.vp-doc figcaption {
    margin-top: 10px;
    color: var(--circuit-soft);
    font-size: 14px;
    line-height: 1.5;
}
</style>
