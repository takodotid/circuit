<script setup lang="ts">
// New to networking: the Academy's levels as a staircase, each step taller than the one before by the lessons it names.

import { withBase } from "vitepress";
import { HomeContent } from "./home-content";
</script>

<template>
    <section class="chapter learn" aria-labelledby="learn">
        <div class="intro">
            <h2 id="learn" data-reveal><span>New to networking?</span></h2>
            <p>
                Circuit Academy starts from nothing and gets you to running a provider network, with something to try in your browser in
                every lesson.
            </p>
            <a class="onward" :href="withBase(HomeContent.FIRST_LESSON)">Take the first lesson</a>
        </div>
        <ol class="stairs" data-reveal>
            <li v-for="(level, index) in HomeContent.LEVELS" :key="level.slug" :style="{ '--i': index }">
                <img :src="withBase(level.illustration)" alt="" loading="lazy" />
                <div class="step">
                    <p class="level">{{ level.name }}</p>
                    <h3>
                        <a :href="withBase(level.link)">{{ level.title }}</a>
                    </h3>
                    <ul>
                        <li v-for="title in level.first" :key="title">{{ title }}</li>
                        <li v-if="level.more" class="more">and {{ level.more }} more</li>
                    </ul>
                </div>
            </li>
        </ol>
        <p class="certify">
            <strong>Certification is coming.</strong> You will be given a network to build in Circuit, and once it passes review, you are
            listed among the <a :href="withBase('/academy/graduates')">graduates</a>.
            <a :href="withBase('/academy/certification')">How it will work</a>
        </p>
    </section>
</template>

<style scoped>
.learn {
    background: var(--circuit-mist);
}

.intro {
    max-width: calc(660 * var(--px));
}

.intro p {
    margin: calc(34 * var(--px)) 0 calc(16 * var(--px));
    font-size: max(17px, calc(19 * var(--px)));
    line-height: 1.6;
}

/* The stairs climb into the space beside the words above them. */
.stairs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    align-items: end;
    margin: calc(-230 * var(--px)) 0 0;
    padding: 0;
    border-bottom: 2px solid var(--circuit-ink);
    list-style: none;
    pointer-events: none;
}

.stairs > li {
    display: grid;
    pointer-events: auto;
}

.stairs img {
    display: block;
    justify-self: center;
    width: 78%;
    height: calc(170 * var(--px));
    object-fit: contain;
    object-position: bottom;
}

.step {
    padding: calc(22 * var(--px)) calc(24 * var(--px)) calc(28 * var(--px));
    border: 2px solid var(--circuit-ink);
    border-right-width: 0;
    border-bottom: 0;
    background: var(--circuit-paper);
}

.stairs > li:last-child .step {
    border-right-width: 2px;
}

.level {
    margin: 0 0 6px;
    color: var(--circuit-soft);
    font-size: max(11px, calc(13 * var(--px)));
    font-weight: 700;
    font-stretch: 118%;
    letter-spacing: 0.1em;
    text-transform: uppercase;
}

.step h3 {
    margin: 0 0 calc(16 * var(--px));
    font-size: max(20px, calc(25 * var(--px)));
    letter-spacing: -0.02em;
    line-height: 1.35;
}

.step ul {
    margin: 0;
    padding: 0;
    list-style: none;
}

.step ul li {
    padding: calc(8 * var(--px)) 0;
    border-top: 1px solid var(--circuit-line);
    font-size: max(15px, calc(16.5 * var(--px)));
    line-height: 1.4;
}

.step .more {
    color: var(--circuit-soft);
}

.certify {
    max-width: calc(980 * var(--px));
    margin: calc(28 * var(--px)) 0 0;
    font-size: max(16px, calc(18 * var(--px)));
    line-height: 1.6;
}

.certify a:last-child {
    margin-left: 0.3em;
}

@media (prefers-reduced-motion: no-preference) {
    .stairs.shown > li {
        animation: home-rise 0.7s var(--ease) backwards;
        animation-delay: calc(var(--i) * 0.14s);
    }
}

@media (max-width: 1000px) {
    .intro {
        max-width: none;
    }

    .intro p {
        margin: 24px 0 14px;
    }

    .stairs {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 32px 0;
        margin-top: 36px;
        border-bottom: 0;
    }

    .certify {
        max-width: none;
        margin-top: 28px;
    }

    .stairs img {
        height: 130px;
    }

    .step {
        height: 100%;
        border-bottom: 2px solid var(--circuit-ink);
    }

    .stairs > li {
        align-self: stretch;
        grid-template-rows: auto 1fr;
    }

    .stairs > li:nth-child(even) .step {
        border-right-width: 2px;
    }
}

@media (max-width: 600px) {
    .stairs {
        grid-template-columns: minmax(0, 1fr);
        gap: 28px;
    }

    .stairs img {
        justify-self: start;
        width: auto;
        max-width: 80%;
        margin-left: 14px;
    }

    .step {
        padding: 16px;
        border-right-width: 2px;
    }
}
</style>
