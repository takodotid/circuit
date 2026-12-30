<script setup lang="ts">
import { computed, reactive, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { StudioData } from "../../../types";
import { Evaluate } from "../lib/evaluate";
import type { Attributes, Route } from "../lib/evaluate";
import { Format } from "../lib/format";
import { Net } from "../lib/net";
import { queryOf } from "../lib/store";
import DataTable from "./DataTable.vue";

const props = defineProps<{ data: StudioData }>();
const page = useRoute();
const router = useRouter();

const FIELDS = ["device", "policy", "prefix", "as_path", "rpki", "communities", "large_communities", "registry_sets"] as const;

const asked = computed(() => queryOf(page));

const withPolicies = computed(() => props.data.devices.filter((device) => Object.keys(device.routing?.policies ?? {}).length));
const form = reactive(Object.fromEntries(FIELDS.map((field) => [field, ""])) as Record<(typeof FIELDS)[number], string>);
const ticked = reactive<Record<string, boolean>>({});

const device = computed(() => props.data.devices.find((candidate) => candidate.name === form.device));
const policies = computed(() => (device.value ? Evaluate.policiesOf(props.data, device.value) : []));

const registrySets = computed(() =>
    Object.entries(device.value?.routing?.prefix_sets ?? {}).flatMap(([name, set]) =>
        set && "source" in set ? [{ name, from: `${set.source.registry} ${set.source.query}, ${set.source.family}` }] : []
    )
);

watch(
    asked,
    (params) => {
        for (const field of FIELDS) form[field] = params.get(field) ?? "";
        if (!form.device) form.device = withPolicies.value[0]?.name ?? props.data.devices[0]?.name ?? "";
        if (!form.policy) form.policy = policies.value[0]?.policy ?? "";
        const sets = (params.get("registry_sets") ?? "").split(",");
        for (const key of Object.keys(ticked)) delete ticked[key];
        for (const name of sets.filter(Boolean)) ticked[name] = true;
    },
    { immediate: true }
);

watch(
    () => form.device,
    () => {
        if (!policies.value.some((entry) => entry.policy === form.policy)) form.policy = policies.value[0]?.policy ?? "";
    }
);

function test(): void {
    form.registry_sets = registrySets.value
        .filter((set) => ticked[set.name])
        .map((set) => set.name)
        .join(",");
    const query = Object.fromEntries(FIELDS.filter((field) => form[field].trim()).map((field) => [field, form[field].trim()]));
    void router.push({ name: "policy", query });
}

const words = (text: string | null) => (text ?? "").split(/[\s,]+/).filter(Boolean);

const route = computed<{ route?: Route; problems: string[] }>(() => {
    const params = asked.value;
    if (!params.get("device")) return { problems: [] };

    const problems: string[] = [];
    const prefix = params.get("prefix") ?? "";
    if (!prefix.includes("/") || !Net.parseRange(prefix))
        problems.push("The prefix must be an address with its length, such as 198.51.100.0/24.");

    const asPath = params.get("as_path") ? words(params.get("as_path")).map(Number) : undefined;
    if (asPath?.some((asn) => !Number.isInteger(asn) || asn < 0))
        problems.push("The AS path must be AS numbers with spaces between them, such as 6939 13335.");

    const communities = words(params.get("communities"));
    if (communities.some((community) => !/^\d+:\d+$/.test(community))) problems.push("A community must be asn:value, such as 64500:100.");
    const large = words(params.get("large_communities"));
    if (large.some((community) => !/^\d+:\d+:\d+$/.test(community)))
        problems.push("A large community must be asn:function:parameter, such as 64500:1:6939.");

    const rpki = params.get("rpki");
    const found: Route = {
        prefix,
        ...(asPath ? { asPath } : {}),
        ...(rpki === "valid" || rpki === "invalid" || rpki === "not-found" ? { rpki } : {}),
        communities,
        largeCommunities: large,
        inRegistrySets: words(params.get("registry_sets")),
    };
    return problems.length ? { problems } : { route: found, problems };
});

const tested = computed(() => {
    const own = props.data.devices.find((candidate) => candidate.name === asked.value.get("device"));
    const policy = asked.value.get("policy") ?? "";
    if (!own || !route.value.route || !own.routing?.policies?.[policy]) return undefined;
    return { device: own, policy, ...Evaluate.policy(own, policy, route.value.route) };
});

function carried(attributes: Attributes): string[] {
    return [
        attributes.localPref !== undefined ? `local_pref ${attributes.localPref}` : "",
        attributes.med !== undefined ? `med ${attributes.med}` : "",
        attributes.prepend ? `prepends of our AS: ${attributes.prepend}` : "",
        `communities: ${attributes.communities.join(", ") || "none"}`,
        `large communities: ${attributes.largeCommunities.join(", ") || "none"}`,
        attributes.nextHop ? `next_hop ${attributes.nextHop}` : "",
        attributes.preferredSource ? `preferred_source ${attributes.preferredSource}` : "",
        attributes.blackhole ? Evaluate.BLACKHOLE : "",
    ].filter(Boolean);
}
</script>

<template>
    <form class="tool-form" @submit.prevent="test">
        <label class="field"
            >Device
            <select v-model="form.device">
                <option v-for="one in data.devices" :key="one.name" :value="one.name">{{ one.name }}</option>
            </select>
        </label>
        <label class="field"
            >Policy
            <select v-model="form.policy">
                <option v-for="entry in policies" :key="entry.policy" :value="entry.policy">
                    {{ entry.policy }}{{ entry.users.length ? `: ${entry.users.join(", ")}` : ": no session uses it" }}
                </option>
            </select>
        </label>
        <label class="field">Prefix <input v-model="form.prefix" placeholder="198.51.100.0/24" /></label>
        <label class="field">AS path <input v-model="form.as_path" placeholder="6939 64501" /><small>with prepends</small></label>
        <label class="field"
            >RPKI
            <select v-model="form.rpki">
                <option value="">unknown</option>
                <option value="valid">valid</option>
                <option value="invalid">invalid</option>
                <option value="not-found">not-found</option>
            </select>
        </label>
        <label class="field">Communities <input v-model="form.communities" placeholder="64500:100 64500:200" /></label>
        <label class="field">Large communities <input v-model="form.large_communities" placeholder="64500:1:6939" /></label>
        <fieldset v-if="registrySets.length" class="field">
            <legend>Registry sets that contain the route</legend>
            <span class="flags">
                <label v-for="set in registrySets" :key="set.name" class="flag" :title="set.from"
                    ><input v-model="ticked[set.name]" type="checkbox" /> {{ set.name }}</label
                >
            </span>
        </fieldset>
        <button class="primary" type="submit">Test</button>
    </form>
    <p v-if="device && !policies.length" class="muted">{{ device.name }} has no route policies.</p>

    <ul v-if="route.problems.length" class="findings">
        <li v-for="problem in route.problems" :key="problem"><span class="badge error">error</span>{{ problem }}</li>
    </ul>

    <template v-if="tested">
        <p v-if="tested.decision" :class="['verdict', tested.decision]">
            {{ tested.decision === "accept" ? "Accepted" : "Rejected" }}: {{ tested.by }}.
        </p>
        <p v-else class="verdict unknown">Studio stopped at {{ tested.by }}. This data is missing: {{ tested.needs.join(", ") }}.</p>
        <template v-if="tested.decision === 'accept'">
            <h3>The route after the policy</h3>
            <ul class="findings">
                <li v-for="line in carried(tested.attributes)" :key="line">{{ line }}</li>
            </ul>
        </template>
        <DataTable
            v-if="tested.steps.length"
            :head="['Policy', 'Rule', 'Description', 'If', 'Set', 'Then', 'Match', 'Changes']"
            :rows="
                tested.steps.map((step) => ({
                    muted: step.check?.answer === 'no',
                    cells: [
                        `${'› '.repeat(step.depth)}${step.policy}`,
                        step.rule,
                        'description' in step.written ? step.written.description : undefined,
                        'call' in step.written && step.written.call
                            ? `call ${step.written.call}`
                            : 'if' in step.written && step.written.if
                              ? Format.compact(step.written.if)
                              : 'all routes',
                        'set' in step.written ? Format.compact(step.written.set) : undefined,
                        'then' in step.written ? step.written.then : undefined,
                        step.note ?? Evaluate.textOf(step.check),
                        step.changed.join(' · '),
                    ],
                }))
            "
            :csv="`${tested.device.name}-${tested.policy}-test`"
        />
    </template>
</template>
