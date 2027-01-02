<script lang="ts">
import type { Layer } from "../../../../core/graph";
import type { View } from "../lib/graph-glide";
import { GraphLayout } from "../lib/graph-layout";
import type { Kept, Point } from "../lib/graph-layout";
import { Saved } from "../lib/store";

const LAYOUTS_KEY = "layouts-2";

const memory = {
    layouts: new GraphLayout(Saved.get<Kept>(LAYOUTS_KEY)),
    views: new Map<Layer, View>(),
    selection: undefined as { node: string } | { edge: string } | undefined,
    arrived: false,
};
</script>

<script setup lang="ts">
import cytoscape from "cytoscape";
import type { CollectionReturnValue, Core, EdgeCollection, ElementDefinition, NodeSingular } from "cytoscape";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { StudioData } from "../../../types";
import { Export } from "../lib/export";
import { GraphFraming } from "../lib/graph-framing";
import { GraphGlide } from "../lib/graph-glide";
import type { GlideOptions, Motion } from "../lib/graph-glide";
import { GraphLayer } from "../lib/graph-layer";
import type { Shown, ShownEdge, ShownNode } from "../lib/graph-layer";
import { GraphLook } from "../lib/graph-look";
import type { Tag } from "../lib/graph-look";
import { GraphSignals } from "../lib/graph-signals";
import { GraphSvg } from "../lib/graph-svg";
import type { Drawing } from "../lib/graph-svg";
import { GraphTour } from "../lib/graph-tour";
import { paramOf, still, store } from "../lib/store";
import GraphPanel from "./GraphPanel.vue";

const props = defineProps<{ data: StudioData }>();
const route = useRoute();
const router = useRouter();

const LAYERS = GraphLayer.LAYERS.map((id) => ({ id, label: GraphLayer.NAMES[id] }));

const layer = computed<Layer>(() => {
    const asked = paramOf(route, "layer");
    const last = Saved.get<string>("layer");
    return GraphLayer.isLayer(asked) ? asked : GraphLayer.isLayer(last) ? last : "l1";
});
const withoutOutside = ref(Saved.get<boolean>("without-outside") ?? false);
const hasOutside = computed(() => GraphLayer.outsideCables(props.data, layer.value).length > 0);
const counts = computed(() =>
    Object.fromEntries(
        LAYERS.map((item) => {
            const lines = props.data.graph.edges.filter((edge) => edge.layer === item.id).length;
            return [item.id, lines - (withoutOutside.value ? GraphLayer.outsideCables(props.data, item.id).length : 0)];
        })
    )
);

function toggleOutside(): void {
    withoutOutside.value = !withoutOutside.value;
    Saved.set("without-outside", withoutOutside.value);
    draw();
}

const container = ref<HTMLElement>();
const signalsCanvas = ref<HTMLCanvasElement>();
let graph: Core | undefined;
let signals: GraphSignals | undefined;

const shown = ref<Shown>({ nodes: [], edges: [] });
const selection = ref(memory.selection);
const selected = computed<{ node?: ShownNode; edge?: ShownEdge }>(() => {
    const picked = selection.value;
    if (picked && "node" in picked) return { node: shown.value.nodes.find((node) => node.id === picked.node) };
    if (picked && "edge" in picked) return { edge: shown.value.edges.find((edge) => edge.id === picked.edge) };
    return {};
});

const layouts = memory.layouts;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

let colors = GraphLook.colors();
const tags = new Map<string, Tag>();

function tagOf(node: ShownNode): Tag {
    const key = `${node.id} ${node.label} ${node.detail[0] ?? ""}`;
    let tag = tags.get(key);
    if (!tag) {
        tag = GraphLook.tag(node, colors);
        tags.set(key, tag);
    }
    return tag;
}

const widthOf = (node: ShownNode) => tagOf(node).width;

/** Calculates the positions on the cables layer first, because the other layers start from them. */
function layOut(name: Layer): void {
    if (name !== "l1") layOut("l1");

    const { nodes, edges } =
        name === layer.value ? shown.value : GraphLayer.of(props.data, name, undefined, { withoutOutside: withoutOutside.value });
    const boxes = nodes.map((node) => ({
        id: node.id,
        label: node.label,
        width: widthOf(node),
        height: tagOf(node).height,
        apart: Boolean(node.apart),
    }));
    layouts.layOut(name, boxes, edges, name === "l1" ? undefined : layouts.places("l1"));
    Saved.set(LAYOUTS_KEY, layouts.kept());
}

