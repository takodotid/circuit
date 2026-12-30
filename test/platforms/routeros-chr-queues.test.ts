import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Ssh } from "../../src/transport/ssh";

const edgeChr = process.env.CIRCUIT_TEST_CHR;
const cpeChr = process.env.CIRCUIT_TEST_CHR_B;
const hostChr = process.env.CIRCUIT_TEST_CHR_C;
const password = process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-queues-")));

const TEST_MS = 300_000;

const HOST = "198.51.100.2";

const CLASSES = {
    network: { address: "203.0.113.1", dscp: "cs6", kbps: 40 },
    voice: { address: "203.0.113.2", dscp: "ef", kbps: 80 },
    video: { address: "203.0.113.3", dscp: "af41", kbps: 256 },
    "best-effort": { address: "203.0.113.4", dscp: "cs0", kbps: 256 },
    bulk: { address: "203.0.113.5", dscp: "cs1", kbps: 200 },
} as const;
type ClassName = keyof typeof CLASSES;

const RATE = 400;
const MAX = { network: 60, voice: 100 } as const;
const SHARES = { video: 40, "best-effort": 50, bulk: 10 } as const;

const SEND_SECONDS = 30;
const FILL_MS = 8000;
const COUNT_SECONDS = 10;
const KBIT = 1000;
const BITS_PER_BYTE = 8;
const PERCENT = 100;

const DEFAULT_DEPTH = 10;
const DEPTH = 100;
const RED = { min: 20, max: 50 } as const;

const MARGIN = 0.25;

type Link = "port" | "lag" | "vlan";

const queue = (iface: string, name?: ClassName) => (name ? `${iface}-uplink-${name}` : `${iface}-uplink`);

function circuit(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync("bun", [join(repo, "src", "cli", "index.ts"), ...args], {
        cwd: folder,
        encoding: "utf8",
        env: { ...process.env, OPERATOR_PASSWORD: password },
    });
    const output = `${run.stdout}${run.stderr}`;
    console.log(`$ circuit ${args.join(" ")}\n${output}`);
    return { status: run.status, output };
}

async function onChr(chr: string, command: string): Promise<string> {
    const [host, port] = chr.split(":");
    const client = await Ssh.connect({ host: host!, port: Number(port), user: "operator+ct", password: () => password });
    try {
        const output = await Ssh.exec(client, command);
        console.log(`$ ${chr} ${command}\n${output}`);
        return output;
    } finally {
        client.end();
    }
}

function write(path: string, text: string): void {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
}

function writeDevice(name: string, chr: string, groups: string): void {
    const [host, port] = chr.split(":");
    write(
        `sites/lab/${name}.ts`,
        `import { lab } from "../../circuit";

export default lab.device({
    name: "${name}",
    site: "lab",
    platform: "routeros",
    model: "CHR",
    connection: { host: "${host}", port: ${port}, user: "operator" },
    system: { users: { operator: { role: "admin", password: secret("OPERATOR_PASSWORD") } } },
    ${groups}
});
`
    );
}

type Extra = { queues?: Partial<Record<ClassName, string>>; marking?: readonly string[] };

function writeEdge(link: Link, scheduled: boolean, extra: Extra = {}): void {
    const scheduler = scheduled ? `, scheduler: "uplink"` : "";
    const addresses = `addresses: ["198.51.100.1/30", "2001:db8:3::1/64"]`;
    const port = {
        port: `{ description: "host-01", ${addresses}${scheduler} }`,
        lag: `{ description: "host-01", in_lag: "host" }`,
        vlan: `{ description: "host-01", access_vlan: "hosts" }`,
    }[link];
    const other = {
        port: "",
        lag: `lag: { host: { mode: "static", ${addresses}${scheduler} } },`,
        vlan: `vlan_interface: { hosts: { vlan: "hosts", ${addresses}${scheduler} } },`,
    }[link];
    const marking = [
        ...(extra.marking ?? []),
        ...Object.values(CLASSES)
            .filter(({ dscp }) => dscp !== "cs0")
            .map(({ address, dscp }) => `{ if: { dst: "${address}/32" }, then: { dscp: "${dscp}" } }`),
    ];
    const more = (name: ClassName) => (extra.queues?.[name] ? `, ${extra.queues[name]}` : "");
    const queues = `classes: {
            network: { dscp: ["cs6", "cs7"] },
            voice: { dscp: ["ef"] },
            video: { dscp: ["af41", "af42", "af43"] },
            "best-effort": { dscp: ["cs0"] },
            bulk: { dscp: ["cs1", "le"] },
        },
        default_class: "best-effort",
        schedulers: {
            uplink: {
                rate: "${RATE}k",
                queues: [
                    { class: "network", priority: "strict", max: "${MAX.network}k"${more("network")} },
                    { class: "voice", priority: "strict", max: "${MAX.voice}k"${more("voice")} },
                    { class: "video", share: ${SHARES.video}${more("video")} },
                    { class: "best-effort", share: ${SHARES["best-effort"]}${more("best-effort")} },
                    { class: "bulk", share: ${SHARES.bulk}${more("bulk")} },
                ],
            },
        },`;

    writeDevice(
        "edge-01",
        edgeChr!,
        `management: { allow: ["10.0.0.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.0.1/24"] },
            "virtual-2": { description: "cpe-01", addresses: ["192.0.2.1/30", "2001:db8:2::1/64"], qos_trust: ["dscp"] },
            "virtual-3": ${port},
        },
        ${other}
    },
    switching: { vlans: { hosts: { id: 10 } } },
    routing: { static_routes: [{ prefix: "203.0.113.0/29", next_hop: "${HOST}" }] },
    qos: {
        marking: [${marking.join(", ")}],
        ${scheduled ? queues : ""}
    },`
    );
}

