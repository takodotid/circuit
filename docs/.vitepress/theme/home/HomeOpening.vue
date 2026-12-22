<script setup lang="ts">
// The opening: the title and the two ways to start, beside an exploded view of a change on its way from the file to the device. Then the vendors it works with.

import { computed, onMounted, ref } from "vue";
import { withBase } from "vitepress";
import { Install } from "../install";
import CommandCopy from "./CommandCopy.vue";
import { HomeContent } from "./home-content";
import { HomeDrawing } from "./home-drawing";

const { SHEET, LAYERS, STACK, PARTS, CHANGES } = HomeDrawing;

// The visitor's own system, once the page is in the browser.
const system = ref(Install.SYSTEMS.find((entry) => entry.id === "unix")!);

onMounted(() => (system.value = Install.SYSTEMS.find((entry) => entry.id === Install.detect())!));

// Wordmarks differ in shape, so each takes the height that gives it the area of one as wide as six times its height.
const LOGO_SHAPE = 6;
const vendors = HomeContent.PLATFORMS.map((entry) => {
    const shape = entry.width / entry.height;
    return {
        ...entry,
        style: {
            "--scale": String(Math.sqrt(LOGO_SHAPE / shape)),
            aspectRatio: `${entry.width} / ${entry.height}`,
            maskImage: `url(${withBase(entry.logo)})`,
            WebkitMaskImage: `url(${withBase(entry.logo)})`,
        },
    };
});
const worksWith = `Works with ${HomeContent.PLATFORMS.map((entry) => entry.name).join(", ")}. See what works on each.`;

const layers = STACK.map((name) => ({ name, ...LAYERS[name], faces: HomeDrawing.faces(name), struts: HomeDrawing.struts(name) }));

const chosen = ref(0);
const change = computed(() => CHANGES[chosen.value]!);

// The part a visitor points at, by number: its layer, its callout, and its legend entry light up together.
const active = ref(0);
const isLit = (layer: string) => PARTS[active.value - 1]?.layer === layer;
</script>

