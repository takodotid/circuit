<script setup lang="ts">
import { computed } from "vue";
import type { Device, Port } from "../../../../model";
import { Colors } from "../../../../platforms/colors";
import { Panel } from "../../../../platforms/panel";
import { PANELS } from "../../../../platforms/panels";
import { PortRow } from "../lib/port-row";

const props = defineProps<{
    device: Device;
    ports: string[];
    portNames: Record<string, string>;
    portSpeeds: Record<string, readonly string[]>;
}>();

type Use = "shut" | "lag" | "access" | "trunk" | "routed" | "plain";

const USES: Record<Use, string> = {
    shut: "shut down",
    lag: "in a LAG",
    access: "access",
    trunk: "trunk",
    routed: "routed",
    plain: "enabled, but not used",
};

const LONGEST_NUMBER = 2;
const useOf = (port: Port | undefined): Use => {
    if (!port) return "shut";
    if (port.in_lag) return "lag";
    if (port.access_vlan) return "access";
    if (port.trunk_vlans) return "trunk";
    if (port.addresses) return "routed";
    return "plain";
};
const portOf = (name: string, printed = name.split("-")[1] ?? name) => {
    const port = props.device.interfaces?.ethernet?.[name];
    const use = useOf(port);
    const far = port?.link;
    const nameOnDevice = props.portNames[name];
    const label = [name, nameOnDevice, USES[use], port?.description, far ? `to ${far.outside ?? `${far.device} ${far.port}`}` : ""]
        .filter(Boolean)
        .join(", ");
    return { name, printed, word: printed.length > LONGEST_NUMBER, use, linked: Boolean(far), label };
};

const panel = computed(() => PANELS[props.device.platform]?.[props.device.model]);

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 3 });
const placed = (face: { width: number; height: number }, rect: { x: number; y: number; w: number; h: number }) => ({
    left: percent.format(rect.x / face.width),
    top: percent.format(rect.y / face.height),
    width: percent.format(rect.w / face.width),
    height: percent.format(rect.h / face.height),
});

const sides = computed(() =>
    (panel.value ? Panel.sides(panel.value) : []).map(({ name, face }) => ({
        name,
        width: { "--width": face.width },
        look: { aspectRatio: `${face.width} / ${face.height}`, "--print": Colors.textOn(face.color) },
        box: `0 0 ${face.width} ${face.height}`,
        body: Panel.body(face),
        sockets: Panel.places(face).map((place) => ({
            style: placed(face, place),
            cage: place.cage,
            port: place.port && props.ports.includes(place.port) ? portOf(place.port, place.label) : undefined,
        })),
        parts: Panel.parts(face).map((part) => ({ kind: part.kind, text: Panel.LABELS[part.kind], style: placed(face, part) })),
        spans: Panel.spans(face, (port) => props.portSpeeds[port] ?? []).map((span) => {
            const { left, width } = placed(face, { ...span, y: 0, h: 0 });
            return { key: span.first, ...Panel.caption(span), style: { left, width } };
        }),
    }))
);
const marked = computed(() => Boolean(panel.value && Panel.sides(panel.value).some(({ face }) => face.logo)));
const numbered = computed(() => sides.value.some((side) => side.sockets.some((socket) => socket.port)));
const others = computed(() => {
    const groups = new Map<string, ReturnType<typeof portOf>[]>();
    for (const name of Panel.unplaced(panel.value, props.ports)) {
        const kind = name.split("-")[0] ?? name;
        groups.set(kind, [...(groups.get(kind) ?? []), portOf(name)]);
    }
    return [...groups];
});
</script>

<template>
    <div v-if="ports.length">
        <div class="faceplate" role="group" :aria-label="`Ports of ${device.name}`">
            <figure v-for="side in sides" :key="side.name" class="side" :style="side.width">
                <figcaption>{{ side.name }} of the {{ device.model }}</figcaption>
                <div class="chassis" :style="side.look">
                    <svg :viewBox="side.box" aria-hidden="true">
                        <path
                            v-for="(shape, index) in side.body"
                            :key="index"
                            :d="shape.path"
                            :fill="shape.color"
                            :transform="shape.transform"
                        />
                    </svg>
                    <span
                        v-for="(part, index) in side.parts"
                        :key="index"
                        :class="['part', part.kind]"
                        :style="part.style"
                        aria-hidden="true"
                    >
                        {{ part.text }}
                    </span>
                    <template v-for="(socket, index) in side.sockets" :key="index">
                        <button
                            v-if="socket.port"
                            type="button"
                            :class="['port', socket.cage, socket.port.use, { linked: socket.port.linked, word: socket.port.word }]"
                            :style="socket.style"
                            :title="socket.port.label"
                            :aria-label="socket.port.label"
                            @click="PortRow.show(socket.port.name)"
                        >
                            {{ socket.port.printed }}
                        </button>
                        <span v-else class="part socket" :style="socket.style" aria-hidden="true" />
                    </template>
                </div>
                <div class="spans" aria-hidden="true">
                    <span v-for="span in side.spans" :key="span.key" :style="span.style">
                        <b v-for="name in span.names" :key="name">{{ name }}</b>
                        <i v-for="speed in span.speeds" :key="speed">{{ speed }}</i>
                    </span>
                </div>
            </figure>

            <template v-if="others.length">
                <p v-if="panel" class="unplaced">No source shows which socket each of these ports is.</p>
                <div v-for="[kind, squares] in others" :key="kind" class="kind">
                    <span class="kind-name">{{ kind }}</span>
                    <div class="ports">
                        <button
                            v-for="square in squares"
                            :key="square.name"
                            type="button"
                            :class="['port', square.use, { linked: square.linked }]"
                            :title="square.label"
                            :aria-label="square.label"
                            @click="PortRow.show(square.name)"
                        >
                            {{ square.printed }}
                        </button>
                    </div>
                </div>
            </template>
        </div>
        <ul class="faceplate-legend">
            <li v-for="(text, use) in USES" :key="use"><span :class="['port', use]"></span>{{ text }}</li>
            <li><span class="port plain linked"></span>connected to a different device</li>
        </ul>
        <p v-if="numbered" class="printed">
            The number in a socket is the number on the real device. Below the drawing are the names in Circuit and all speeds of the ports.
            Point to a socket to see the two names of its port.
        </p>
        <p v-if="marked" class="trademark">The logo is a trademark of its vendor. The vendor does not sponsor or endorse Circuit.</p>
    </div>
</template>
