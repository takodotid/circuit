import type { Device, Family } from "../model";
import { Address } from "./address";

export type Registry = "ripe-stat";

export class Registries {
    static readonly MAX_PREFIXES = 100_000;
    private static readonly FETCH_TIMEOUT_MS = 90_000;

    static async resolve(device: Device, told: (line: string) => void = () => {}): Promise<Device> {
        const sets = device.routing?.prefix_sets;
        if (!sets || !Object.values(sets).some((set) => set && "source" in set)) return device;

        const resolved: NonNullable<NonNullable<Device["routing"]>["prefix_sets"]> = {};
        for (const [name, set] of Object.entries(sets)) {
            if (!set || !("source" in set)) {
                if (set) resolved[name] = set;
                continue;
            }

            const { registry, query, family } = set.source;
            let prefixes: string[];
            try {
                prefixes = await Registries.prefixes(registry, query, family);
            } catch (error) {
                throw new Error(
                    `routing.prefix_sets.${name}: ${registry} ${query}: ${error instanceof Error ? error.message : String(error)}`,
                    { cause: error }
                );
            }
            if (!prefixes.length)
                throw new Error(
                    `routing.prefix_sets.${name}: ${registry} gave no ${family} prefix for ${query}. Circuit sent no commands to the device.`
                );
            if (prefixes.length > Registries.MAX_PREFIXES)
                throw new Error(
                    `routing.prefix_sets.${name}: ${registry} gave ${prefixes.length} prefixes for ${query}. The limit is ${Registries.MAX_PREFIXES}. Make sure that the query is correct.`
                );

            told(`${name}: ${registry} ${query} gave ${prefixes.length} ${family} ${prefixes.length === 1 ? "prefix" : "prefixes"}`);
            resolved[name] = { prefixes: prefixes.map((prefix) => Address.prefixOf(prefix)) };
        }

        return { ...device, routing: { ...device.routing, prefix_sets: resolved } };
    }

    static prefixes(name: Registry, query: string, family: Family): Promise<string[]> {
        const sources: Record<Registry, (query: string, family: Family) => Promise<string[]>> = { "ripe-stat": Registries.ripeStat };
        return sources[name](query, family);
    }

    private static async ripeStat(query: string, family: Family): Promise<string[]> {
        if (!/^AS\d+$/i.test(query)) throw new Error(`ripe-stat accepts an AS number, such as AS64500, and not '${query}'.`);
        const res = await fetch(`https://stat.ripe.net/data/announced-prefixes/data.json?resource=${query.toUpperCase()}`, {
            signal: AbortSignal.timeout(Registries.FETCH_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`ripe-stat replied with status ${res.status}.`);
        const data = (await res.json()) as { data: { prefixes: { prefix: string }[] } };
        return [
            ...new Set(data.data.prefixes.map((entry) => entry.prefix).filter((entry) => entry.includes(":") === (family === "ipv6"))),
        ].sort();
    }
}
