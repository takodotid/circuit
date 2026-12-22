<script setup lang="ts">
// A command on navy that a click copies. Its look is in home.css.

import { useCopy } from "./copy";

defineProps<{ command: string }>();

const { copied, copy } = useCopy();
</script>

<template>
    <button type="button" class="command" :aria-label="`Copy ${command}`" :title="command" @click="copy(command)">
        <code>{{ command }}</code>
        <span class="copied" aria-live="polite">{{ copied === command ? "Copied" : "" }}</span>
        <svg v-if="copied !== command" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="8" y="8" width="12" height="12" rx="1" />
            <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
        </svg>
    </button>
</template>