function nodeData(node: ShownNode) {
    const tag = tagOf(node);
    return {
        id: node.id,
        label: node.label,
        kind: node.kind,
        level: node.level ?? "",
        gone: Boolean(node.gone),
        width: tag.width,
        height: tag.height,
        shift: tag.shift,
        lift: tag.lift,
        image: tag.image,
        picked: tag.picked,
        touring: tag.touring,
    };
}

function edgeData(edge: ShownEdge) {
    return {
        id: edge.id,
        source: edge.from,
        target: edge.to,
        label: edge.label,
        keys: edge.keys,
        vlans: (edge.vlans ?? []).map((vlan) => vlan.id),
        oneSided: Boolean(edge.oneSided),
        added: Boolean(edge.added),
        gone: Boolean(edge.gone),
    };
}

const GROUP: ShownNode = { id: "group:apart", kind: "outside", label: "No cable in the config", detail: [] };

/** Puts the devices without a cable in a group. */
function group(cy: Core, added: CollectionReturnValue): CollectionReturnValue {
    const apart = new Set(shown.value.nodes.filter((node) => node.apart).map((node) => node.id));
    const title = { ...nodeData(GROUP), kind: "group" };
    const box = cy.getElementById(GROUP.id);
    const fresh = apart.size && box.empty() ? cy.add({ group: "nodes", data: title }) : cy.collection();

    cy.nodes().forEach((node) => {
        const parent = apart.has(node.id()) ? GROUP.id : null;
        if ((node.data("parent") ?? null) !== parent) node.move({ parent });
        if (parent) node.ungrabify();
        else node.grabify();
    });
    if (!apart.size) box.remove();
    return added.union(fresh);
}

/** Shows the layer and keeps the position of each node that stays. */
function draw(arrival?: "network" | "layer"): void {
    if (!graph) return;
    const cy = graph;

    shown.value = GraphLayer.of(props.data, layer.value, store.graphFocus.comparison, { withoutOutside: withoutOutside.value });
    Saved.set("layer", layer.value);
    layOut(layer.value);
    const places = layouts.places(layer.value);

    const nodeIds = new Set(shown.value.nodes.map((node) => node.id));
    const edgeIds = new Set(shown.value.edges.map((edge) => edge.id));
    const coming = still.matches ? undefined : (arrival ?? (cy.elements().nonempty() ? "change" : undefined));
    let fresh = cy.collection();

    cy.batch(() => {
        cy.edges()
            .filter((edge) => !edgeIds.has(edge.id()))
            .remove();
        cy.nodes()
            .filter((node) => !nodeIds.has(node.id()) && node.id() !== GROUP.id)
            .remove();

        const added: ElementDefinition[] = [];

        for (const node of shown.value.nodes) {
            const existing = cy.getElementById(node.id);
            if (existing.empty()) added.push({ group: "nodes", data: nodeData(node), position: { ...places.get(node.id)! } });
            else existing.data(nodeData(node));
        }

        fresh = group(cy, fresh.union(cy.add(added)));

        for (const edge of shown.value.edges) {
            const existing = cy.getElementById(edge.id);
            if (existing.empty()) fresh = fresh.union(cy.add({ group: "edges", data: edgeData(edge) }));
            else existing.data(edgeData(edge));
        }

        if (coming) fresh.addClass("unseen");
    });

    if (arrival === "layer") glideNodes(places);
    if (coming) arrive(fresh, coming);

    if (presenting.value) cy.edges().addClass("heavy");

    const picked = selection.value;
    if (picked && cy.getElementById("node" in picked ? picked.node : picked.edge).empty()) select(undefined);
    else emphasize();
}

function glide(step: (s: number) => void, options: GlideOptions = {}): GraphGlide | undefined {
    if (!still.matches) return new GraphGlide(step, (next) => requestAnimationFrame(next), options);
    step(1);
    options.done?.();
    return undefined;
}

let gliding = new Map<string, { node: NodeSingular; motion: Motion }>();
let nodeGlide: GraphGlide | undefined;