type Counted = Record<ClassName, { kbps: number; dropped: number }>;

async function load(iface: string, kbps: Partial<Record<ClassName, number>> = {}): Promise<{ counted: Counted; ef: number; cs0: number }> {
    const names = Object.keys(CLASSES) as ClassName[];
    const sending = names.map((name) =>
        onChr(
            cpeChr!,
            `/tool bandwidth-test address=${CLASSES[name].address} direction=transmit protocol=udp local-tx-speed=${kbps[name] ?? CLASSES[name].kbps}k duration=${SEND_SECONDS}s`
        )
    );
    await Bun.sleep(FILL_MS);

    const get = (name: ClassName, field: string) => `[/queue tree get [find name=${queue(iface, name)}] ${field}]`;
    const before = names.map((name) => `:local b${names.indexOf(name)} ${get(name, "bytes")}`).join("; ");
    const after = names
        .map((name, index) => `:put ("${name} " . (${get(name, "bytes")} - $b${index}) . " " . ${get(name, "dropped")})`)
        .join("; ");
    const [printed, ef, cs0] = await Promise.all([
        onChr(edgeChr!, `${before}; :delay ${COUNT_SECONDS}s; ${after}`),
        onChr(cpeChr!, `/ping ${HOST} count=10 interval=500ms dscp=46`),
        onChr(cpeChr!, `/ping ${HOST} count=10 interval=500ms dscp=0`),
    ]);
    await Promise.all(sending);

    const counted = Object.fromEntries(
        [...printed.matchAll(/^(\S+) (\d+) (\d+)$/gm)].map(([, name, bytes, dropped]) => [
            name,
            { kbps: (Number(bytes) * BITS_PER_BYTE) / COUNT_SECONDS / KBIT, dropped: Number(dropped) },
        ])
    ) as Counted;
    console.log(`counted on ${iface}: ${JSON.stringify(counted)}`);
    return { counted, ef: milliseconds(ef), cs0: milliseconds(cs0) };
}

async function fill(name: ClassName): Promise<{ held: number; dropped: number }> {
    const sending = onChr(
        cpeChr!,
        `/tool bandwidth-test address=${CLASSES[name].address} direction=transmit protocol=udp local-tx-speed=${2 * RATE}k duration=${SEND_SECONDS}s`
    );
    await Bun.sleep(FILL_MS);

    const get = (field: string) => `[/queue tree get [find name=${queue("ether3", name)}] ${field}]`;
    const printed = await onChr(
        edgeChr!,
        `:local d ${get("dropped")}; :for i from=1 to=${COUNT_SECONDS} do={ :put ("held " . ${get("queued-packets")}); :delay 1s }; :put ("dropped " . (${get("dropped")} - $d))`
    );
    await sending;

    const held = Math.max(...[...printed.matchAll(/^held (\d+)$/gm)].map(([, count]) => Number(count)));
    const dropped = Number(/^dropped (\d+)$/m.exec(printed)?.[1]);
    console.log(`${name} held at most ${held} packets, and dropped ${dropped}`);
    return { held, dropped };
}

async function packets(iface: string, name: ClassName): Promise<number> {
    return Number(await onChr(edgeChr!, `:put [/queue tree get [find name=${queue(iface, name)}] packets]`));
}

function milliseconds(output: string): number {
    const rtt = /avg-rtt=(?:(\d+)ms)?(?:(\d+)us)?/.exec(output);
    if (!rtt) return Number.POSITIVE_INFINITY;
    return Number(rtt[1] ?? 0) + Number(rtt[2] ?? 0) / KBIT;
}

function apply(): void {
    circuit("diff", "edge-01");
    expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
    expect(circuit("diff", "edge-01").status).toBe(0);
}

