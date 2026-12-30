// LAGs that change every port, or their name. A LAG goes only once nothing uses it, so the plan keeps it where it can.

import { FortiOsTree } from "./tree";
import type { Entry, FortiOsNode } from "./tree";

/** By LAG, the old port that leaves last. */
export type Swaps = ReadonlyMap<string, string>;

export class FortiOsLags {
    static membersOf(block: FortiOsNode | undefined): string[] {
        return FortiOsTree.words(block?.settings.get("member") ?? "").map(FortiOsTree.bare);
    }

    /** A LAG the config names otherwise: one that goes, whose ports a new one takes. The device can't rename an interface. */
    static renamed(want: FortiOsNode, have: FortiOsNode): string[] {
        const lags = (root: FortiOsNode) =>
            [...(root.blocks.get("system interface")?.entries ?? [])].filter(([, { block }]) => block.settings.get("type") === "aggregate");
        const wanted = new Map(lags(want));
        const held = new Map(lags(have));

        return [...held]
            .filter(([name]) => !wanted.has(name))
            .flatMap(([old, { block: before }]) =>
                [...wanted]
                    .filter(([name]) => !held.has(name))
                    .flatMap(([name, { block: after }]) => {
                        const shared = FortiOsLags.membersOf(before).filter((port) => FortiOsLags.membersOf(after).includes(port));
                        if (!shared.length) return [];

                        return `the config has no LAG ${old}, and its new LAG ${name} takes ${shared.join(", ")} from it. FortiOS can't rename an interface, and deleting ${old} takes what uses it along. Keep the name ${old}, or to replace it, apply once without either LAG, then add ${name}`;
                    })
            );
    }

    /**
     * The LAGs that keep none of their ports, in an order where each one's new ports are free by its turn. The old port kept until then joins no other LAG if one doesn't. A LAG with no such port, or whose new ports wait for its own, is left out.
     */
    static swaps(lags: { key: string; before: string[]; after: string[] }[], joining: Set<string>): Swaps {
        const waiting = new Map<string, { last: string; after: string[] }>();

        for (const { key, before, after } of lags) {
            const leaving = before.filter((port) => !after.includes(port));
            const last = leaving.find((port) => !joining.has(port)) ?? leaving[0];
            if (last && after.length) waiting.set(key, { last, after });
        }

        const swaps = new Map<string, string>();
        const next = () => [...waiting].find(([, { after }]) => ![...waiting.values()].some(({ last }) => after.includes(last)));

        for (let ready = next(); ready; ready = next()) {
            swaps.set(ready[0], ready[1].last);
            waiting.delete(ready[0]);
        }

        return swaps;
    }

    /** The interfaces in the order they change: the ports, then each LAG that changes every port and the old port it let go last, then the rest. */
    static order(interfaces: FortiOsNode, swaps: Swaps): void {
        const moved = new Set([...swaps].flat());
        const rest = [...interfaces.entries].filter(([key]) => !moved.has(key));
        const isPort = ([, entry]: [string, Entry]) => entry.block.settings.get("type") === "physical";
        const swapped = [...moved].flatMap((key) => {
            const entry = interfaces.entries.get(key);
            return entry ? [[key, entry] as [string, Entry]] : [];
        });

        interfaces.entries.clear();
        for (const [key, entry] of [...rest.filter(isPort), ...swapped, ...rest.filter((item) => !isPort(item))])
            interfaces.entries.set(key, entry);
    }
}