<template>
    <header class="hero">
        <div class="field">
            <div class="say">
                <h1><span>Your</span> <span>network,</span> <span>written</span> <span>down.</span></h1>
                <p class="lead">Before anything reaches a device, Circuit shows you exactly what would change.</p>
                <div class="start">
                    <a class="cta" :href="withBase('/guide/install')">
                        Get started
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6" /></svg>
                    </a>
                    <CommandCopy :command="system.command" />
                </div>
            </div>

            <figure class="view" @mouseleave="active = 0">
                <div class="changes" role="group" aria-label="Send a change through the drawing">
                    <button
                        v-for="(entry, index) in CHANGES"
                        :key="entry.name"
                        type="button"
                        :aria-pressed="chosen === index"
                        @click="chosen = index"
                    >
                        {{ entry.name }}
                    </button>
                </div>

                <svg class="sheet" :viewBox="`0 0 ${SHEET.width} ${SHEET.height}`" aria-hidden="true">
                    <g
                        v-for="(layer, place) in layers"
                        :key="layer.name"
                        class="layer"
                        :class="[layer.name, { lit: isLit(layer.name) }]"
                        :style="{ '--i': layers.length - 1 - place }"
                    >
                        <line
                            v-for="(strut, index) in layer.struts"
                            :key="index"
                            class="strut"
                            :x1="strut.x"
                            :x2="strut.x"
                            :y1="strut.from"
                            :y2="strut.to"
                        />

                        <g class="slab">
                            <rect class="side" :transform="layer.faces.side" :width="layer.d" :height="layer.h" />
                            <rect class="front" :transform="layer.faces.front" :width="layer.w" :height="layer.h" />
                            <rect class="top" :transform="layer.faces.top" :width="layer.w" :height="layer.d" />

                            <g :key="chosen" class="words" :transform="layer.faces.top">
                                <template v-if="layer.name === 'file'">
                                    <rect class="bar" :width="layer.w" height="36" />
                                    <circle v-for="dot in 3" :key="dot" class="light" :cx="8 + dot * 16" cy="18" r="4.5" />
                                    <text class="name" x="80" y="24">{{ change.device }}.ts</text>
                                    <template v-for="(line, row) in change.file" :key="row">
                                        <rect
                                            v-if="line.mark"
                                            class="band"
                                            :class="line.mark"
                                            x="8"
                                            :y="44 + row * 25"
                                            :width="layer.w - 16"
                                            height="25"
                                        />
                                        <text class="code" :class="line.mark" x="22" :y="62 + row * 25">
                                            <tspan v-for="(part, index) in HomeDrawing.tokens(line.text)" :key="index" :class="part.kind">
                                                {{ part.text }}
                                            </tspan>
                                        </text>
                                    </template>
                                </template>

                                <template v-else-if="layer.name === 'check'">
                                    <path class="tick" d="M22 24l7 8 14-18" />
                                    <text class="verdict" x="56" y="30">5 device(s), no errors.</text>
                                </template>

                                <template v-else-if="layer.name === 'plan'">
                                    <text class="title" x="22" y="30">{{ change.plan.title }}</text>
                                    <template v-for="(line, row) in change.plan.lines" :key="row">
                                        <rect
                                            v-if="line.mark !== 'section'"
                                            class="band"
                                            :class="line.mark"
                                            x="14"
                                            :y="42 + row * 25"
                                            :width="layer.w - 28"
                                            height="25"
                                        />
                                        <text class="code" :class="line.mark" x="22" :y="60 + row * 25">{{ line.text }}</text>
                                    </template>
                                </template>

                                <template v-else>
                                    <text class="device-name" x="24" y="66">{{ change.device }}</text>
                                    <rect class="result-tag" x="430" y="34" width="212" height="46" rx="2" />
                                    <text class="result" x="536" y="64" text-anchor="middle">{{ change.result }}</text>
                                </template>
                            </g>

                            <g v-if="layer.name === 'device'" :key="chosen" class="words" :transform="layer.faces.front">
                                <text class="model" x="24" y="48">{{ change.model }}</text>
                                <rect
                                    v-for="(port, index) in change.ports"
                                    :key="index"
                                    class="port"
                                    :class="{ lit: change.lit.includes(index) }"
                                    :x="port.x"
                                    :y="port.y"
                                    :width="port.w"
                                    :height="port.h"
                                />
                            </g>
                        </g>
                    </g>

                    <g
                        v-for="part in PARTS"
                        :key="part.number"
                        class="callout"
                        :class="{ lit: active === part.number }"
                        :style="{ '--i': part.number - 1 }"
                        @mouseenter="active = part.number"
                    >
                        <line :x1="part.from[0]" :y1="part.from[1]" :x2="part.dot[0]" :y2="part.dot[1]" />
                        <circle class="end" :cx="part.from[0]" :cy="part.from[1]" r="5" />
                        <g class="dot">
                            <circle :cx="part.dot[0]" :cy="part.dot[1]" r="19" />
                            <text :x="part.dot[0]" :y="part.dot[1] + 6" text-anchor="middle">{{ part.number }}</text>
                        </g>
                    </g>
                </svg>

                <figcaption class="visually-hidden" aria-live="polite">
                    {{ change.name }} on {{ change.device }}, a {{ change.model }}. The file changes, the check passes, and the plan reads:
                    {{ change.plan.lines.map((line) => line.text).join("; ") }}. Once applied: {{ change.result }}.
                </figcaption>
            </figure>
        </div>

        <ol class="legend" @mouseleave="active = 0">
            <li v-for="part in PARTS" :key="part.number" :class="{ lit: active === part.number }" @mouseenter="active = part.number">
                <span class="dot" aria-hidden="true">{{ part.number }}</span>
                <div>
                    <a :href="withBase(part.link)" @focus="active = part.number" @blur="active = 0">{{ part.name }}</a>
                    <p>{{ part.meaning }}</p>
                </div>
            </li>
        </ol>

        <a class="vendors" :href="withBase('/reference/platforms')" :aria-label="worksWith">
            <span class="works">Works with</span>
            <span class="logos" aria-hidden="true">
                <span v-for="entry in vendors" :key="entry.platform" class="logo" :title="entry.name" :style="entry.style" />
            </span>
        </a>
    </header>
</template>

<style scoped>
.hero {
    padding: calc(20 * var(--px)) var(--gutter) calc(34 * var(--px));
    background: var(--circuit-cobalt);
    color: var(--circuit-on-cobalt);
}

.hero :focus-visible {
    outline-color: #ffffff;
}

.field {
    display: grid;
    grid-template-columns: minmax(0, 1fr) calc(840 * var(--px));
    gap: calc(20 * var(--px));
    align-items: center;
}

h1 {
    margin: 0;
    font-family: var(--circuit-font);
    font-size: calc(146 * var(--px));
    font-weight: 700;
    font-stretch: 94%;
    line-height: 0.88;
    letter-spacing: -0.04em;
}

h1 span {
    display: block;
}

.lead {
    max-width: calc(500 * var(--px));
    margin: calc(34 * var(--px)) 0 calc(26 * var(--px));
    font-size: max(19px, calc(25 * var(--px)));
    font-weight: 700;
    line-height: 1.25;
    letter-spacing: -0.01em;
}

.start {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: calc(12 * var(--px));
    width: calc(500 * var(--px));
    max-width: 100%;
}

/* Small enough that Windows' command, the longest, shows whole. */
.start :deep(.command code) {
    font-size: max(12px, calc(13.5 * var(--px)));
}

