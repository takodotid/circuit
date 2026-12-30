<script setup lang="ts">
import { computed } from "vue";
import { Diff } from "../lib/diff";
import { Format } from "../lib/format";

const props = defineProps<{ before: string; after: string }>();

const lines = computed(() => Diff.lines(props.before.trimEnd().split("\n"), props.after.trimEnd().split("\n")));
const changed = computed(() => lines.value?.filter((line) => line.kind !== "same").length ?? 0);
const shown = computed(() => (lines.value ? Diff.shown(lines.value) : []));
const mark = (kind: string) => (kind === "added" ? "+ " : kind === "removed" ? "- " : "  ");
</script>

<template>
    <p v-if="!lines" class="muted">There are more than 4000 changed lines. Studio does not show them.</p>
    <p v-else-if="!changed" class="muted">No differences.</p>
    <div v-else>
        <p class="muted">{{ Format.count(changed, "changed line") }}.</p>
        <pre
            class="code diff"
        ><template v-for="(line, index) in shown" :key="index"><span v-if="line.kind === 'fold'" class="fold">{{ Format.count(line.count, "unchanged line") }}{{ "\n" }}</span><span v-else :class="line.kind">{{ mark(line.kind) }}{{ line.text }}{{ "\n" }}</span></template></pre>
    </div>
</template>
