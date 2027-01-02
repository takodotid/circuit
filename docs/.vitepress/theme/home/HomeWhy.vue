<script setup lang="ts">
import { computed, reactive } from "vue";
import { Colors } from "../../../../src/platforms/colors";
import { PANELS } from "../../../../src/platforms/panels";
import PanelFace from "../diagrams/PanelFace.vue";

const lines = reactive([
    {
        code: '"sfp-2": { description: "Sirius" },',
        part: "Port sfp-2",
        stays: "is on",
        gone: "is off",
        command: "~ set [ find default-name=sfp28-2 ] disabled=yes comment=",
        kept: false,
    },
    {
        code: 'noc: { role: "read-only", password: secret("NOC") },',
        part: "User noc",
        stays: "can log in",
        gone: "is removed",
        command: "- add group=circuit-read-only name=noc",
        kept: true,
    },
    { code: "ntp_server: true,", part: "NTP server", stays: "is on", gone: "is off", command: "~ set enabled=no", kept: true },
]);

const front = PANELS["routeros"]!["CCR2216-1G-12XS-2XQ"]!.front;
const print = Colors.textOn(front.color);
const up = computed(() => (lines[0]!.kept ? ["sfp-1", "sfp-2"] : ["sfp-1"]));
</script>

<template>
    <section class="chapter why" aria-labelledby="why">
        <div class="head">
            <h2 id="why" data-reveal><span>The device matches its file</span></h2>
            <p>
                Manual changes frequently have no record. For example, a person adds a firewall rule for a test, and does not remove the
                rule after the test. With Circuit, the file is the record, and Git keeps the author and the message of each change. If a
                setting is not in the file, Circuit removes or resets that setting on the device.
            </p>
        </div>

        <div class="bench" data-reveal>
            <div class="file">
                <p class="bar">edge-b1.ts</p>
                <p class="hint">Click a line to remove it from the file, or to add it again.</p>
                <ul>
                    <li v-for="line in lines" :key="line.part">
                        <button type="button" :aria-pressed="line.kept" :class="{ out: !line.kept }" @click="line.kept = !line.kept">
                            <span class="box" aria-hidden="true" />
                            <code>{{ line.code }}</code>
                        </button>
                    </li>
                </ul>
            </div>

            <div class="device">
                <svg :viewBox="`-1 -1 ${front.width + 2} ${front.height + 2}`" aria-hidden="true">
                    <PanelFace :face="front" :lit="up" />
                    <text class="name" :fill="print" x="262" y="25">edge-b1</text>
                    <text class="model" :fill="print" x="262" y="37.5">CCR2216</text>
                </svg>
                <ul aria-live="polite">
                    <li v-for="line in lines" :key="line.part" :class="{ out: !line.kept }">
                        <span class="state" aria-hidden="true" />
                        <p>
                            <strong>{{ line.part }}</strong> {{ line.kept ? line.stays : line.gone }}
                        </p>
                        <code>{{ line.kept ? "no change" : line.command }}</code>
                    </li>
                </ul>
            </div>
        </div>
    </section>
</template>

<style scoped>
.bench {
    display: grid;
    grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
    border: 2px solid var(--circuit-ink);
}

.bench ul {
    margin: 0;
    padding: 0;
    list-style: none;
}

.file {
    display: flex;
    flex-direction: column;
    background: var(--circuit-navy);
    color: #e6ecfa;
}

.file .bar {
    margin: 0;
    padding: calc(14 * var(--px)) calc(24 * var(--px));
    background: #13284f;
    font: 600 max(14px, calc(16 * var(--px))) / 1.4 var(--circuit-mono);
}

.file .hint {
    margin: 0 0 auto;
    padding: calc(22 * var(--px)) calc(24 * var(--px)) calc(10 * var(--px));
    color: var(--circuit-on-cobalt-soft);
    font-size: max(15px, calc(16 * var(--px)));
}

.file button {
    display: flex;
    align-items: center;
    gap: max(12px, calc(16 * var(--px)));
    width: 100%;
    min-height: max(52px, calc(68 * var(--px)));
    padding: 8px calc(24 * var(--px));
    border-top: 1px solid #1f3561;
    color: inherit;
    text-align: left;
    transition: background-color 0.2s;
}

.file button:hover {
    background: #13284f;
}

.file button:focus-visible {
    outline-color: var(--circuit-yellow);
    outline-offset: -3px;
}

.file code {
    color: inherit;
    font-size: max(13px, calc(16 * var(--px)));
}

.box {
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border: 2px solid var(--circuit-yellow);
    border-radius: 2px;
    background: var(--circuit-yellow);
}

.box::after {
    content: "";
    width: 11px;
    height: 6px;
    margin-top: -4px;
    border: solid #0a1a36;
    border-width: 0 0 3px 3px;
    transform: rotate(-45deg);
}

.out .box {
    border-color: var(--circuit-on-cobalt-soft);
    background: none;
}

.out .box::after {
    display: none;
}

.file .out code {
    color: #ff9da1;
    text-decoration: line-through;
}

.device {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background: var(--circuit-mist);
}

.device svg {
    --frame: #0a1a36;

    display: block;
    width: calc(100% - 48 * var(--px));
    margin: calc(28 * var(--px)) calc(24 * var(--px));
}

.name {
    font: 700 19px var(--circuit-font);
    letter-spacing: -0.02em;
}

.model {
    font: 8px var(--circuit-mono);
}

.device li {
    display: grid;
    grid-template-columns: auto minmax(0, 0.75fr) minmax(0, 1fr);
    align-items: center;
    gap: max(12px, calc(16 * var(--px)));
    min-height: max(52px, calc(68 * var(--px)));
    padding: 8px calc(24 * var(--px));
    border-top: 1px solid var(--circuit-line);
}

.device li p {
    margin: 0;
    font-size: max(16px, calc(19 * var(--px)));
}

.device li code {
    color: var(--circuit-soft);
    font-size: max(12.5px, calc(14 * var(--px)));
    overflow-wrap: anywhere;
}

.device .out code {
    color: var(--circuit-removed);
}

.state {
    width: 14px;
    height: 14px;
    border: 2px solid var(--circuit-added);
    border-radius: 50%;
    background: var(--circuit-added);
}

.out .state {
    border-color: var(--circuit-removed);
    background: none;
}

@media (prefers-reduced-motion: no-preference) {
    .bench.shown {
        animation: home-rise 0.7s var(--ease) backwards;
    }
}

@media (max-width: 900px) {
    .bench {
        grid-template-columns: minmax(0, 1fr);
    }

    .file .bar,
    .file .hint,
    .file button,
    .device li {
        padding-inline: 14px;
    }

    .file .hint {
        padding-block: 14px 10px;
    }

    .device svg {
        width: calc(100% - 28px);
        margin: 14px;
    }

    .device li {
        grid-template-columns: auto minmax(0, 1fr);
        gap: 2px 12px;
        padding-block: 12px;
    }

    .device li code {
        grid-column: 2;
    }
}
</style>
