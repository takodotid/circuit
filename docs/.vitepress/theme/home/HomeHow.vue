<script setup lang="ts">
// How: one change as a terminal shows it, with a numbered note beside each step.

import { withBase } from "vitepress";
import { HomeContent } from "./home-content";
</script>

<template>
    <section class="chapter how" aria-labelledby="how">
        <h2 id="how" data-reveal><span>Read it before it runs</span></h2>
        <ol class="session" data-reveal>
            <li v-for="(step, index) in HomeContent.STEPS" :key="step.title" :style="{ '--i': index }">
                <pre
                    class="screen"
                ><span v-if="step.command" class="typed">{{ step.command }}</span><span v-for="line in step.output" :key="line.text" :class="line.mark">{{ line.text }}</span></pre>
                <div class="note">
                    <span class="dot" aria-hidden="true">{{ index + 1 }}</span>
                    <h3>{{ step.title }}</h3>
                    <p>{{ step.text }}</p>
                </div>
            </li>
        </ol>
        <a class="onward" :href="withBase('/guide/apply')">How a change is made</a>
    </section>
</template>

<style scoped>
.how {
    background: var(--circuit-mist);
}

.session {
    margin: 0 0 calc(36 * var(--px));
    padding: 0;
    list-style: none;
}

/* Each step is a row: its part of the terminal, and its note. The terminal's parts touch, so they read as one screen. */
.session li {
    display: grid;
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
}

.screen {
    margin: 0;
    padding: calc(24 * var(--px)) calc(32 * var(--px));
    overflow-x: auto;
    background: var(--circuit-navy);
    color: #e6ecfa;
    font: max(14px, calc(17 * var(--px))) / 1.75 var(--circuit-mono);
}

.dark .screen {
    background: #060c1a;
}

.session li + li .screen {
    border-top: 1px solid #1f3561;
}

.screen span {
    display: block;
    width: max-content;
}

.typed {
    color: #ffffff;
    font-weight: 600;
}

.typed::before {
    content: "$ ";
    color: var(--circuit-yellow);
}

.screen .added,
.screen .done {
    color: #7fe0a6;
}

.screen .removed {
    color: #ff9da1;
}

.screen .strong {
    color: #ffffff;
    font-weight: 600;
}

/* The note's leader line runs from its dot to the screen. */
.note {
    position: relative;
    padding: calc(20 * var(--px)) 0 calc(28 * var(--px)) calc(116 * var(--px));
}

.note::before {
    content: "";
    position: absolute;
    top: calc(40 * var(--px));
    left: calc(-14 * var(--px));
    width: calc(80 * var(--px));
    border-top: 2px solid var(--circuit-link);
}

.note::after {
    content: "";
    position: absolute;
    top: calc(40 * var(--px) + 1px);
    left: calc(-14 * var(--px));
    width: 12px;
    height: 12px;
    border: 2px solid var(--circuit-navy);
    border-radius: 50%;
    background: #ffffff;
    transform: translate(-50%, -50%);
}

.note .dot {
    position: absolute;
    top: calc(20 * var(--px));
    left: calc(56 * var(--px));
    display: grid;
    place-items: center;
    width: calc(40 * var(--px));
    height: calc(40 * var(--px));
    border-radius: 50%;
    background: var(--circuit-cobalt);
    color: #ffffff;
    font-size: max(14px, calc(19 * var(--px)));
    font-weight: 700;
}

.note h3 {
    margin: 0 0 calc(6 * var(--px));
    font-size: max(20px, calc(27 * var(--px)));
    font-weight: 700;
    line-height: calc(40 * var(--px));
    letter-spacing: -0.02em;
}

.note p {
    max-width: 46ch;
    margin: 0;
    font-size: max(16px, calc(18 * var(--px)));
    line-height: 1.55;
}

@media (prefers-reduced-motion: no-preference) {
    .session.shown .screen > span {
        animation: home-fade 0.4s backwards;
        animation-delay: calc(0.1s + var(--i) * 0.3s);
    }

    .session.shown .note {
        animation: home-fade 0.5s var(--ease) backwards;
        animation-delay: calc(0.25s + var(--i) * 0.3s);
    }
}

@media (max-width: 900px) {
    .session li {
        grid-template-columns: minmax(0, 1fr);
    }

    .screen {
        padding: 16px;
        font-size: 13px;
    }

    .session li + li .screen {
        border-top: 0;
    }

    .note {
        padding: 16px 0 32px 48px;
    }

    .note::before,
    .note::after {
        display: none;
    }

    .note .dot {
        top: 16px;
        left: 0;
        width: 34px;
        height: 34px;
    }

    .note h3 {
        line-height: 34px;
    }
}
</style>
