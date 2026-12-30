import { Rov } from "./OriginCheck";
import type { Roa } from "./OriginCheck";

export type Scenario = "normal" | "same" | "specific" | "forged" | "leak";
export type RoaChoice = "none" | "40" | "48";

export type Defenses = {
    roa: RoaChoice;
    rov: number[];
    registry: boolean;
};

type Relation = "self" | "customer" | "peer" | "provider";

export type Route = {
    prefix: string;
    path: number[];
    from: number;
    relation: Relation;
};

export type Outcome = {
    tables: Map<number, Map<string, Route>>;
    refused: { at: number; route: Route; reason: string }[];
};

export type Delivery = { hops: number[]; end: "you" | "other" | "none"; via: Route | undefined };

export class RouteSpread {
    static readonly YOU = 64500;
    static readonly OTHER = 64510;
    static readonly YOUR_BLOCK = "2001:db8:a00::/40";
    static readonly MORE_SPECIFIC = "2001:db8:a00::/48";
    static readonly TARGET = "2001:db8:a00::10";

    private static readonly PROVIDES: [number, number][] = [
        [64496, 64501],
        [64496, 64503],
        [64497, 64502],
        [64497, RouteSpread.OTHER],
        [64501, RouteSpread.YOU],
        [64501, RouteSpread.OTHER],
    ];
    private static readonly PEERS: [number, number][] = [[64496, 64497]];

    static readonly ASES = [64496, 64497, 64501, 64502, 64503, RouteSpread.YOU, RouteSpread.OTHER];

    /** The blocks in the registry for each AS, with the blocks of its customers. */
    private static readonly REGISTERED: Record<number, string[]> = {
        [RouteSpread.YOU]: [RouteSpread.YOUR_BLOCK],
        [RouteSpread.OTHER]: ["2001:db8:b00::/40"],
        64501: ["2001:db8:100::/40", RouteSpread.YOUR_BLOCK, "2001:db8:b00::/40"],
        64502: ["2001:db8:c00::/40"],
        64503: ["2001:db8:d00::/40"],
    };

    private static readonly RANK: Record<Relation, number> = { self: 0, customer: 1, peer: 2, provider: 3 };

    private static relationOf(as: number, neighbor: number): Relation | undefined {
        const { PROVIDES, PEERS } = RouteSpread;

        if (PROVIDES.some(([provider, customer]) => provider === as && customer === neighbor)) return "customer";
        if (PROVIDES.some(([provider, customer]) => provider === neighbor && customer === as)) return "provider";
        if (PEERS.some(([a, b]) => (a === as && b === neighbor) || (b === as && a === neighbor))) return "peer";
        return undefined;
    }

    private static neighborsOf(as: number) {
        return RouteSpread.ASES.filter((other) => RouteSpread.relationOf(as, other) !== undefined);
    }

    private static better(a: Route, b: Route): boolean {
        const { RANK } = RouteSpread;

        if (RANK[a.relation] !== RANK[b.relation]) return RANK[a.relation] < RANK[b.relation];
        if (a.path.length !== b.path.length) return a.path.length < b.path.length;
        return a.from < b.from;
    }

    static roas(choice: RoaChoice): Roa[] {
        if (choice === "none") return [];
        return [{ prefix: RouteSpread.YOUR_BLOCK, maxLength: Number(choice), asn: RouteSpread.YOU }];
    }

    private static refusal(as: number, route: Route, defenses: Defenses): string | undefined {
        if (route.path.includes(as)) return "its own AS is in the path";
        if (as === RouteSpread.YOU && Rov.inside(route.prefix, RouteSpread.YOUR_BLOCK)) return "it is your own space, coming back";

        if (defenses.rov.includes(as)) {
            const origin = route.path[route.path.length - 1]!;
            const state = Rov.validate(RouteSpread.roas(defenses.roa), route.prefix, origin).state;
            if (state === "invalid-origin") return "RPKI invalid: the ROA allows another origin";
            if (state === "invalid-length") return "RPKI invalid: longer than the ROA allows";
        }

        if (
            defenses.registry &&
            route.relation === "customer" &&
            !(RouteSpread.REGISTERED[route.from] ?? []).some((block) => Rov.inside(route.prefix, block))
        ) {
            return `AS${route.from} never registered it`;
        }

        return undefined;
    }

    private static exports(as: number, route: Route, to: number, leaking: boolean): boolean {
        if (to === route.from) return false;
        if (leaking || route.relation === "self" || route.relation === "customer") return true;
        return RouteSpread.relationOf(as, to) === "customer";
    }

