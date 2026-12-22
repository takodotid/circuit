<script setup lang="ts">
// Where to begin: the example projects, each as a map of its network in the look of Studio's graph.

import { withBase } from "vitepress";
import { HomeContent } from "./home-content";
import { HomeDrawing } from "./home-drawing";

const { MAP, MAPS } = HomeDrawing;
</script>

<template>
    <section class="chapter begin" aria-labelledby="begin">
        <div class="head">
            <h2 id="begin" data-reveal><span>Start from a network like yours</span></h2>
            <p>Pick the example closest to your network. Each one is a whole project: copy it, and change it to your own.</p>
        </div>
        <ul class="maps" data-reveal>
            <li v-for="(pattern, index) in HomeContent.PATTERNS" :key="pattern.id" :style="{ '--i': index }">
                <a :href="withBase(`/guide/examples#${pattern.anchor}`)">
                    <svg :viewBox="`0 0 ${MAP.width} ${MAP.height}`" aria-hidden="true">
                        <line
                            v-for="cable in MAPS[pattern.id].cables"
                            :key="cable.id"
                            class="cable"
                            :x1="cable.x1"
                            :y1="cable.y1"
                            :x2="cable.x2"
                            :y2="cable.y2"
                        />
                        <g
                            v-for="node in MAPS[pattern.id].nodes"
                            :key="node.id"
                            :class="node.kind"
                            :transform="`translate(${node.x - node.w / 2} ${node.y - node.h / 2})`"
                        >
                            <rect class="tag" :width="node.w" :height="node.h" :rx="node.kind === 'vlan' ? 14 : 8" />
                            <template v-if="node.kind === 'device'">
                                <rect class="mark" x="10" y="10" width="30" height="26" rx="3" />
                                <rect
                                    v-for="socket in 6"
                                    :key="socket"
                                    class="socket"
                                    :x="14.5 + ((socket - 1) % 3) * 7.5"
                                    :y="socket > 3 ? 25 : 15"
                                    width="6"
                                    height="6"
                                />
                            </template>
                            <text
                                :x="node.kind === 'device' ? 49 : node.w / 2"
                                :y="node.h / 2 + 5.5"
                                :text-anchor="node.kind === 'device' ? 'start' : 'middle'"
                            >
                                {{ node.id }}
                            </text>
                        </g>
                    </svg>
                    <span class="about">
                        <strong>{{ pattern.name }}</strong>
                        <span class="text">{{ pattern.text }}</span>
                        <span class="count">{{ pattern.files }} files</span>
                    </span>
                </a>
            </li>
        </ul>
    </section>
</template>

<style scoped>
/* Four maps in one frame, with a line between them. */
.maps {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 2px;
    margin: 0;
    padding: 0;
    border: 2px solid var(--circuit-ink);
    background: var(--circuit-ink);
    list-style: none;
}

.maps li {
    display: grid;
    background: var(--circuit-paper);
}

.home .maps a {
    display: grid;
    grid-template-rows: auto 1fr;
    color: var(--circuit-ink);
    font-weight: 400;
    text-decoration: none;
}

.maps a:focus-visible {
    outline-offset: -5px;
}

.maps svg {
    display: block;
    width: 100%;
    height: auto;
    background: radial-gradient(circle, var(--circuit-line) 1.4px, transparent 1.6px) 0 0 / 24px 24px var(--circuit-mist);
}

.about {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 20px;
    align-content: start;
    padding: calc(22 * var(--px)) calc(26 * var(--px)) calc(26 * var(--px));
    border-top: 1px solid var(--circuit-line);
}

.about strong {
    color: var(--circuit-link);
    font-size: max(21px, calc(28 * var(--px)));
    letter-spacing: -0.015em;
    line-height: 1.3;
    text-decoration: underline dotted 2px;
    text-underline-offset: 5px;
}

.maps a:hover strong {
    text-decoration-style: solid;
}

.about .text {
    grid-column: 1 / -1;
    font-size: max(16px, calc(18 * var(--px)));
    line-height: 1.5;
}

.about .count {
    grid-area: 1 / 2;
    align-self: center;
    padding: 2px 8px;
    border: 1px solid var(--circuit-line);
    border-radius: 2px;
    color: var(--circuit-soft);
    font: max(12px, calc(13.5 * var(--px))) / 1.5 var(--circuit-mono);
}

.cable {
    stroke: #7b86a0;
    stroke-width: 2;
    transition: stroke 0.25s;
}

.maps a:hover .cable {
    stroke: var(--circuit-link);
    stroke-width: 4;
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

.mark {
    fill: var(--circuit-cobalt);
}

.socket {
    fill: #ffffff;
}

.maps text {
    fill: var(--circuit-ink);
    font: 700 17px var(--circuit-font);
}

.maps .outside text {
    fill: var(--circuit-soft);
    font-size: 15px;
    font-weight: 600;
}

.maps .vlan text {
    font: 15px var(--circuit-mono);
}

@media (prefers-reduced-motion: no-preference) {
    .maps.shown svg > g {
        animation: home-fade 0.5s backwards;
        animation-delay: calc(0.25s + var(--i) * 0.12s);
    }

    .maps.shown .cable {
        animation: home-fade 0.5s backwards;
        animation-delay: calc(0.5s + var(--i) * 0.12s);
    }
}

@media (max-width: 760px) {
    .maps {
        grid-template-columns: minmax(0, 1fr);
    }

    .about {
        padding: 16px;
    }
}
</style>
