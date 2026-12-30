import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { BgpHealth } from "../../src/platforms/bgp-health";
import { BgpWait } from "../../src/platforms/bgp-wait";
import { Platforms } from "../../src/platforms";
import type { Device } from "../../src/model";
import type { BgpSession, Platform } from "../../src/platforms/platform";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const edge = Fixtures.device("edge-router--edge-01");

const platform = Platforms.get("routeros");

let sessions = ["he-1|203.0.113.1|true|987654|1w2d03:04:05", "sgix-rs-v4-1|192.0.2.1|false||"];

const LOG = [
    "2026-10-24 02:40:00 route,bgp,info old line, outside the window",
    "2026-10-24 03:01:00 route,bgp,error sgix-rs-v4-1 hold timer expired",
    "2026-10-24 03:05:00 route,bgp,info hurricane-electric-1 established",
].join("\n");

const fake = new FakeSshDevice("operator+ct300w", (command) => {
    if (command.startsWith(":foreach s in=[/routing bgp session find]")) return `${sessions.join("\n")}\n`;
    if (command === ':put ([/system clock get date] . " " . [/system clock get time])') return "2026-10-24 03:10:00\n";
    if (command === '/log print where topics~"bgp" and !(message~"^connection ")') return `${LOG}\n`;
    return `bad command name ${command}\n`;
});

let device: Device;

beforeAll(async () => {
    process.env.EDGE_01_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...edge, connection: { host: "127.0.0.1", port: await fake.listen(), user: "operator" } };
});

afterAll(() => {
    delete process.env.EDGE_01_PASSWORD;
    fake.close();
});

test("each configured neighbor gets a row, matched by address and then by name, and it is down when there is no session", async () => {
    const session = await platform.session(device);

    try {
        expect(await platform.bgpSessions!(device, session)).toEqual([
            { neighbor: "hurricane-electric", remote: "203.0.113.1", established: true, prefixes: "987654", uptime: "1w2d03:04:05" },
            { neighbor: "sgix-rs-v4", remote: "192.0.2.1", established: false, prefixes: "-", uptime: "-", reason: "connecting" },
            { neighbor: "sgix-rs-v6", remote: "-", established: false, prefixes: "-", uptime: "no session" },
        ]);

        sessions = ["sgix-rs-v6-1|2001:db8:ffff::9|true|12|5m"];
        const [, , v6] = await platform.bgpSessions!(device, session);
        expect(v6).toMatchObject({ neighbor: "sgix-rs-v6", remote: "2001:db8:ffff::9", established: true });
    } finally {
        session.close();
    }
});

test("the log keeps the lines of the last minutes, with the clock of the device", async () => {
    const session = await platform.session(device);

    try {
        expect(await platform.bgpLog!(session, 10)).toEqual([
            { at: "2026-10-24 03:01:00", message: "route,bgp,error sgix-rs-v4-1 hold timer expired" },
            { at: "2026-10-24 03:05:00", message: "route,bgp,info hurricane-electric-1 established" },
        ]);
    } finally {
        session.close();
    }
});

test("the wait reads the sessions again until enough sessions are up, and stops at the time limit", async () => {
    let reads = 0;
    const read = async () => {
        reads++;
        return [{ neighbor: "a", remote: "-", established: reads >= 3, prefixes: "-", uptime: "-" }];
    };

    const up = await BgpWait.until(read, (rows) => BgpWait.upCount(rows) >= 1, { seconds: 5, every: 0.01 });
    expect(BgpWait.upCount(up)).toBe(1);
    expect(reads).toBe(3);

    const never = async () => [{ neighbor: "a", remote: "-", established: false, prefixes: "-", uptime: "-" }];
    const started = Date.now();
    expect(BgpWait.upCount(await BgpWait.until(never, (rows) => BgpWait.upCount(rows) >= 1, { seconds: 0.2, every: 0.05 }))).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
});

test("all platforms read BGP sessions, only the RouterOS read is tested on a device, and RouterOS and EOS read the BGP log", () => {
    const names = (platforms: readonly Platform[]) => platforms.map((candidate) => candidate.name);
    const reading = Platforms.all().filter((candidate) => candidate.bgpSessions);

    expect(names(reading)).toEqual(["routeros", "vrp", "raisecom-ros", "junos", "fortios", "eos"]);
    expect(names(reading.filter((candidate) => !candidate.experimentalTools.includes("bgp")))).toEqual(["routeros"]);
    expect(names(reading.filter((candidate) => candidate.bgpLog))).toEqual(["routeros", "eos"]);
});

