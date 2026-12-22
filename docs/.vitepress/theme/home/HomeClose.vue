<script setup lang="ts">
// The close: one yellow field to start from, with the install command for each system. The visitor's own system is the one chosen first.

import { computed, onMounted, ref } from "vue";
import { withBase } from "vitepress";
import { Install } from "../install";
import type { System } from "../install";
import CommandCopy from "./CommandCopy.vue";

const chosen = ref<System>("unix");
const system = computed(() => Install.SYSTEMS.find((entry) => entry.id === chosen.value)!);

onMounted(() => (chosen.value = Install.detect()));
</script>

<template>
    <section class="close" aria-labelledby="close">
        <h2 id="close" data-reveal>Write down your first device.</h2>
        <div class="systems" role="group" aria-label="Your system">
            <button
                v-for="entry in Install.SYSTEMS"
                :key="entry.id"
                type="button"
                :aria-pressed="chosen === entry.id"
                @click="chosen = entry.id"
            >
                {{ entry.name }}
            </button>
        </div>
        <CommandCopy :command="system.command" />
        <div class="after">
            <p>Run it in {{ system.shell }}. Then <code>circuit new</code> writes your first project.</p>
            <p>
                Or read <a :href="withBase('/guide/introduction')">what Circuit is</a> first, and
                <a :href="withBase('/guide/install#start-a-project')">how a project starts</a>.
            </p>
        </div>
    </section>
</template>

<style scoped>
.close {
    padding: calc(100 * var(--px)) var(--gutter) calc(100 * var(--px));
    background: var(--circuit-yellow);
    color: #0a1a36;
}

/* One line across the whole field. */
.close h2 {
    margin: 0 0 calc(56 * var(--px));
    padding: 0;
    border: 0;
    font-size: calc(114 * var(--px));
    font-weight: 700;
    font-stretch: 94%;
    line-height: 0.95;
    letter-spacing: -0.04em;
}

.systems {
    display: flex;
    width: max-content;
    max-width: 100%;
    border: 2px solid #0a1a36;
    border-bottom: 0;
}

.systems button {
    padding: calc(12 * var(--px)) max(14px, calc(26 * var(--px)));
    color: #0a1a36;
    font-size: max(15px, calc(18 * var(--px)));
    font-weight: 700;
}

.systems button + button {
    border-left: 2px solid #0a1a36;
}

.systems button[aria-pressed="true"] {
    background: #0a1a36;
    color: var(--circuit-yellow);
}

/* The command's own look is in home.css, shared with the opening. Here it is the width of the field. */
.home .close .command {
    width: 100%;
    height: max(72px, calc(120 * var(--px)));
    padding-inline: max(16px, calc(36 * var(--px)));
    border-color: #0a1a36;
    border-radius: 0;
    background: #0a1a36;
}

.home .close .command :deep(code) {
    font-size: max(13px, calc(30 * var(--px)));
}

.close :focus-visible {
    outline-color: #0a1a36;
}

.after {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 10px calc(40 * var(--px));
    margin-top: calc(28 * var(--px));
    font-size: max(17px, calc(20 * var(--px)));
    line-height: 1.55;
}

.after p {
    margin: 0;
}

.after code {
    font-family: var(--circuit-mono);
    font-size: 0.9em;
    font-weight: 600;
}

.close a {
    color: #0a1a36;
    font-weight: 600;
    text-decoration: underline dotted 2px;
    text-underline-offset: 5px;
}

.close a:hover {
    text-decoration-style: solid;
}

@media (max-width: 760px) {
    .close {
        padding-block: 64px 72px;
    }

    .close h2 {
        margin-bottom: 32px;
        font-size: 52px;
    }

    .home .close .command :deep(code) {
        font-size: 11.5px;
    }

    .after {
        margin-top: 20px;
    }

    .systems {
        width: 100%;
    }

    .systems button {
        flex: 1;
        min-height: 44px;
        padding-inline: 6px;
    }
}
</style>