function glideNodes(places: ReadonlyMap<string, Point>): void {
    if (!graph) return;
    const cy = graph;

    const last = nodeGlide;
    last?.stop();
    const moving = new Map<string, { node: NodeSingular; motion: Motion }>();
    cy.nodes().forEach((node) => {
        const to = places.get(node.id());
        if (!to) return;
        const was = gliding.get(node.id());
        const speed = was && last ? GraphGlide.speedAt(was.motion, last.share, last.time) : GraphGlide.AT_REST;
        moving.set(node.id(), { node, motion: { from: { ...node.position(), z: 0 }, to: { ...to, z: 0 }, speed } });
    });
    gliding = moving;

    nodeGlide = glide(
        (s) =>
            cy.batch(() => {
                for (const { node, motion } of moving.values()) {
                    const { x, y } = GraphGlide.at(motion, s, GraphGlide.TIME);
                    if (node.inside()) node.position({ x, y });
                }
            }),
        { since: last?.lastFrame }
    );
}

type ViewGlide = { glide?: GraphGlide; motion: Motion; to: View };
let viewGlide: ViewGlide | undefined;

function glideView(to: View, options: GlideOptions = {}): void {
    if (!graph) return;
    const cy = graph;

    const last = viewGlide;
    const speed = last?.glide ? GraphGlide.speedAt(last.motion, last.glide.share, last.glide.time) : GraphGlide.AT_REST;
    stopView();

    const size = { width: cy.width(), height: cy.height() };
    const time = options.time ?? GraphGlide.TIME;
    const motion = { from: GraphGlide.placeOf({ zoom: cy.zoom(), pan: cy.pan() }, size), to: GraphGlide.placeOf(to, size), speed };
    const going: ViewGlide = { motion, to };
    viewGlide = going;
    going.glide = glide((s) => cy.viewport(GraphGlide.viewAt(GraphGlide.at(motion, s, time), size)), {
        time,
        since: last?.glide?.lastFrame,
        done: () => {
            if (viewGlide === going) viewGlide = undefined;
            options.done?.();
        },
    });
}

function stopView(): void {
    viewGlide?.glide?.stop();
    viewGlide = undefined;
}

const ARRIVAL_CURVE = "ease-out-quint";
const ARRIVAL_TIME = 800;
const LONGEST_RING_WAIT = 110;
const WAIT_FOR_DEVICES = 200;
const LINE_DRAW_TIME = 560;
const LABEL_FADE_TIME = 300;
const DASH_STRETCH = 1.3;
const DASH_EXTRA = 4;

function arrive(fresh: CollectionReturnValue, arrival: "network" | "layer" | "change"): void {
    if (!graph) return;
    const cy = graph;

    const hub = cy.nodes().max((node) => node.degree(false)).ele as NodeSingular | undefined;
    const ring = new Map<string, number>(hub ? [[hub.id(), 0]] : []);
    for (const queue: NodeSingular[] = hub ? [hub] : []; queue.length;) {
        const here = queue.shift()!;
        here.neighborhood()
            .nodes()
            .forEach((other) => {
                if (ring.has(other.id())) return;
                ring.set(other.id(), ring.get(here.id())! + 1);
                queue.push(other);
            });
    }

    const farthest = Math.max(0, ...ring.values()) + 1;
    const step = Math.min(LONGEST_RING_WAIT, ARRIVAL_TIME / farthest);
    const ringOf = (node: NodeSingular) => ring.get(node.id()) ?? farthest;

    fresh.nodes().forEach((node) => {
        node.delay(ringOf(node) * step, () => node.removeClass("unseen"));
    });

    let last = 0;
    fresh.edges().forEach((edge) => {
        const from = ringOf(edge.source());
        const to = ringOf(edge.target());
        const delay = (Math.min(from, to) + 0.5) * step + (arrival === "network" ? 0 : WAIT_FOR_DEVICES);
        last = Math.max(last, delay + LINE_DRAW_TIME + LABEL_FADE_TIME);

        edge.style("text-opacity", 0);
        edge.delay(delay, () => edge.removeClass("unseen"));

        const a = edge.sourceEndpoint();
        const b = edge.targetEndpoint();
        const length = Math.hypot(b.x - a.x, b.y - a.y) * DASH_STRETCH + DASH_EXTRA;
        const hasPlacedEnds = Number.isFinite(length);
        if (arrival === "network" && !edge.data("oneSided") && hasPlacedEnds) {
            edge.style({
                "line-style": "dashed",
                "line-dash-pattern": [length, length],
                "line-dash-offset": from <= to ? length : -length,
            });
            edge.animate({ style: { "line-dash-offset": 0 } }, { duration: LINE_DRAW_TIME, easing: ARRIVAL_CURVE });
        } else edge.delay(GraphLook.FADE);

        edge.animate(
            { style: { "text-opacity": 1 } },
            { duration: LABEL_FADE_TIME, complete: () => edge.removeStyle("text-opacity line-style line-dash-pattern line-dash-offset") }
        );
    });

    if (signals && arrival !== "change") signals.showFrom = performance.now() + last;
}

