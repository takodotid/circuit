<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const note = ref<{ text: string; left: number; top: number; below: boolean }>();
const SPACE_BELOW_PX = 160;
const MAX_WIDTH_PX = 380;
const GAP_PX = 6;

function show(event: Event): void {
    const target = (event.target as Element | null)?.closest?.("[data-doc]");
    const text = target?.getAttribute("data-doc");
    if (!target || !text) return;

    const box = target.getBoundingClientRect();
    const below = box.bottom < innerHeight - SPACE_BELOW_PX;
    note.value = { text, left: Math.min(box.left, innerWidth - MAX_WIDTH_PX), top: below ? box.bottom + GAP_PX : box.top - GAP_PX, below };
}

function hide(event: Event): void {
    const target = (event.target as Element | null)?.closest?.("[data-doc]");
    if (target) note.value = undefined;
}

const clear = () => (note.value = undefined);

onMounted(() => {
    document.addEventListener("mouseover", show);
    document.addEventListener("focusin", show);
    document.addEventListener("mouseout", hide);
    document.addEventListener("focusout", hide);
    addEventListener("scroll", clear, true);
});

onBeforeUnmount(() => {
    document.removeEventListener("mouseover", show);
    document.removeEventListener("focusin", show);
    document.removeEventListener("mouseout", hide);
    document.removeEventListener("focusout", hide);
    removeEventListener("scroll", clear, true);
});
</script>

<template>
    <p
        v-if="note"
        class="field-note"
        role="tooltip"
        :style="{ left: `${Math.max(note.left, 8)}px`, top: `${note.top}px`, transform: note.below ? undefined : 'translateY(-100%)' }"
    >
        {{ note.text }}
    </p>
</template>
