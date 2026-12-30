import { FortiOsTree } from "./tree";
import type { Entry, FortiOsNode } from "./tree";

export type Swaps = ReadonlyMap<string, string>;

export class FortiOsLags {
    static readonly FREED_PORTS = "system interface, ports of a deleted LAG";

    static membersOf(block: FortiOsNode | undefined): string[] {
        return FortiOsTree.words(block?.settings.get("member") ?? "").map(FortiOsTree.bare);
    }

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

                        return `The config has no LAG ${old}, and its new LAG ${name} uses ports of that LAG: ${shared.join(", ")}. FortiOS cannot rename an interface. If Circuit deletes ${old}, it must also delete all that uses it. Keep the name ${old}. To replace it, apply one time without the two LAGs, and then add ${name}.`;
                    })
            );
    }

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
