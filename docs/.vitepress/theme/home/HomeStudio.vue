<script setup lang="ts">
// Studio: the real screen across a cobalt chapter, in the page's own theme, with its parts numbered.

import { computed, ref } from "vue";
import { useData, withBase } from "vitepress";

const { isDark } = useData();

const shot = computed(() => withBase(isDark.value ? "/screenshots/studio-dark.png" : "/screenshots/studio-light.png"));

// Each part's place on the screenshot, in percent of the part of it that shows.
const PARTS = [
    { name: "Views", text: "Tables of every device, VLAN, address, and secret.", x: 77, y: 3.7 },
    { name: "Layers", text: "The same network as cables, VLANs, or BGP sessions.", x: 34.5, y: 16.5 },
    { name: "Devices", text: "Double-click one to open its page.", x: 60.5, y: 64.5 },
    { name: "Details", text: "What the layer or the device you picked holds.", x: 90, y: 42 },
];

const active = ref(0);
</script>

<template>
    <section class="studio" aria-labelledby="studio">
        <div class="top">
            <h2 id="studio" data-reveal>The whole network, drawn</h2>
            <div class="copy">
                <p>
                    <code>circuit studio</code> draws the network and lists everything in your files, so the whole team can look things up,
                    including people who do not read TypeScript. It reads only the files, and logs in to a device only when you ask it to
                    read one.
                </p>
                <a class="onward" :href="withBase('/studio/')">Circuit Studio</a>
            </div>
        </div>

        <div class="screen" data-reveal @mouseleave="active = 0">
            <img
                :src="shot"
                alt="Circuit Studio's graph of an example network, beside the layer's details."
                width="1440"
                height="900"
                loading="lazy"
            />
            <span
                v-for="(part, index) in PARTS"
                :key="part.name"
                class="dot"
                :class="{ lit: active === index + 1 }"
                :style="{ left: `${part.x}%`, top: `${part.y}%`, '--i': index }"
                aria-hidden="true"
                @mouseenter="active = index + 1"
                >{{ index + 1 }}</span
            >
        </div>

        <ol class="legend" @mouseleave="active = 0">
            <li v-for="(part, index) in PARTS" :key="part.name" @mouseenter="active = index + 1">
                <span class="dot" :class="{ lit: active === index + 1 }" aria-hidden="true">{{ index + 1 }}</span>
                <p>
                    <strong>{{ part.name }}</strong> {{ part.text }}
                </p>
            </li>
        </ol>
    </section>
</template>

<style scoped>
.studio {
    padding: calc(100 * var(--px)) var(--gutter) calc(80 * var(--px));
    background: var(--circuit-cobalt);
    color: #ffffff;
}

.studio :focus-visible {
    outline-color: #ffffff;
}

.top {
    display: grid;
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
    gap: calc(60 * var(--px));
    align-items: end;
    margin-bottom: calc(56 * var(--px));
}

h2 {
    margin: 0;
    padding: 0;
    border: 0;
    font-size: calc(96 * var(--px));
    font-weight: 700;
    line-height: 0.98;
    letter-spacing: -0.04em;
}

.copy p {
    margin: 0 0 calc(18 * var(--px));
    color: #e3ebfb;
    font-size: max(17px, calc(19 * var(--px)));
    line-height: 1.6;
}

.copy code {
    padding: 1px 6px;
    border-radius: 2px;
    background: rgba(8, 28, 64, 0.45);
    color: #ffffff;
    font-family: var(--circuit-mono);
    font-size: 0.9em;
}

.onward {
    color: var(--circuit-yellow);
    font-size: max(17px, calc(19 * var(--px)));
    font-weight: 700;
    text-decoration: underline dotted 2px;
    text-underline-offset: 6px;
}

.onward:hover {
    text-decoration-style: solid;
}

.screen {
    position: relative;
    border: 2px solid #0a1a36;
}

/* The lower part of the screenshot is an empty drawing board, so it is left out. */
.screen img {
    display: block;
    width: 100%;
    height: auto;
    aspect-ratio: 1440 / 700;
    object-fit: cover;
    object-position: top;
}

.dot {
    display: grid;
    place-items: center;
    width: max(28px, calc(40 * var(--px)));
    height: max(28px, calc(40 * var(--px)));
    border-radius: 50%;
    background: #ffffff;
    color: var(--circuit-cobalt);
    font-size: max(14px, calc(18 * var(--px)));
    font-weight: 700;
    transition:
        background-color 0.2s,
        scale 0.2s var(--ease);
}

.screen .dot {
    position: absolute;
    border: 2px solid #0a1a36;
    transform: translate(-50%, -50%);
}

.dot.lit {
    background: var(--circuit-yellow);
    color: #0a1a36;
    scale: 1.12;
}

.legend {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: calc(32 * var(--px));
    margin: calc(32 * var(--px)) 0 0;
    padding: 0;
    list-style: none;
}

.legend li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: max(12px, calc(14 * var(--px)));
}

.legend p {
    margin: 0;
    color: #e3ebfb;
    font-size: max(15px, calc(16.5 * var(--px)));
    line-height: 1.5;
}

.legend strong {
    display: block;
    color: #ffffff;
    font-size: max(17px, calc(19 * var(--px)));
}

@media (prefers-reduced-motion: no-preference) {
    .screen.shown {
        animation: home-rise 0.8s var(--ease) backwards;
    }

    .screen.shown .dot {
        animation: home-fade 0.4s backwards;
        animation-delay: calc(0.5s + var(--i) * 0.1s);
    }
}

@media (max-width: 900px) {
    .studio {
        padding-block: 64px;
    }

    .top {
        grid-template-columns: minmax(0, 1fr);
        gap: 20px;
        margin-bottom: 32px;
    }

    h2 {
        font-size: 48px;
    }

    .legend {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 18px 20px;
        margin-top: 24px;
    }
}

@media (max-width: 520px) {
    .legend {
        grid-template-columns: minmax(0, 1fr);
    }

    .screen .dot {
        width: 24px;
        height: 24px;
        font-size: 12px;
    }
}
</style>