function select(next: typeof memory.selection): void {
    selection.value = next;
    memory.selection = next;
    delete store.graphFocus.path;
    if (next) delete store.graphFocus.vlan;
    emphasize();
}

let hovered: string | undefined;
let touring: string | undefined;

function emphasize(): void {
    if (!graph) return;
    const cy = graph;

    const picked = selection.value;
    const { path, vlan } = store.graphFocus;
    const focus = hovered ?? touring ?? (picked && "node" in picked ? picked.node : undefined);
    const pickedEdge = picked && "edge" in picked ? cy.edges().filter((edge) => edge.id() === picked.edge) : undefined;

    let litEdges: EdgeCollection | undefined = pickedEdge;
    if (focus) litEdges = cy.getElementById(focus).connectedEdges();
    else if (path?.length) litEdges = cy.edges().filter((edge) => (edge.data("keys") as string[]).some((key) => path.includes(key)));
    else if (vlan !== undefined && layer.value === "l2")
        litEdges = cy.edges().filter((edge) => (edge.data("vlans") as number[]).includes(vlan));
    const litNodes = litEdges?.connectedNodes().union(focus ? cy.getElementById(focus) : cy.collection());

    cy.batch(() => {
        cy.elements().removeClass("lit dim picked touring");
        if (picked) cy.getElementById("node" in picked ? picked.node : picked.edge).addClass("picked");
        if (touring && !hovered) cy.getElementById(touring).addClass("touring");
        if (!litEdges || !litNodes) return;

        cy.elements().not(litEdges).not(litNodes).not('[kind = "group"]').addClass("dim");
        litEdges.not(".picked").addClass("lit");
    });
}

function signalColors() {
    const colors = GraphLook.colors();
    return { dot: colors.link, lit: colors.yellow, ring: colors.navy, added: colors.ok };
}

function moveSignals(): void {
    if (still.matches) signals?.stop();
    else signals?.start();
}

function framing(ids: readonly string[], padding: number, readable = false): View | undefined {
    if (!graph) return undefined;

    const places = layouts.places(layer.value);
    const boxes = ids.flatMap((id) => {
        const point = places.get(id);
        const node = shown.value.nodes.find((candidate) => candidate.id === id);
        return point && node ? [{ ...point, width: widthOf(node), height: tagOf(node).height }] : [];
    });
    const linesOf = (id: string) => shown.value.edges.filter((edge) => edge.from === id || edge.to === id).length;
    const busiest = [...ids].sort((a, b) => linesOf(b) - linesOf(a))[0];

    return GraphFraming.of(
        boxes,
        { width: graph.width(), height: graph.height() },
        { padding, smallestZoom: graph.minZoom(), readableAt: readable && busiest ? places.get(busiest) : undefined }
    );
}

const LAYER_PADDING = 60;
const LIT_PADDING = 90;

function fit(): void {
    const view = framing(
        shown.value.nodes.map((node) => node.id),
        LAYER_PADDING
    );
    if (view) glideView(view);
}

function frameLayer(glides = false): void {
    if (!graph) return;

    const left = memory.views.get(layer.value);
    const view =
        left ??
        framing(
            shown.value.nodes.map((node) => node.id),
            LAYER_PADDING,
            true
        );
    if (!view) return;

    if (glides) return glideView(view);
    stopView();
    graph.viewport(view);
}

function keepView(name: Layer): void {
    if (graph && !presenting.value) memory.views.set(name, viewGlide?.to ?? { zoom: graph.zoom(), pan: { ...graph.pan() } });
}

function layOutAgain(): void {
    layouts.forget(layer.value);
    layOut(layer.value);
    glideNodes(layouts.places(layer.value));
    fit();
}

