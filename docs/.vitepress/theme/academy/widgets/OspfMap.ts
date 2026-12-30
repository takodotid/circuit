export type Link = { a: string; b: string; cost: number; up: boolean };

export type ShortestPaths = {
    cost: Map<string, number>;
    before: Map<string, string[]>;
};

export class Spf {
    /** Calculates the cost of the shortest path to each router (the algorithm of Dijkstra). */
    static run(routers: readonly string[], links: readonly Link[], source: string): ShortestPaths {
        const cost = new Map<string, number>([[source, 0]]);
        const before = new Map<string, string[]>([[source, []]]);
        const done = new Set<string>();

        while (done.size < routers.length) {
            let closest: string | undefined;

            for (const router of routers) {
                if (done.has(router) || !cost.has(router)) continue;
                if (closest === undefined || cost.get(router)! < cost.get(closest)!) closest = router;
            }

            if (closest === undefined) break;
            done.add(closest);

            for (const link of links) {
                if (!link.up || (link.a !== closest && link.b !== closest)) continue;

                const neighbor = link.a === closest ? link.b : link.a;
                if (done.has(neighbor)) continue;

                const through = cost.get(closest)! + link.cost;
                const known = cost.get(neighbor);

                if (known === undefined || through < known) {
                    cost.set(neighbor, through);
                    before.set(neighbor, [closest]);
                } else if (through === known) {
                    before.get(neighbor)!.push(closest);
                }
            }
        }

        return { cost, before };
    }

    static pathsTo(paths: ShortestPaths, target: string): string[][] {
        if (!paths.cost.has(target)) return [];

        const previous = paths.before.get(target)!;
        if (previous.length === 0) return [[target]];

        return previous.flatMap((router) => Spf.pathsTo(paths, router).map((path) => [...path, target]));
    }

    static nextHops(paths: ShortestPaths, target: string): string[] {
        return [...new Set(Spf.pathsTo(paths, target).map((path) => path[1] ?? path[0]!))];
    }
}
