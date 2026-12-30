<script setup lang="ts">
import { computed, nextTick, onMounted, watch } from "vue";
import DefaultTheme from "vitepress/theme";
import { useData, useRoute } from "vitepress";
import { Academy } from "../../academy";
import Discussion from "./Discussion.vue";
import LessonFooter from "./LessonFooter.vue";
import LessonHeader from "./LessonHeader.vue";
import LevelGate from "./LevelGate.vue";
import { Progress } from "./progress";

const { Layout } = DefaultTheme;
const route = useRoute();
const { frontmatter } = useData();

const path = computed(() => Progress.normalize(route.path));
const lesson = computed(() => Academy.LESSONS.find((entry) => entry.link === path.value));
const inAcademy = computed(() => path.value.startsWith("/academy/"));

async function markSidebar() {
    await nextTick();

    for (const link of document.querySelectorAll<HTMLAnchorElement>(".VPSidebar a.link[href^='/academy/']")) {
        const href = Progress.normalize(new URL(link.href).pathname);
        link.classList.toggle("academy-done", Boolean(Progress.done.value[href]));
    }
}

function lock() {
    const level = lesson.value?.level.slug;
    document.documentElement.classList.toggle("academy-locked", Boolean(level && !Progress.isOpen(level)));
}

onMounted(() => {
    Progress.load();
    markSidebar();
    lock();
});

watch([Progress.done, () => route.path], markSidebar);
watch([Progress.passed, () => route.path], lock);
</script>

<template>
    <Layout>
        <template #doc-before>
            <LessonHeader v-if="lesson" :lesson="lesson" />
            <LevelGate v-if="lesson && Progress.GATED.includes(lesson.level.slug)" :lesson="lesson" />
        </template>
        <template #doc-footer-before>
            <LessonFooter v-if="lesson" :lesson="lesson" />
        </template>
        <template #doc-after>
            <Discussion v-if="inAcademy && frontmatter.discussion !== false" :key="path" />
        </template>
    </Layout>
</template>