function remember(node: NodeSingular): void {
    layouts.places(layer.value).set(node.id(), { ...node.position() });
    Saved.set(LAYOUTS_KEY, layouts.kept());
}

const fileName = (extension: string) => `${props.data.project}-${GraphLayer.NAMES[layer.value].toLowerCase()}.${extension}`;

function saveImage(): void {
    if (!graph) return;
    const png = graph.png({ output: "blob", full: true, scale: 2, bg: css("--bg") }) as unknown as Blob;
    Export.save(fileName("png"), png);
}

const CYTOSCAPE_DOTS = [1, 1];

function placeOf(node: NodeSingular): { x: number; y: number; width: number; height: number; titleAbove?: true } {
    if (node.data("kind") !== "group") return { ...node.position(), width: node.width(), height: node.height() };

    const { x1, y1, w, h } = node.boundingBox({ includeLabels: false });
    return { x: x1 + w / 2, y: y1 + h / 2, width: w, height: h, titleAbove: true };
}

function saveSvg(): void {
    if (!graph) return;
    const box = graph.elements().boundingBox({});
    const size = (value: string) => parseFloat(value) || 0;
    const dashOf = (style: string, pattern: string) =>
        style === "dotted" ? CYTOSCAPE_DOTS : style === "dashed" ? pattern.split(/\s+/).map(size) : [];

    const drawing: Drawing = {
        box: { x: box.x1, y: box.y1, width: box.w, height: box.h },
        background: css("--bg"),
        font: css("--font"),
        nodes: [...graph.nodes('[kind = "group"]').toArray(), ...graph.nodes('[kind != "group"]').toArray()].map((node) => ({
            ...placeOf(node as NodeSingular),
            label: String(node.data("label")),
            fill: node.style("background-color"),
            stroke: node.style("border-color"),
            strokeWidth: size(node.style("border-width")),
            dash: dashOf(node.style("border-style"), node.style("border-dash-pattern")),
            color: node.style("color"),
            fontSize: size(node.style("font-size")),
            fontFamily: node.style("font-family"),
            fontWeight: node.style("font-weight"),
            opacity: Number(node.style("opacity")),
            ...(node.data("kind") === "device"
                ? {
                      device: {
                          frame: node.hasClass("touring") ? colors.navy : colors.edge,
                          lit: node.hasClass("picked") ? colors.yellow : undefined,
                          sub: shown.value.nodes.find((candidate) => candidate.id === node.id())?.detail[0] ?? "",
                          subColor: node.hasClass("touring") ? "#2a3550" : colors.muted,
                          mono: colors.mono,
                      },
                  }
                : {}),
        })),
        edges: graph.edges().map((edge) => {
            const control = edge.controlPoints()?.[0];
            return {
                from: edge.sourceEndpoint(),
                to: edge.targetEndpoint(),
                ...(control ? { control } : {}),
                middle: edge.midpoint(),
                label: String(edge.data("label") ?? ""),
                color: edge.style("line-color"),
                width: size(edge.style("width")),
                dash: dashOf(edge.style("line-style"), edge.style("line-dash-pattern")),
                labelColor: edge.style("color"),
                fontSize: size(edge.style("font-size")),
                opacity: Number(edge.style("opacity")),
            };
        }),
    };

    Export.save(fileName("svg"), new Blob([GraphSvg.of(drawing)], { type: "image/svg+xml" }));
}

const PRESENT_KEY = "circuit-studio-present";

const remembered = (): boolean => {
    try {
        return localStorage.getItem(PRESENT_KEY) === "on";
    } catch {
        return false;
    }
};

const presenting = ref(remembered());
const caption = ref<{ title: string; detail: string }>();
let tourStep = 0;
let tour: ReturnType<typeof setInterval> | undefined;
let leaving: ReturnType<typeof setTimeout> | undefined;
let dragging = false;
let resizing: ResizeObserver | undefined;

function light(node: NodeSingular | undefined): void {
    if (!graph) return;
    touring = node?.id();
    emphasize();
    pulse(node);

    if (node) {
        const detail = props.data.graph.nodes.find((candidate) => candidate.id === node.id())?.detail[0];
        caption.value = {
            title: String(node.data("label")),
            detail: [detail, GraphLayer.count(layer.value, node.connectedEdges().length)].filter(Boolean).join(", "),
        };
    } else {
        const devices = graph.nodes('[kind = "device"][!gone]').length;
        caption.value = {
            title: GraphLayer.NAMES[layer.value],
            detail: `${devices} ${devices === 1 ? "device" : "devices"}, ${GraphLayer.count(layer.value, graph.edges().length)}`,
        };
    }
}

