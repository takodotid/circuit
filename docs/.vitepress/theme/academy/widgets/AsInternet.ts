export type AsLink = { kind: "transit"; customer: string; provider: string } | { kind: "peering"; a: string; b: string };

type Step = { to: string; direction: "up" | "across" | "down" };

export class AsPaths {
    private static steps(links: readonly AsLink[], from: string): Step[] {
        return links.flatMap((link): Step[] => {
            if (link.kind === "transit") {
                if (link.customer === from) return [{ to: link.provider, direction: "up" }];
                if (link.provider === from) return [{ to: link.customer, direction: "down" }];
                return [];
            }

            if (link.a === from) return [{ to: link.b, direction: "across" }];
            if (link.b === from) return [{ to: link.a, direction: "across" }];
            return [];
        });
    }

    /** Finds the shortest path that does not use a customer or a peer for transit. */
    static between(links: readonly AsLink[], from: string, to: string): string[] | undefined {
        type State = { at: string; climbing: boolean; path: string[] };

        const queue: State[] = [{ at: from, climbing: true, path: [from] }];
        const seen = new Set([`${from}:true`]);

        while (queue.length) {
            const state = queue.shift()!;
            if (state.at === to) return state.path;

            for (const step of AsPaths.steps(links, state.at)) {
                if (!state.climbing && step.direction !== "down") continue;

                const climbing = state.climbing && step.direction === "up";
                const key = `${step.to}:${climbing}`;
                if (seen.has(key)) continue;

                seen.add(key);
                queue.push({ at: step.to, climbing, path: [...state.path, step.to] });
            }
        }

        return undefined;
    }
}
