<script setup lang="ts">
// Where to begin: the example projects, each as a map of its network in the look of Studio's graph.

import { withBase } from "vitepress";
import ProjectMap from "../diagrams/ProjectMap.vue";
import { HomeContent } from "./home-content";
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
                    <ProjectMap :example="pattern.id" aria-hidden="true" />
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

.maps a:hover :deep(.cable) {
    stroke: var(--circuit-link);
    stroke-width: 4;
}

@media (prefers-reduced-motion: no-preference) {
    .maps.shown :deep(svg > g) {
        animation: home-fade 0.5s backwards;
        animation-delay: calc(0.25s + var(--i) * 0.12s);
    }

    .maps.shown :deep(.cable) {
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