const TOUR_GLIDE = 1100;

function frameLit(time = GraphGlide.TIME): void {
    if (!graph) return;
    const ids = touring
        ? graph
              .getElementById(touring)
              .closedNeighborhood()
              .nodes()
              .map((node) => node.id())
        : shown.value.nodes.map((node) => node.id);
    const view = framing(ids, LIT_PADDING);
    if (view) glideView(view, { time, done: drift });
}

let pulsing: NodeSingular | undefined;

function pulse(node: NodeSingular | undefined): void {
    if (pulsing?.inside()) {
        pulsing.stop(true);
        pulsing.removeStyle("outline-offset outline-opacity");
    }
    pulsing = node;
    if (!node || still.matches) return;

    const ring = () => {
        if (pulsing !== node || !node.inside()) return;
        node.style({ "outline-offset": 4, "outline-opacity": 1 });
        node.animate(
            { style: { "outline-offset": 22, "outline-opacity": 0 } },
            { duration: 1800, easing: "ease-out-quint", complete: ring }
        );
    };
    ring();
}

const DRIFT_TIME = 7000;
const DRIFT_AWAY = { zoom: 1.03, x: 16, y: 10 };
const DRIFT_TURN = 2.4;

function drift(): void {
    if (!graph || !presenting.value || still.matches || hovered || dragging || viewGlide) return;
    const cy = graph;

    const base = { zoom: cy.zoom(), pan: { ...cy.pan() } };
    const angle = tourStep * DRIFT_TURN + layer.value.length;
    const center = { x: cy.width() / 2, y: cy.height() / 2 };
    const away = {
        zoom: base.zoom * DRIFT_AWAY.zoom,
        pan: {
            x: center.x - (center.x - base.pan.x) * DRIFT_AWAY.zoom + Math.cos(angle) * DRIFT_AWAY.x,
            y: center.y - (center.y - base.pan.y) * DRIFT_AWAY.zoom + Math.sin(angle) * DRIFT_AWAY.y,
        },
    };

    glideView(away, { time: DRIFT_TIME, done: () => glideView(base, { time: DRIFT_TIME, done: drift }) });
}

const TURN_TIME = 6000;
const LAYER_TIME = 2600;

const nextLayer = (): Layer => GraphTour.nextLayer(layer.value, counts.value);

function tourNext(): void {
    if (!graph || document.hidden || hovered || dragging || leaving) return;

    const devices = graph.nodes('[kind = "device"][!gone]').toArray() as NodeSingular[];
    const busiest = GraphTour.busiest(
        devices,
        (node) => node.degree(false),
        (node) => String(node.data("label"))
    );

    tourStep += 1;
    const next = busiest[tourStep - 1];
    if (next || nextLayer() === layer.value) {
        if (!next) tourStep = 0;
        light(next);
        frameLit(TOUR_GLIDE);
        return;
    }

    tourStep = 0;
    light(undefined);
    frameLit(TOUR_GLIDE);
    const following = nextLayer();
    leaving = setTimeout(() => {
        leaving = undefined;
        if (presenting.value) void router.replace({ name: "layer", params: { layer: following } });
    }, LAYER_TIME);
}

function restartTour(): void {
    clearInterval(tour);
    clearTimeout(leaving);
    leaving = undefined;
    tourStep = 0;
    if (presenting.value) tour = setInterval(tourNext, TURN_TIME);
}

function showPresenting(): void {
    document.body.classList.toggle("presenting", presenting.value);
    if (signals) signals.presenting = presenting.value;
    touring = undefined;
    pulse(undefined);
    select(undefined);
    graph?.edges().removeClass("heavy");
    caption.value = undefined;
    restartTour();

    void nextTick(() => {
        followCanvas();
        if (!presenting.value) return fit();
        graph?.edges().addClass("heavy");
        light(undefined);
        frameLit();
    });
}

let canvasCorner: Point | undefined;

