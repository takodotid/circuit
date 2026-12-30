import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checks } from "../docs/.vitepress/theme/academy/checks";
import { graduates } from "../docs/.vitepress/theme/academy/graduates";
import { AsPaths } from "../docs/.vitepress/theme/academy/widgets/AsInternet";
import type { AsLink } from "../docs/.vitepress/theme/academy/widgets/AsInternet";
import { Announcement } from "../docs/.vitepress/theme/academy/widgets/BgpAnnounce";
import { RouteSpread } from "../docs/.vitepress/theme/academy/widgets/HijackSpread";
import type { Defenses, Scenario } from "../docs/.vitepress/theme/academy/widgets/HijackSpread";
import { Ipv6 } from "../docs/.vitepress/theme/academy/widgets/Ipv6Shorten";
import { Rov } from "../docs/.vitepress/theme/academy/widgets/OriginCheck";
import { Spf } from "../docs/.vitepress/theme/academy/widgets/OspfMap";
import { Percentile95 } from "../docs/.vitepress/theme/academy/widgets/PercentileBill";
import { IbgpSessions } from "../docs/.vitepress/theme/academy/widgets/ReflectorCount";
import { RouteTable } from "../docs/.vitepress/theme/academy/widgets/RouteLookup";
import type { Route } from "../docs/.vitepress/theme/academy/widgets/RouteLookup";
import { Races } from "../docs/.vitepress/theme/academy/widgets/TcpUdpRace";
import { presets } from "../src/config/presets";

const root = join(import.meta.dir, "..");
const widget = (name: string) => readFileSync(join(root, "docs/.vitepress/theme/academy/widgets", name), "utf8");

test("a path between networks does not use a customer or a peer for transit", () => {
    const links: AsLink[] = [
        { kind: "transit", customer: "home", provider: "west" },
        { kind: "transit", customer: "shop", provider: "west" },
        { kind: "transit", customer: "shop", provider: "east" },
        { kind: "peering", a: "home", b: "cache" },
        { kind: "peering", a: "cache", b: "east" },
    ];

    expect(AsPaths.between(links, "home", "shop")).toEqual(["home", "west", "shop"]);
    expect(AsPaths.between(links, "home", "cache")).toEqual(["home", "cache"]);
    expect(AsPaths.between(links, "home", "east")).toBeUndefined();
    expect(AsPaths.between([...links, { kind: "peering", a: "west", b: "east" }], "home", "east")).toEqual(["home", "west", "east"]);
});

test("an AS sends the route of a provider only to its customers, and drops a loop", () => {
    const links = [
        { a: 1, b: 2, provider: 2 },
        { a: 2, b: 3, provider: 2 },
        { a: 3, b: 4 },
        { a: 3, b: 5, provider: 3 },
    ];
    const rounds = Announcement.rounds(links, 1);
    const last = rounds.at(-1)!;

    expect(last.sent).toEqual([]);
    expect(last.best).toEqual(
        new Map([
            [1, []],
            [2, [1]],
            [3, [2, 1]],
            [5, [3, 2, 1]],
        ])
    );
    expect(rounds.flatMap(({ arrivals }) => arrivals).filter(({ result }) => result === "loop")).toContainEqual({
        from: 2,
        to: 1,
        path: [2, 1],
        result: "loop",
    });
});

test("each defense stops the incorrect routes that it can find", () => {
    const { YOU, OTHER, ASES, YOUR_BLOCK } = RouteSpread;
    const none: Defenses = { roa: "none", rov: [], registry: false };
    const others = ASES.filter((as) => as !== YOU && as !== OTHER);
    const lost = (scenario: Scenario, defenses: Partial<Defenses> = {}) => {
        const outcome = RouteSpread.run(scenario, { ...none, ...defenses });
        return others.filter((as) => RouteSpread.deliver(outcome, as).end !== "you");
    };

    expect(lost("normal")).toEqual([]);
    expect(lost("specific")).toEqual(others);
    expect(lost("specific", { roa: "40" })).toEqual(others);
    expect(lost("specific", { roa: "40", rov: ASES })).toEqual([]);
    expect(lost("forged", { roa: "48", rov: ASES })).toEqual(others);
    expect(lost("forged", { roa: "40", rov: ASES })).toEqual([]);
    expect(lost("same").length).toBeGreaterThan(0);
    expect(lost("same", { registry: true })).toEqual([]);

    const throughLeak = (defenses: Partial<Defenses> = {}) => {
        const outcome = RouteSpread.run("leak", { ...none, ...defenses });
        return ASES.filter((as) => outcome.tables.get(as)!.get(YOUR_BLOCK)?.path.slice(0, -1).includes(OTHER));
    };
    expect(throughLeak().length).toBeGreaterThan(0);
    expect(throughLeak({ registry: true })).toEqual([]);
});

test("a ROA gives the validation states of RFC 6811", () => {
    const roas = [{ prefix: "2001:db8:a00::/40", maxLength: 44, asn: 64500 }];
    const state = (prefix: string, origin: number) => Rov.validate(roas, prefix, origin).state;

    expect(state("2001:db8:a00::/44", 64500)).toBe("valid");
    expect(state("2001:db8:a00::/48", 64500)).toBe("invalid-length");
    expect(state("2001:db8:a00::/44", 64510)).toBe("invalid-origin");
    expect(state("2001:db8::/32", 64500)).toBe("not-found");
});