describe.skipIf(!edgeChr || !cpeChr || !hostChr)("A CHR schedules the packets that go out of an interface by their class", () => {
    beforeAll(() => {
        write("circuit.ts", `export const lab = circuit({ sites: { lab: { description: "Three CHRs, linked port to port." } } });\n`);

        writeEdge("port", true);
        writeDevice(
            "cpe-01",
            cpeChr!,
            `management: { allow: ["10.0.1.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.1.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ["192.0.2.2/30", "2001:db8:2::2/64"] },
        },
    },
    routing: {
        static_routes: [
            { prefix: "198.51.100.0/30", next_hop: "192.0.2.1" },
            { prefix: "203.0.113.0/29", next_hop: "192.0.2.1" },
            { prefix: "2001:db8:3::/64", next_hop: "2001:db8:2::1" },
        ],
    },`
        );
        writeDevice(
            "host-01",
            hostChr!,
            `management: { allow: ["10.0.2.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "virtual-1": { description: "Management", addresses: ["10.0.2.1/24"] },
            "virtual-2": { description: "edge-01", addresses: ["${HOST}/30", "2001:db8:3::2/64"] },
        },
        loopback: { loopback: { addresses: ${JSON.stringify(Object.values(CLASSES).map(({ address }) => `${address}/32`))} } },
    },
    routing: {
        static_routes: [
            { prefix: "192.0.2.0/30", next_hop: "198.51.100.1" },
            { prefix: "2001:db8:2::/64", next_hop: "2001:db8:3::1" },
        ],
    },`
        );
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "The apply sets the marks and the queues, and then the diff has no changes",
        async () => {
            for (const device of ["cpe-01", "host-01"]) {
                expect(circuit("apply", device, "--confirm").status).toBe(0);
                expect(circuit("diff", device).status).toBe(0);
            }
            apply();
            circuit("exec", "edge-01", "/queue tree print detail");
            circuit("exec", "edge-01", "/ip firewall mangle print detail");

            await onChr(hostChr!, "/tool bandwidth-server set enabled=yes authenticate=no");
        },
        TEST_MS
    );

    test(
        "When the traffic is more than the rate, each class is in its queue. The strict queues go first, and the weighted queues share the remaining rate",
        async () => {
            const { counted, ef, cs0 } = await load("ether3");
            for (const name of Object.keys(CLASSES) as ClassName[]) expect(counted[name].kbps).toBeGreaterThan(0);

            for (const name of ["network", "voice"] as const) expect(counted[name].kbps).toBeGreaterThan(CLASSES[name].kbps * (1 - MARGIN));

            const left = RATE - MAX.network - MAX.voice;
            for (const name of ["video", "best-effort", "bulk"] as const) {
                expect(counted[name].kbps).toBeGreaterThan((left * SHARES[name] * (1 - MARGIN)) / PERCENT);
                expect(counted[name].dropped).toBeGreaterThan(0);
            }
            expect(counted["best-effort"].kbps).toBeGreaterThan(counted.video.kbps);
            expect(counted.video.kbps).toBeGreaterThan(counted.bulk.kbps);

            const sent = Object.values(counted).reduce((sum, { kbps }) => sum + kbps, 0);
            expect(sent).toBeGreaterThan(RATE * (1 - MARGIN));
            expect(sent).toBeLessThan(RATE * (1 + MARGIN));

            expect(ef).toBeLessThan(cs0);
        },
        TEST_MS
    );

    test(
        "A strict queue sends a maximum of its max rate, and discards the other packets",
        async () => {
            const { counted } = await load("ether3", { voice: 2 * MAX.voice });
            expect(counted.voice.kbps).toBeLessThan(MAX.voice * (1 + MARGIN));
            expect(counted.voice.kbps).toBeGreaterThan(MAX.voice * (1 - MARGIN));
            expect(counted.voice.dropped).toBeGreaterThan(0);
        },
        TEST_MS
    );

    test(
        "An IPv6 packet, and a packet from the router, go into the queue of their class",
        async () => {
            const video = await packets("ether3", "video");
            const voice = await packets("ether3", "voice");

            await onChr(cpeChr!, "/ipv6 firewall mangle add chain=output protocol=icmpv6 action=change-dscp new-dscp=34 comment=af41");
            await onChr(cpeChr!, "/ping 2001:db8:3::2 count=6");
            await onChr(cpeChr!, "/ipv6 firewall mangle remove [find comment=af41]");
            await onChr(edgeChr!, `/ping ${HOST} count=6 dscp=46`);

            expect(await packets("ether3", "video")).toBeGreaterThanOrEqual(video + 4);
            expect(await packets("ether3", "voice")).toBeGreaterThanOrEqual(voice + 4);
        },
        TEST_MS
    );

    test(
        "The class of a marking rule puts packets in the queue of that class, and the packets keep their DSCP",
        async () => {
            const target = CLASSES["best-effort"].address;
            writeEdge("port", true, { marking: [`{ if: { dst: ["${target}/32", "2001:db8:3::2/128"] }, then: { class: "video" } }`] });
            apply();
            const video = await packets("ether3", "video");

            await onChr(
                hostChr!,
                `/ip firewall mangle add chain=prerouting action=passthrough protocol=icmp dscp=0 dst-address=${target} comment=cs0`
            );
            await onChr(
                hostChr!,
                "/ipv6 firewall mangle add chain=prerouting action=passthrough protocol=icmpv6 dscp=0 dst-address=2001:db8:3::2/128 comment=cs0"
            );
            await onChr(cpeChr!, `/ping ${target} count=6`);
            await onChr(cpeChr!, "/ping 2001:db8:3::2 count=6");
            const unmarked = await Promise.all(
                ["/ip", "/ipv6"].map(async (family) =>
                    Number(await onChr(hostChr!, `:put [${family} firewall mangle get [find comment=cs0] packets]`))
                )
            );
            for (const family of ["/ip", "/ipv6"]) await onChr(hostChr!, `${family} firewall mangle remove [find comment=cs0]`);

            expect(await packets("ether3", "video")).toBeGreaterThanOrEqual(video + 8);
            for (const count of unmarked) expect(count).toBeGreaterThanOrEqual(4);

            writeEdge("port", true);
            apply();
        },
        TEST_MS
    );

    test(
        "The depth of a queue sets the quantity of packets that it holds, and RED discards packets before the queue is full",
        async () => {
            const short = await fill("best-effort");
            expect(short.held).toBeLessThanOrEqual(DEFAULT_DEPTH);
            expect(short.dropped).toBeGreaterThan(0);

            writeEdge("port", true, { queues: { "best-effort": `depth_packets: ${DEPTH}` } });
            apply();
            const deep = await fill("best-effort");
            expect(deep.held).toBeGreaterThan(DEPTH * (1 - MARGIN));
            expect(deep.dropped).toBeGreaterThan(0);

            writeEdge("port", true, {
                queues: {
                    "best-effort": `depth_packets: ${DEPTH}, red: { min_threshold_percent: ${RED.min}, max_threshold_percent: ${RED.max} }`,
                },
            });
            apply();
            const red = await fill("best-effort");
            expect(red.held).toBeLessThan((DEPTH * RED.max * (1 + MARGIN)) / PERCENT);
            expect(red.dropped).toBeGreaterThan(0);

            writeEdge("port", true);
            apply();
            expect((await onChr(edgeChr!, `:put [:len [/queue type find name~"^ether3-uplink"]]`)).trim()).toBe("0");
            expect((await fill("best-effort")).held).toBeLessThanOrEqual(DEFAULT_DEPTH);
        },
        TEST_MS
    );

    test(
        "A LAG accepts a scheduler, as a port does",
        async () => {
            writeEdge("lag", true);
            apply();
            await onChr(cpeChr!, `/ping ${HOST} count=2`);

            const { counted } = await load("host");
            for (const name of Object.keys(CLASSES) as ClassName[]) expect(counted[name].kbps).toBeGreaterThan(0);
            expect(counted.voice.kbps).toBeGreaterThan(CLASSES.voice.kbps * (1 - MARGIN));
        },
        TEST_MS
    );

    test(
        "Without the scheduler, the apply removes the queues and their marks",
        async () => {
            writeEdge("port", false);
            const planned = circuit("diff", "edge-01");
            expect(planned.status).toBe(1);
            expect(planned.output).toContain("/queue tree");
            apply();
            expect((await onChr(edgeChr!, ":put [:len [/queue tree find]]")).trim()).toBe("0");
            for (const menu of ["/ip firewall mangle", "/ipv6 firewall mangle"])
                expect((await onChr(edgeChr!, `:put [:len [${menu} find chain=postrouting]]`)).trim()).toBe("0");
        },
        TEST_MS
    );

    test(
        "The apply adds a scheduler to a VLAN interface, and removes it again",
        async () => {
            writeEdge("vlan", true);
            apply();
            await onChr(cpeChr!, `/ping ${HOST} count=2`);

            const { counted } = await load("hosts");
            for (const name of Object.keys(CLASSES) as ClassName[]) expect(counted[name].kbps).toBeGreaterThan(0);
            expect(counted.voice.kbps).toBeGreaterThan(CLASSES.voice.kbps * (1 - MARGIN));

            writeEdge("vlan", false);
            apply();
            expect((await onChr(edgeChr!, ":put [:len [/queue tree find]]")).trim()).toBe("0");
        },
        TEST_MS
    );
});