function cornerWithoutTransforms(element: HTMLElement): Point {
    const point = { x: 0, y: 0 };
    for (let at: HTMLElement | null = element; at; at = at.offsetParent as HTMLElement | null) {
        point.x += at.offsetLeft;
        point.y += at.offsetTop;
    }
    return point;
}

/** Keeps the drawing at the same position on the screen when the canvas moves. */
function followCanvas(): void {
    if (!graph || !container.value) return;
    graph.resize();

    const now = cornerWithoutTransforms(container.value);
    if (canvasCorner && (canvasCorner.x !== now.x || canvasCorner.y !== now.y)) {
        stopView();
        graph.panBy({ x: canvasCorner.x - now.x, y: canvasCorner.y - now.y });
    }
    canvasCorner = now;
}

function togglePresenting(): void {
    const on = !presenting.value;
    if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => undefined);
    if (!on && document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);

    presenting.value = on;
    try {
        localStorage.setItem(PRESENT_KEY, on ? "on" : "off");
    } catch {}
    showPresenting();
}

function onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, select, textarea") || event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === "p" || (event.key === "Escape" && presenting.value)) return togglePresenting();
    if (event.key === "Escape") return select(undefined);

    const chosen = GraphLayer.LAYERS[Number(event.key) - 1];
    if (chosen) void router.push({ name: "layer", params: { layer: chosen } });
}

function restyle(): void {
    if (!graph) return;
    colors = GraphLook.colors();
    tags.clear();
    graph.style(GraphLook.style(colors, still.matches));
    draw();
    signals?.recolor(signalColors());
    moveSignals();
}

const scheme = matchMedia("(prefers-color-scheme: dark)");

function pick(id: string): void {
    store.graphFocus.device = id.replace(/^device:/, "");
}

const deviceList = computed(() =>
    shown.value.nodes.filter((node) => node.kind === "device" && !node.gone).sort((a, b) => a.label.localeCompare(b.label))
);

onMounted(() => {
    graph = cytoscape({
        container: container.value,
        minZoom: 0.2,
        maxZoom: 3,
        autounselectify: true,
        style: GraphLook.style(colors, still.matches),
    });

    graph.on("tap", "node", (event) => select({ node: event.target.id() }));
    graph.on("tap", "edge", (event) => select({ edge: event.target.id() }));
    graph.on("tap", (event) => {
        if (event.target === graph) select(undefined);
    });
    graph.on("dbltap", 'node[kind = "device"][!gone]', (event) => {
        void router.push({ name: "device", params: { name: String(event.target.data("label")) } });
    });
    graph.on("dragfree", "node", (event) => remember(event.target));

    graph.on("mouseover", "node", (event) => {
        hovered = event.target.id();
        emphasize();
        if (presenting.value) stopView();
        if (container.value) container.value.style.cursor = "pointer";
    });
    graph.on("mouseout", "node", () => {
        hovered = undefined;
        emphasize();
        drift();
        if (container.value) container.value.style.cursor = "";
    });
    graph.on("grab", "node", () => (dragging = true));
    graph.on("free", "node", () => {
        dragging = false;
        drift();
    });
    resizing = new ResizeObserver(() => {
        followCanvas();
        if (presenting.value) frameLit();
    });
    if (container.value) resizing.observe(container.value);
    addEventListener("resize", followCanvas);
    addEventListener("keydown", onKey);

    if (signalsCanvas.value) signals = new GraphSignals(graph, signalsCanvas.value, signalColors());
    moveSignals();
    still.addEventListener("change", restyle);
    scheme.addEventListener("change", restyle);

    graph.on("tapstart", stopView);
    container.value?.addEventListener("wheel", stopView, { capture: true, passive: true });
    graph.on("drag", "node", (event) => gliding.delete(event.target.id()));

    draw(memory.arrived || !props.data.devices.length ? undefined : "network");
    memory.arrived = true;

    void document.fonts.ready.then(() => {
        tags.clear();
        draw();
    });
    frameLayer();
    showDevice();
    if (presenting.value) showPresenting();
});

function showDevice(): void {
    const name = store.graphFocus.device;
    if (!name || !graph) return;
    delete store.graphFocus.device;

    const node = graph.getElementById(`device:${name}`);
    if (node.empty()) return;

    select({ node: node.id() });
    const zoom = graph.zoom();
    const place = layouts.places(layer.value).get(node.id()) ?? node.position();
    glideView(GraphFraming.around(place, { width: graph.width(), height: graph.height() }, zoom));
}