    static run(scenario: Scenario, defenses: Defenses): Outcome {
        const { YOU, OTHER, YOUR_BLOCK, MORE_SPECIFIC, ASES } = RouteSpread;

        const prefixes = scenario === "specific" || scenario === "forged" ? [YOUR_BLOCK, MORE_SPECIFIC] : [YOUR_BLOCK];
        const tables = new Map<number, Map<string, Route>>(ASES.map((as) => [as, new Map()]));
        const heard = new Map<number, Map<string, Map<number, Route>>>(
            ASES.map((as) => [as, new Map(prefixes.map((prefix) => [prefix, new Map()]))])
        );
        const own = new Map<number, Map<string, Route>>(ASES.map((as) => [as, new Map()]));
        const refused: Outcome["refused"] = [];

        own.get(YOU)!.set(YOUR_BLOCK, { prefix: YOUR_BLOCK, path: [], from: YOU, relation: "self" });
        if (scenario === "same") own.get(OTHER)!.set(YOUR_BLOCK, { prefix: YOUR_BLOCK, path: [], from: OTHER, relation: "self" });
        if (scenario === "specific") own.get(OTHER)!.set(MORE_SPECIFIC, { prefix: MORE_SPECIFIC, path: [], from: OTHER, relation: "self" });
        if (scenario === "forged")
            own.get(OTHER)!.set(MORE_SPECIFIC, { prefix: MORE_SPECIFIC, path: [YOU], from: OTHER, relation: "self" });

        const leaking = (as: number) => scenario === "leak" && as === OTHER;

        const choose = (as: number, prefix: string): Route | undefined => {
            const mine = own.get(as)!.get(prefix);
            if (mine) return mine;

            let best: Route | undefined;
            for (const route of heard.get(as)!.get(prefix)!.values()) {
                if (!best || RouteSpread.better(route, best)) best = route;
            }
            return best;
        };

        const same = (a: Route | undefined, b: Route | undefined) => a?.from === b?.from && a?.path.join(" ") === b?.path.join(" ");

        let changed: { as: number; prefix: string }[] = [];

        for (const as of ASES) {
            for (const prefix of prefixes) {
                const route = choose(as, prefix);
                if (!route) continue;
                tables.get(as)!.set(prefix, route);
                changed.push({ as, prefix });
            }
        }

        for (let round = 0; round < 40 && changed.length > 0; round++) {
            const arriving: { to: number; from: number; prefix: string; route: Route | undefined }[] = [];

            for (const { as, prefix } of changed) {
                const route = tables.get(as)!.get(prefix);

                for (const to of RouteSpread.neighborsOf(as)) {
                    const passed = route && RouteSpread.exports(as, route, to, leaking(as));
                    arriving.push({
                        to,
                        from: as,
                        prefix,
                        route: passed
                            ? { prefix, path: [as, ...route.path], from: as, relation: RouteSpread.relationOf(to, as)! }
                            : undefined,
                    });
                }
            }

            const touched = new Map<string, { as: number; prefix: string }>();

            for (const { to, from, prefix, route } of arriving) {
                const reason = route && RouteSpread.refusal(to, route, defenses);
                if (route && reason) refused.push({ at: to, route, reason });

                const fromNeighbor = heard.get(to)!.get(prefix)!;
                if (route && !reason) fromNeighbor.set(from, route);
                else fromNeighbor.delete(from);

                touched.set(`${to} ${prefix}`, { as: to, prefix });
            }

            changed = [];

            for (const { as, prefix } of touched.values()) {
                const before = tables.get(as)!.get(prefix);
                const after = choose(as, prefix);
                if (same(before, after)) continue;

                if (after) tables.get(as)!.set(prefix, after);
                else tables.get(as)!.delete(prefix);
                changed.push({ as, prefix });
            }
        }

        return { tables, refused };
    }

    static deliver(outcome: Outcome, start: number): Delivery {
        const { YOU, TARGET } = RouteSpread;

        const hops = [start];
        let as = start;
        let first: Route | undefined;

        for (let step = 0; step < 10; step++) {
            const routes = [...outcome.tables.get(as)!.values()].filter((route) => Rov.inside(`${TARGET}/128`, route.prefix));
            const route = routes.sort((a, b) => Number(b.prefix.split("/")[1]) - Number(a.prefix.split("/")[1]))[0];
            if (step === 0) first = route;

            if (!route) return { hops, end: "none", via: first };
            if (route.relation === "self") return { hops, end: as === YOU ? "you" : "other", via: first };

            as = route.from;
            hops.push(as);
        }

        return { hops, end: "none", via: first };
    }
}