test("sessions that closed on their limit in the same minutes are one group, and one session alone is no group", () => {
    const START = Date.UTC(2026, 9, 24);
    const closed = (neighbor: string, minute?: number): BgpSession => ({
        neighbor,
        remote: "-",
        established: false,
        prefixes: "-",
        uptime: "-",
        limit: minute === undefined ? {} : { stoppedAt: START + minute * 60_000 },
    });
    const all = [closed("d", 60), closed("b", 4), closed("a", 0), closed("c", 9), closed("unknown"), closed("bad", Number.NaN)];

    expect(BgpWait.limitBursts(all).map((burst) => burst.map(({ neighbor }) => neighbor))).toEqual([["a", "b", "c"]]);
    expect(BgpWait.limitBursts([])).toEqual([]);
});

test("an unknown platform gives an error with its name, and each platform is in the list one time", () => {
    expect(() => Platforms.get("ios")).toThrow("Circuit has no adapter for platform ios.");
    expect(Platforms.names()).toEqual(Platforms.all().map(({ name }) => name));
});

describe("the check of the BGP sessions after an apply", () => {
    const LIMITS = { seconds: 0.05, every: 0.01 };
    const row = (neighbor: string, more: Partial<BgpSession> = {}): BgpSession => ({
        neighbor,
        remote: "-",
        established: true,
        prefixes: "1",
        uptime: "5m",
        ...more,
    });

    async function problems(before: BgpSession[], after: BgpSession[], more: Partial<Platform> = {}) {
        let opened = 0;
        let closed = 0;
        let rows = before;
        const fakePlatform = {
            session: async () => {
                opened++;
                return { close: () => closed++ };
            },
            bgpSessions: async () => rows,
            ...more,
        } as unknown as Platform;
        const said: string[] = [];
        const log = spyOn(console, "log").mockImplementation((text: string) => void said.push(text.trim()));
        try {
            const check = await BgpHealth.check(fakePlatform, edge, { bgp: LIMITS });
            rows = after;
            const found = await check.run();
            expect(closed).toBe(opened);
            return { found, said };
        } finally {
            log.mockRestore();
        }
    }

    test("Circuit does not wait if no session was established before", async () => {
        const { found, said } = await problems([row("he", { established: false })], []);
        expect(found).toEqual([]);
        expect(said).toEqual(["nothing to check: no BGP session was established before"]);

        expect((await problems([], [], { bgpSessions: undefined } as unknown as Partial<Platform>)).found).toEqual([]);
    });

    test("there is no problem if each session is established again", async () => {
        const { found, said } = await problems([row("he")], [row("he"), row("new", { established: false })]);
        expect(found).toEqual([]);
        expect(said.at(-1)).toBe("BGP: all 1 established again");
    });

    test("a session that stays down gives its cause and the next command", async () => {
        const before = [row("he"), row("sgix"), row("ripe")];
        const after = [
            row("he", { established: false, reason: "hold timer expired" }),
            row("sgix", { established: false, uptime: "no session" }),
            row("ripe", { established: false }),
        ];
        const { found, said } = await problems(before, after, { bgpLog: async () => [] });
        expect(said).toContain("BGP: 0/3 established again. The next read is in 0.01 s");
        const look = `Look with: circuit bgp ${edge.name} --log`;
        expect(found).toEqual([
            `BGP session he was established before the apply and is not 0.05 s after it (hold timer expired). ${look}`,
            `BGP session sgix was established before the apply and is not 0.05 s after it (no session). ${look}`,
            `BGP session ripe was established before the apply and is not 0.05 s after it (not established). ${look}`,
        ]);
    });

    test("a session that closed on its limit gives the limit and the correction", async () => {
        const after = [row("he", { established: false, limit: { max: 200 } }), row("sgix", { established: false, limit: {} })];
        const { found } = await problems([row("he"), row("sgix")], after);
        expect(found).toEqual([
            "BGP session he was established before the apply and closed on its limit of 200 prefixes: the neighbor sends more prefixes than its limit. Find the cause, then: clear the session on the device",
            "BGP session sgix was established before the apply and closed on its limit: the neighbor sends more prefixes than its limit. Find the cause, then: clear the session on the device",
        ]);

        const cleared = await problems([row("he")], [after[0]!], { bgpClearLimit: async () => "" } as unknown as Partial<Platform>);
        expect(cleared.found[0]).toEndWith(`Find the cause, then: circuit bgp ${edge.name} --neighbors '^he$' --clear-limit`);
    });
});
