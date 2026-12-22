<script setup lang="ts">
// What it runs on: the tested platforms as units in a rack, beside the networks that run Circuit.

import { withBase } from "vitepress";
import { HomeContent } from "./home-content";

const SOCKETS = 12;
</script>

<template>
    <section class="chapter runs" aria-labelledby="runs">
        <div class="rack" data-reveal>
            <p id="rack-title" class="plate">Tested on production devices before release</p>
            <ul aria-labelledby="rack-title">
                <li v-for="(entry, index) in HomeContent.PLATFORMS" :key="entry.platform" :style="{ '--i': index }">
                    <a :href="withBase('/reference/platforms')">{{ entry.name }}</a>
                    <span class="models">
                        <code v-for="model in entry.models" :key="model">{{ model }}</code>
                    </span>
                    <span class="sockets" aria-hidden="true"><i v-for="socket in SOCKETS" :key="socket" /></span>
                </li>
            </ul>
        </div>

        <div class="beside">
            <h2 id="runs" data-reveal><span>What it runs on</span></h2>
            <div class="users">
                <p class="label">In production at</p>
                <a
                    v-for="user in HomeContent.USERS"
                    :key="user.name"
                    :href="user.link"
                    :aria-label="user.name"
                    class="logo"
                    :style="{
                        maskImage: `url(${withBase(user.logo)})`,
                        WebkitMaskImage: `url(${withBase(user.logo)})`,
                        aspectRatio: `${user.width} / ${user.height}`,
                    }"
                />
                <p>Running Circuit in production? <a :href="`mailto:${HomeContent.EMAIL}`">Tell us</a>, and your logo goes here too.</p>
            </div>
            <p class="marks">Each vendor's name and logo is its own trademark. No vendor sponsors or endorses Circuit.</p>
        </div>
    </section>
</template>

<style scoped>
.runs {
    display: grid;
    grid-template-columns: minmax(0, 8fr) minmax(0, 5fr);
    gap: calc(80 * var(--px));
}

/* The rack: a frame with its rails, and one unit per platform. */
.rack {
    border: 2px solid #0a1a36;
    background: #0a1a36;
}

.dark .rack {
    border-color: var(--circuit-link);
}

.plate {
    margin: 0;
    padding: calc(14 * var(--px)) calc(44 * var(--px));
    color: #ffffff;
    font-size: max(11px, calc(13 * var(--px)));
    font-weight: 700;
    font-stretch: 118%;
    letter-spacing: 0.1em;
    text-transform: uppercase;
}

.rack ul {
    display: grid;
    gap: 5px;
    margin: 0;
    padding: 0 calc(36 * var(--px)) calc(36 * var(--px));
    /* The holes of the two rails. */
    background:
        radial-gradient(circle, #c9d7f5 2.6px, transparent 3px) left top / calc(36 * var(--px)) 22px repeat-y,
        radial-gradient(circle, #c9d7f5 2.6px, transparent 3px) right top / calc(36 * var(--px)) 22px repeat-y;
    list-style: none;
}

.rack li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: calc(10 * var(--px)) calc(24 * var(--px));
    min-height: calc(92 * var(--px));
    padding: calc(14 * var(--px)) calc(26 * var(--px));
    background: var(--circuit-cobalt);
    color: #ffffff;
}

.home .rack a {
    justify-self: start;
    color: #ffffff;
    font-size: max(18px, calc(23 * var(--px)));
    font-weight: 700;
    letter-spacing: -0.015em;
}

.rack a:focus-visible {
    outline-color: #ffffff;
}

.models {
    grid-area: 2 / 1;
    display: flex;
    flex-wrap: wrap;
    gap: 2px calc(18 * var(--px));
}

.rack code {
    color: var(--circuit-on-cobalt-soft);
    font-size: max(13px, calc(15 * var(--px)));
}

.sockets {
    grid-area: 1 / 2 / span 2;
    display: grid;
    grid-template-columns: repeat(6, calc(18 * var(--px)));
    gap: calc(5 * var(--px));
}

.sockets i {
    height: calc(16 * var(--px));
    background: #ffffff;
    transition: background-color 0.2s;
}

.rack li:hover .sockets i {
    background: var(--circuit-yellow);
}

.beside {
    display: flex;
    flex-direction: column;
}

.users {
    margin: calc(64 * var(--px)) 0 calc(40 * var(--px));
    padding-top: calc(24 * var(--px));
    border-top: 2px solid var(--circuit-ink);
}

.users p {
    margin: 0;
    font-size: max(16px, calc(18 * var(--px)));
    line-height: 1.6;
}

.users .label {
    font-size: max(11px, calc(13 * var(--px)));
    font-weight: 700;
    font-stretch: 118%;
    letter-spacing: 0.1em;
    text-transform: uppercase;
}

.users .logo {
    display: block;
    height: max(52px, calc(84 * var(--px)));
    margin: calc(24 * var(--px)) 0;
    background-color: var(--circuit-ink);
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
}

.marks {
    margin: auto 0 0;
    color: var(--circuit-soft);
    font-size: max(13px, calc(14 * var(--px)));
    line-height: 1.6;
}

/* The units slide into the rack from the top. */
@media (prefers-reduced-motion: no-preference) {
    .rack.shown li {
        animation: home-rise 0.6s var(--ease) backwards;
        animation-delay: calc(0.1s + var(--i) * 0.09s);
    }
}

@media (max-width: 900px) {
    .runs {
        grid-template-columns: minmax(0, 1fr);
        gap: 36px;
    }

    .beside {
        display: contents;
    }

    .runs h2 {
        order: -1;
    }

    .plate {
        padding: 12px 28px;
    }

    .rack ul {
        padding: 0 22px 22px;
        background-size: 22px 22px;
    }

    .rack li {
        gap: 4px 14px;
        padding: 14px;
    }

    .sockets {
        grid-template-columns: repeat(3, 12px);
        gap: 3px;
    }

    .sockets i {
        height: 10px;
    }

    .users {
        margin: 0;
        padding-top: 20px;
    }

    .marks {
        margin: 0;
    }
}
</style>