onBeforeUnmount(() => {
    keepView(layer.value);
    nodeGlide?.stop();
    stopView();
    clearInterval(tour);
    clearTimeout(leaving);
    resizing?.disconnect();
    removeEventListener("resize", followCanvas);
    removeEventListener("keydown", onKey);
    still.removeEventListener("change", restyle);
    scheme.removeEventListener("change", restyle);
    signals?.stop();
    document.body.classList.remove("presenting");
    graph?.destroy();
    graph = undefined;
});

watch(layer, (_next, last) => {
    keepView(last);
    if (selection.value && "edge" in selection.value) select(undefined);

    delete store.graphFocus.path;
    delete store.graphFocus.vlan;
    draw("layer");
    if (presenting.value) showPresenting();
    else frameLayer(true);
});

watch(
    () => props.data,
    () => draw()
);

watch(() => [store.data, store.error], followCanvas, { flush: "post" });

watch(
    () => [store.graphFocus.path, store.graphFocus.vlan],
    () => emphasize()
);
watch(
    () => store.graphFocus.comparison,
    () => draw()
);
watch(
    () => store.graphFocus.device,
    () => showDevice()
);
</script>

<template>
    <section class="view">
        <div class="toolbar">
            <nav aria-label="Layers">
                <RouterLink
                    v-for="(item, index) in LAYERS"
                    :key="item.id"
                    :to="{ name: 'layer', params: { layer: item.id } }"
                    :aria-current="layer === item.id ? 'page' : undefined"
                    :title="`Press ${index + 1}`"
                >
                    {{ item.label }} <small>{{ counts[item.id] }}</small>
                </RouterLink>
            </nav>
            <div class="actions">
                <button @click="fit">Fit</button>
                <button title="Removes the positions that you set on this layer" @click="layOutAgain">Reset the layout</button>
                <button
                    v-if="hasOutside"
                    :aria-pressed="!withoutOutside"
                    title="Shows the equipment that is not in the project"
                    @click="toggleOutside"
                >
                    External equipment
                </button>
                <button @click="saveImage">Save PNG</button>
                <button @click="saveSvg">Save SVG</button>
                <button :aria-pressed="presenting" title="Press P" @click="togglePresenting">Presentation</button>
            </div>
        </div>
        <div class="stage">
            <div class="board">
                <div ref="container" class="canvas" role="img" :aria-label="`The network, ${GraphLayer.NAMES[layer]} layer`"></div>
                <canvas ref="signalsCanvas" class="signals" aria-hidden="true"></canvas>
                <nav class="device-list" aria-label="Devices on this layer">
                    <p>Devices</p>
                    <button
                        v-for="node in deviceList"
                        :key="node.id"
                        type="button"
                        :aria-pressed="selected.node?.id === node.id"
                        @click="pick(node.id)"
                    >
                        {{ node.label }}
                    </button>
                </nav>
            </div>
            <p v-if="presenting && caption" class="present-caption">
                <strong>{{ caption.title }}</strong><span>{{ caption.detail }}</span>
            </p>
            <button v-if="presenting" class="present-exit" title="Press Esc" @click="togglePresenting">Stop the presentation</button>
            <GraphPanel :data="data" :layer="layer" :shown="shown" :selected="selected" @select="select" />
        </div>
    </section>
</template>

<style scoped>
.board {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
}

.canvas,
.signals {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
}

.signals {
    pointer-events: none;
}

.device-list {
    position: absolute;
    top: 12px;
    left: 12px;
    display: grid;
    gap: 4px;
    max-height: calc(100% - 24px);
    overflow: auto;
    padding: 10px;
    border: 2px solid var(--text);
    border-radius: 2px;
    background: var(--surface);
    clip-path: inset(50%);
    opacity: 0;
}

.device-list:focus-within {
    clip-path: none;
    opacity: 1;
}

.device-list p {
    margin: 0 0 4px;
    font-size: 11px;
    font-weight: 700;
    font-stretch: 115%;
    letter-spacing: 0.1em;
    text-transform: uppercase;
}

.device-list button {
    min-height: 30px;
    justify-content: flex-start;
    text-align: left;
}

@media (max-width: 760px) {
    .board {
        flex: 1 1 auto;
        width: 100%;
        min-height: 320px;
    }
}
</style>