.cta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: max(50px, calc(62 * var(--px)));
    padding-inline: max(18px, calc(24 * var(--px)));
    border-radius: 2px;
    background: var(--circuit-yellow);
    color: #0a1a36;
    font-size: max(18px, calc(23 * var(--px)));
    font-weight: 700;
    text-decoration: none;
    transition: background-color 0.2s;
}

.cta:hover {
    background: #ffffff;
}

.cta svg {
    width: max(20px, calc(26 * var(--px)));
    height: max(20px, calc(26 * var(--px)));
    fill: none;
    stroke: currentColor;
    stroke-width: 2.4;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: transform 0.2s;
}

.cta:hover svg {
    transform: translateX(3px);
}

/* The exploded view. Its colors are the fields' own, so it looks the same in both themes. */

.view {
    position: relative;
    margin: 0;
}

.sheet {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
}

/* Over the free corner above the file's leaning edge. */
.changes {
    position: absolute;
    top: 0;
    right: 0;
    z-index: 1;
    display: flex;
    border: 2px solid var(--circuit-on-cobalt-soft);
    border-radius: 2px;
}

.changes button {
    padding: 5px max(11px, calc(15 * var(--px)));
    color: #ffffff;
    font-size: max(13px, calc(15 * var(--px)));
    font-weight: 700;
    transition: background-color 0.2s;
}

.changes button + button {
    border-left: 2px solid var(--circuit-on-cobalt-soft);
}

.changes button:hover {
    background: var(--circuit-cobalt-deep);
}

.changes button[aria-pressed="true"] {
    background: #ffffff;
    color: var(--circuit-cobalt);
}

.strut {
    stroke: #ffffff;
    stroke-width: 1.6;
    stroke-dasharray: 5 6;
}

.slab {
    transition: transform 0.35s var(--ease);
}

.layer.lit .slab {
    transform: translateX(-12px);
}

.slab > rect {
    stroke: #0a1a36;
    stroke-width: 2.4;
    stroke-linejoin: round;
}

.top {
    fill: #ffffff;
}

.front {
    fill: #c9d7f5;
}

.side {
    fill: #a9bdea;
}

.file .top {
    fill: #0a1a36;
}

.file .front,
.file .side {
    fill: #13284f;
}

.file .slab > rect {
    stroke: #ffffff;
}

.device .top {
    fill: #e4e9f4;
}

.device .front {
    fill: #0a1a36;
}

.device .side {
    fill: #061127;
}

.bar {
    fill: #13284f;
}

.light {
    fill: #ffffff;
}

.words text {
    white-space: pre;
}

.name {
    fill: #ffffff;
    font: 600 15px var(--circuit-mono);
}

.code {
    fill: #0a1a36;
    font: 15.4px var(--circuit-mono);
}

.file .code {
    fill: #e6ecfa;
}

.file .string {
    fill: var(--circuit-yellow);
}

.file .number {
    fill: #ffb36b;
}

.file .code.removed,
.file .code.removed tspan {
    fill: #ff9da1;
    text-decoration: line-through;
}

.code.section {
    fill: #49536a;
}

.plan .code.added {
    fill: #0d5b2f;
}

.plan .code.removed {
    fill: #9e1c22;
}

.plan .band.added {
    fill: #d4f0dc;
}

.plan .band.removed {
    fill: #fbd9da;
}

.file .band.added {
    fill: rgba(248, 227, 71, 0.17);
}

.file .band.removed {
    fill: rgba(212, 42, 47, 0.3);
}

.title {
    fill: #0a1a36;
    font: 700 20px var(--circuit-font);
}

.verdict {
    fill: #0a1a36;
    font: 600 17px var(--circuit-mono);
}

.tick {
    fill: none;
    stroke: #11733b;
    stroke-width: 5;
    stroke-linecap: round;
    stroke-linejoin: round;
}

.device-name {
    fill: #0a1a36;
    font: 700 52px var(--circuit-font);
    letter-spacing: -0.03em;
}

.result-tag {
    fill: var(--circuit-yellow);
    stroke: #0a1a36;
    stroke-width: 2;
}

.result {
    fill: #0a1a36;
    font: 700 21px var(--circuit-font);
}

.model {
    fill: #ffffff;
    font: 600 17px var(--circuit-font);
}

.port {
    fill: #9db3e0;
}

.port.lit {
    fill: var(--circuit-yellow);
}

.callout line {
    stroke: #ffffff;
    stroke-width: 2.4;
}

.callout circle {
    fill: #ffffff;
    transition: fill 0.2s;
}

.callout .end {
    stroke: #0a1a36;
    stroke-width: 1.6;
}

