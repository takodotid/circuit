<script setup lang="ts">
import "./home.css";
import { onBeforeUnmount, onMounted, ref } from "vue";
import HomeBegin from "./HomeBegin.vue";
import HomeClose from "./HomeClose.vue";
import HomeHow from "./HomeHow.vue";
import HomeLearn from "./HomeLearn.vue";
import HomeOpening from "./HomeOpening.vue";
import HomeRuns from "./HomeRuns.vue";
import HomeStudio from "./HomeStudio.vue";
import HomeWhy from "./HomeWhy.vue";
import { Reveal } from "./reveal";

const page = ref<HTMLElement>();

let stopReveal: (() => void) | undefined;

onMounted(() => (stopReveal = Reveal.onScroll(page.value!)));

onBeforeUnmount(() => stopReveal?.());
</script>

<template>
    <article ref="page" class="home">
        <HomeOpening />
        <HomeWhy />
        <HomeHow />
        <HomeStudio />
        <HomeBegin />
        <HomeLearn />
        <HomeRuns />
        <HomeClose />
    </article>
</template>
