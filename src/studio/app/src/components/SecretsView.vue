<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import type { SecretsFileListing, SecretsListing } from "../../../types";
import { SecretsCrypto } from "../lib/secrets-crypto";
import { api } from "../lib/store";

const listing = ref<SecretsListing>();
const loadError = ref("");
const typedPassword = reactive<Record<string, string>>({});
const failure = reactive<Record<string, string>>({});
const isDecrypting = reactive<Record<string, boolean>>({});
const shownValues = reactive<Record<string, Record<string, string>>>({});

onMounted(async () => {
    try {
        listing.value = await api<SecretsListing>("/api/secrets");
    } catch (error) {
        loadError.value = (error as Error).message;
    }
});

const encryptedOf = (file: SecretsFileListing) => file.entries.filter((entry) => entry.kind === "encrypted");

async function showValues(file: SecretsFileListing): Promise<void> {
    failure[file.file] = "";
    const crypto = new SecretsCrypto(typedPassword[file.file] ?? "");
    typedPassword[file.file] = "";
    isDecrypting[file.file] = true;

    try {
        const values: Record<string, string> = {};
        for (const entry of encryptedOf(file)) values[entry.name] = await crypto.decrypt(entry.name, entry.ciphertext!);
        shownValues[file.file] = values;
    } catch {
        failure[file.file] = "The password is incorrect.";
    } finally {
        isDecrypting[file.file] = false;
    }
}

const KIND: Record<string, string> = {
    encrypted: "encrypted",
    "1password": "in 1Password",
    empty: "empty",
    "not encrypted": "NOT ENCRYPTED. Run circuit secrets encrypt.",
    missing: "missing",
};
</script>

<template>
    <h2>Secrets</h2>
    <p class="muted">To change a secret, use <code>circuit secrets</code>.</p>
    <p v-if="loadError" class="verdict reject">{{ loadError }}</p>

    <section v-for="file in listing?.files ?? []" :key="file.file">
        <h3>
            <code>{{ file.file }}</code>
        </h3>

        <form v-if="encryptedOf(file).length" class="tool-form" autocomplete="off" @submit.prevent="showValues(file)">
            <label class="field"
                >Password
                <input v-model="typedPassword[file.file]" type="password" autocomplete="off" spellcheck="false" />
            </label>
            <button class="primary" type="submit" :disabled="isDecrypting[file.file] || !typedPassword[file.file]">
                {{ isDecrypting[file.file] ? "Studio decrypts the values…" : "Show values" }}
            </button>
            <button v-if="shownValues[file.file]" type="button" @click="delete shownValues[file.file]">Hide</button>
        </form>
        <p v-if="failure[file.file]" class="verdict reject">{{ failure[file.file] }}</p>

        <p v-if="!file.entries.length" class="muted">None.</p>
        <table v-else class="data">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Storage</th>
                    <th>Value</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="entry in file.entries" :key="entry.name">
                    <td>
                        <code>{{ entry.name }}</code>
                    </td>
                    <td>
                        <span v-if="entry.kind === 'not encrypted' || entry.kind === 'missing'" class="badge error">{{
                            KIND[entry.kind]
                        }}</span>
                        <template v-else>{{ KIND[entry.kind] }}</template>
                    </td>
                    <td>
                        <template v-if="entry.onePassword">vault {{ entry.onePassword.vault }}, item {{ entry.onePassword.item }}</template>
                        <code v-else-if="shownValues[file.file]?.[entry.name] !== undefined">{{
                            shownValues[file.file]![entry.name]
                        }}</code>
                    </td>
                </tr>
            </tbody>
        </table>
    </section>
</template>