.callout .dot {
    transform-box: fill-box;
    transform-origin: center;
    transition: transform 0.2s var(--ease);
}

.callout .dot text {
    fill: var(--circuit-cobalt);
    font: 700 18px var(--circuit-font);
}

.callout.lit .dot {
    transform: scale(1.12);
}

.callout.lit .dot circle {
    fill: var(--circuit-yellow);
}

.callout.lit .dot text {
    fill: #0a1a36;
}

/* The legend: the same numbers, each with what the part is. */

.legend {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: calc(32 * var(--px));
    margin: calc(26 * var(--px)) 0 0;
    padding: calc(22 * var(--px)) 0 0;
    border-top: 1px solid rgba(201, 215, 245, 0.7);
    list-style: none;
}

.legend li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: max(12px, calc(14 * var(--px)));
}

.legend .dot {
    display: grid;
    place-items: center;
    width: max(26px, calc(30 * var(--px)));
    height: max(26px, calc(30 * var(--px)));
    border-radius: 50%;
    background: #ffffff;
    color: var(--circuit-cobalt);
    font-size: max(13px, calc(15 * var(--px)));
    font-weight: 700;
    transition:
        background-color 0.2s,
        transform 0.2s var(--ease);
}

.legend .lit .dot {
    background: var(--circuit-yellow);
    color: #0a1a36;
    transform: scale(1.12);
}

.legend a {
    color: #ffffff;
    font-size: max(17px, calc(19 * var(--px)));
    font-weight: 700;
    text-decoration: underline dotted 2px;
    text-underline-offset: 5px;
}

.legend a:hover {
    text-decoration-style: solid;
}

.legend p {
    margin: 4px 0 0;
    color: #e3ebfb;
    font-size: max(15px, calc(16 * var(--px)));
    line-height: 1.45;
}

/* The vendors whose devices Circuit runs, each as its own wordmark in white. */

.vendors {
    display: flex;
    align-items: center;
    gap: calc(40 * var(--px));
    margin-top: calc(28 * var(--px));
    padding-top: calc(24 * var(--px));
    border-top: 1px solid rgba(201, 215, 245, 0.7);
    color: var(--circuit-on-cobalt-soft);
    text-decoration: none;
}

.works {
    flex: none;
    font-size: max(11px, calc(13 * var(--px)));
    font-weight: 700;
    font-stretch: 118%;
    letter-spacing: 0.1em;
    text-transform: uppercase;
}

.vendors:hover .works,
.vendors:focus-visible .works {
    color: #ffffff;
    text-decoration: underline dotted 2px;
    text-underline-offset: 6px;
}

.logos {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: space-between;
    gap: calc(36 * var(--px));
}

.logo {
    display: block;
    height: calc(max(18px, calc(26 * var(--px))) * var(--scale));
    background-color: #ffffff;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: left center;
    mask-position: left center;
}

/* The layers come apart as the page opens. A change then goes through them from the top: the file, the check, the plan, the device. */
@media (prefers-reduced-motion: no-preference) {
    .layer {
        animation: apart 0.9s var(--ease) backwards;
    }

    .strut {
        animation: home-fade 0.5s 0.7s backwards;
    }

    .words {
        animation: home-fade 0.35s backwards;
        animation-delay: calc(0.1s + var(--i) * 0.22s);
    }

    .callout {
        animation: home-fade 0.4s backwards;
        animation-delay: calc(0.8s + var(--i) * 0.1s);
    }
}

@keyframes apart {
    from {
        opacity: 0;
        transform: translateY(calc((1.5 - var(--i)) * -110px));
    }
}

@media (max-width: 1000px) {
    .hero {
        padding-top: 28px;
    }

    .field {
        grid-template-columns: minmax(0, 1fr);
        gap: 36px;
    }

    h1 {
        font-size: clamp(60px, 18.5vw, 132px);
    }

    .lead {
        max-width: 30ch;
        margin: 22px 0 20px;
        font-size: 21px;
    }

    .start {
        gap: 10px;
        width: 100%;
        max-width: 520px;
    }

    .changes {
        position: static;
        width: max-content;
        max-width: 100%;
        margin-bottom: 14px;
    }

    .changes button {
        min-height: 40px;
    }

    .legend {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 20px 24px;
        margin-top: 24px;
        padding-top: 22px;
    }

    .vendors {
        flex-direction: column;
        align-items: flex-start;
        gap: 18px;
        margin-top: 26px;
        padding-top: 20px;
    }

    .logos {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 20px 24px;
        width: 100%;
    }

    .logo {
        max-width: 100%;
    }
}

@media (max-width: 520px) {
    .start :deep(.command code) {
        font-size: 11.5px;
    }

    .legend {
        grid-template-columns: minmax(0, 1fr);
        gap: 16px;
    }
}

.visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
}
</style>
