/** A transit link has a provider, and a peering link has none. */
export type AsLink = { a: number; b: number; provider?: number };

export type Message = { from: number; to: number; path: number[] };

export type Arrival = Message & { result: "loop" | "new" | "shorter" | "longer" };

export type Round = {
    arrivals: Arrival[];
    best: Map<number, number[]>;
    sent: Message[];
};

export class Announcement {
    static rounds(links: readonly AsLink[], origin: number): Round[] {
        const neighborsOf = (as: number) => links.flatMap((link) => (link.a === as ? [link.b] : link.b === as ? [link.a] : []));
        const isCustomer = (customer: number, provider: number) =>
            links.some(
                (link) =>
                    link.provider === provider &&
                    ((link.a === customer && link.b === provider) || (link.b === customer && link.a === provider))
            );

        const send = (as: number, path: number[]): Message[] => {
            const learnedFrom = path[0];
            const toEveryone = learnedFrom === undefined || isCustomer(learnedFrom, as);

            return neighborsOf(as)
                .filter((to) => toEveryone || isCustomer(to, as))
                .map((to) => ({ from: as, to, path: [as, ...path] }));
        };

        const best = new Map<number, number[]>([[origin, []]]);
        const rounds: Round[] = [{ arrivals: [], best: new Map(best), sent: send(origin, []) }];

        while (rounds[rounds.length - 1]!.sent.length && rounds.length < 50) {
            const arriving = rounds[rounds.length - 1]!.sent;
            const changed = new Set<number>();

            const arrivals = arriving.map((message): Arrival => {
                if (message.path.includes(message.to)) return { ...message, result: "loop" };

                const known = best.get(message.to);

                if (known === undefined) {
                    best.set(message.to, message.path);
                    changed.add(message.to);
                    return { ...message, result: "new" };
                }

                if (message.path.length < known.length) {
                    best.set(message.to, message.path);
                    changed.add(message.to);
                    return { ...message, result: "shorter" };
                }

                return { ...message, result: "longer" };
            });

            const sent = [...changed].flatMap((as) => send(as, best.get(as)!));
            rounds.push({ arrivals, best: new Map(best), sent });
        }

        return rounds;
    }
}
