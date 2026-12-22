<script setup lang="ts">
// Why: the file is the record. A visitor takes a line out of the file, and the router beside it shows what becomes of that part. Each command is what the RouterOS adapter prints for it.

import { reactive } from "vue";

const lines = reactive([
    {
        code: '"25g-2": { description: "Sirius" },',
        part: "Port 25g-2",
        stays: "is on",
        gone: "is shut down",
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

const PORTS = 12;
const PORT_STEP = 34;
</script>

<template>
    <section class="chapter why" aria-labelledby="why">
        <div class="head">
            <h2 id="why" data-reveal><span>Not in the file, not on the device</span></h2>
            <p>
                A network configured by hand drifts. Someone adds a VLAN during an outage, someone else tests a firewall rule and forgets
                it, and a year later nobody knows why a port is on. With Circuit the record is the file, and git keeps every change with its
                author and its reason.
            </p>
        </div>

        <div class="bench" data-reveal>
            <div class="file">
                <p class="bar">edge-b1.ts</p>
                <p class="hint">Click a line to take it out, or to put it back.</p>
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
                <svg viewBox="0 0 700 112" aria-hidden="true">
                    <rect class="chassis" x="1" y="1" width="698" height="110" />
                    <text class="name" x="28" y="52">edge-b1</text>
                    <text class="model" x="28" y="76">CCR2216</text>
                    <rect
                        v-for="port in PORTS"
                        :key="port"
                        class="port"
                        :class="{ up: port === 1 || (port === 2 && lines[0]!.kept) }"
                        :x="190 + port * PORT_STEP"
                        y="42"
                        width="26"
                        height="28"
                    />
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
    display: block;
    width: calc(100% - 48 * var(--px));
    margin: calc(28 * var(--px)) calc(24 * var(--px));
}

.chassis {
    fill: var(--circuit-cobalt);
    stroke: #0a1a36;
    stroke-width: 2;
}

.name {
    fill: #ffffff;
    font: 700 30px var(--circuit-font);
    letter-spacing: -0.02em;
}

.model {
    fill: var(--circuit-on-cobalt-soft);
    font: 14px var(--circuit-mono);
}

.port {
    fill: #08337f;
    stroke: #c9d7f5;
    stroke-width: 2;
    transition: fill 0.25s;
}

.port.up {
    fill: #ffffff;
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