test("the shortest path first algorithm keeps each path of equal cost and does not use a link that is down", () => {
    const routers = ["a", "b", "c", "d"];
    const links = [
        { a: "a", b: "b", cost: 10, up: true },
        { a: "b", b: "d", cost: 10, up: true },
        { a: "a", b: "c", cost: 5, up: true },
        { a: "c", b: "d", cost: 15, up: true },
    ];
    const paths = Spf.run(routers, links, "a");

    expect(paths.cost.get("d")).toBe(20);
    expect(Spf.pathsTo(paths, "d").toSorted((a, b) => a.join().localeCompare(b.join()))).toEqual([
        ["a", "b", "d"],
        ["a", "c", "d"],
    ]);
    expect(Spf.nextHops(paths, "d").toSorted()).toEqual(["b", "c"]);

    const oneDown = Spf.run(
        routers,
        links.map((link) => ({ ...link, up: link.b !== "b" })),
        "a"
    );
    expect(Spf.nextHops(oneDown, "d")).toEqual(["c"]);
});

test("a route lookup uses the longest prefix, and then the connected route", () => {
    const route = (text: string, kind: Route["kind"]): Route => {
        const parsed = RouteTable.parsePrefix(text);
        if ("error" in parsed) throw new Error(parsed.error);
        return { prefix: parsed.prefix, kind };
    };
    const [wide, sameStatic, connected] = [
        route("10.0.0.0/8", "connected"),
        route("10.1.0.0/16", "static"),
        route("10.1.0.0/16", "connected"),
    ];
    const winner = (text: string) => RouteTable.lookup([wide, sameStatic, connected], RouteTable.parseIPv4(text)!).winner;

    expect(winner("10.1.2.3")).toBe(connected);
    expect(winner("10.2.2.3")).toBe(wide);
    expect(winner("192.0.2.1")).toBeUndefined();
});

test("the short form of an IPv6 address obeys RFC 5952", () => {
    const short = (text: string) => {
        const parsed = Ipv6.parse(text);
        return "groups" in parsed ? Ipv6.shorten(parsed.groups) : parsed.error;
    };

    expect(short("2001:0DB8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
    expect(short("2001:db8:0:1:1:1:1:1")).toBe("2001:db8:0:1:1:1:1:1");
    expect(short("2001:db8:0:0:1:0:0:1")).toBe("2001:db8::1:0:0:1");
    expect(short("2001:0:0:1:0:0:0:1")).toBe("2001:0:0:1::1");
});

test("the rate on the invoice does not include the highest 5% of the samples", () => {
    const samples = Array.from({ length: 100 }, (_, index) => index + 1);

    expect(Percentile95.of(samples)).toMatchObject({ discarded: 5, billed: 95 });
    expect(Percentile95.bill(95, 100)).toEqual({ paidFor: 100, burst: 0, unused: 5 });
});

test("the number of iBGP sessions is equal to the number of router pairs", () => {
    expect(IbgpSessions.pairs(8, 0)).toHaveLength(IbgpSessions.fullMesh(8));
    for (const reflectors of [1, 2, 3]) {
        expect(IbgpSessions.pairs(8, reflectors)).toHaveLength(IbgpSessions.withReflectors(8, reflectors));
    }
});

test("the TCP and UDP race is the same each time, and TCP gives the pieces in sequence", () => {
    const race = Races.run(1, 0.1);
    const firstLosses = (lane: "tcp" | "udp") => {
        const pieces = race.flights.filter((flight) => flight.lane === lane && flight.kind === "piece");
        const lost = new Set(pieces.filter(({ lost }) => lost).map(({ text }) => text));
        return Races.WORD.split("").filter((letter) => lost.has(letter));
    };

    expect(Races.run(1, 0.1)).toEqual(race);
    expect(race.lostPieces.length).toBeGreaterThan(0);
    expect(firstLosses("tcp")).toEqual(firstLosses("udp"));
    expect(race.tcpArrived).toHaveLength(Races.WORD.length);
    expect(race.tcpGivenToProgram).toEqual(race.tcpGivenToProgram.toSorted((a, b) => a - b));
    expect(race.udpArrivals.map(({ index }) => index)).not.toEqual(race.udpArrivals.map(({ index }) => index).toSorted((a, b) => a - b));
});

test("PolicyFilter.vue uses the presets of Circuit, without the documentation blocks", () => {
    const source = widget("PolicyFilter.vue");
    const strings = (text: string) => [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
    const bogons = Object.entries(presets.bogons.ipv4).filter(([name]) => !name.startsWith("documentation"));

    expect(strings(/const BOGONS = \[([^\]]+)\]/.exec(source)![1]!)).toEqual(bogons.map(([, prefix]) => prefix));
    for (const { description } of presets.bgp_sanity) expect(source).toContain(`{ label: "${description}",`);
});

test("each question of a level check has an answer and a lesson", async () => {
    for (const { level, asks, pass, questions } of checks) {
        expect(questions.length, level).toBeGreaterThanOrEqual(asks);
        expect(pass, level).toBeLessThanOrEqual(asks);
        for (const { question, choices, answer, lesson } of questions) {
            expect(choices[answer], question).toBeDefined();
            expect(await Bun.file(join(root, "docs", `${lesson}.md`)).exists(), lesson).toBe(true);
        }
    }
});

test("the graduates are in the sequence of their dates, and each ID is different", () => {
    const dates = graduates.map(({ date }) => date);
    expect(dates).toEqual(dates.toSorted());
    expect(new Set(graduates.map(({ id }) => id)).size).toBe(graduates.length);
});
