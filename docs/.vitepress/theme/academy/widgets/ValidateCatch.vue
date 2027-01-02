<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterFile } from "./PlanEditor";

type Mistake = {
    id: string;
    label: string;
    from: string;
    to: string;
    error: string;
    typed: boolean;
    explain: string;
};

const mistakes: Mistake[] = [
    {
        id: "port",
        label: "A port it lacks",
        from: '"sfp-1": {',
        to: '"sfp-13": {',
        error: "sites/office/router.ts:20: router: interfaces.ethernet.sfp-13: CCR2216-1G-12XS-2XQ has no port sfp-13.",
        typed: true,
        explain:
            "This model has twelve 25G ports. Circuit knows every model's ports, so a port that is not there is an error, not a command the router refuses halfway through a change.",
    },
    {
        id: "user",
        label: "A user not listed",
        from: 'user: "operator"',
        to: 'user: "admin"',
        error: "router: connection.user: the device has no user admin.",
        typed: true,
        explain:
            "Circuit logs in as one of the users in the file. A user the file does not list would be removed, so Circuit could not log in with it.",
    },
    {
        id: "length",
        label: "No prefix length",
        from: '["192.168.10.1/24"]',
        to: '["192.168.10.1"]',
        error: "  error  router: interfaces.ethernet.sfp-1: '192.168.10.1' is not an address with a length.",
        typed: true,
        explain: "A port's address needs its prefix length, such as /24, so the router knows which addresses are on that network.",
    },
    {
        id: "gateway",
        label: "A bad gateway",
        from: 'next_hop: "203.0.113.1"',
        to: 'next_hop: "203.0.113.300"',
        error: "  error  router: routing.static_routes 0.0.0.0/0: '203.0.113.300' is not an address.",
        typed: false,
        explain: "Each part of an IPv4 address is 0 to 255, so 300 cannot be one.",
    },
];

const chosen = ref<string>();
const mistake = computed(() => mistakes.find((entry) => entry.id === chosen.value));

const base = RouterFile.of({ describe: true, removeIntern: false, dns: false, drift: false }).text;

const file = computed(() => {
    if (!mistake.value) return { text: base, line: [] as number[] };

    const lines = base.split("\n");
    const index = lines.findIndex((line) => line.includes(mistake.value!.from));
    lines[index] = lines[index]!.replace(mistake.value.from, mistake.value.to);

    return { text: lines.join("\n"), line: [index + 1] };
});

const output = computed(() =>
    mistake.value ? `$ circuit validate\n${mistake.value.error}\n\n1 error(s).` : "$ circuit validate\n✔ 1 device(s), no errors."
);

function choose(id: string | undefined) {
    chosen.value = id;
}
</script>

<template>
    <div class="validate-catch">
        <div class="ac-field">
            <span>Slip a mistake into the file</span>
            <div class="ac-row">
                <button type="button" class="ac-button small" :aria-pressed="!chosen" @click="choose(undefined)">No mistake</button>
                <button
                    v-for="entry in mistakes"
                    :key="entry.id"
                    type="button"
                    class="ac-button small"
                    :aria-pressed="chosen === entry.id"
                    @click="choose(entry.id)"
                >
                    {{ entry.label }}
                </button>
            </div>
        </div>

        <CodeView :code="file.text" lang="ts" title="router.ts" :highlight="file.line" />
        <CodeView :code="output" lang="shell" title="Terminal" />

        <p v-if="mistake" class="ac-say bad" data-word="Not sent" aria-live="polite">
            {{ mistake.explain }}
            {{
                mistake.typed
                    ? "Your editor underlines this one as you type, too."
                    : "Your editor misses this one, but validate catches it."
            }}
            <span class="ac-mono">diff</span> and <span class="ac-mono">apply</span> refuse to run while there is an error.
        </p>
    </div>
</template>

<style scoped>
.validate-catch :deep(.code-view) {
    margin: 12px 0 0;
}
</style>
