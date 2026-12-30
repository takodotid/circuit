import { afterEach, expect, test } from "bun:test";
import { Registries } from "../../src/core/registries";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

function ripeStat(prefixes: string[], status = 200): string[] {
    const asked: string[] = [];
    globalThis.fetch = Object.assign(
        async (input: string | URL | Request) => {
            asked.push(String(input));
            return new Response(JSON.stringify({ data: { prefixes: prefixes.map((prefix) => ({ prefix })) } }), { status });
        },
        { preconnect: realFetch.preconnect }
    );
    return asked;
}

const example = Fixtures.device("platforms--example-router");
const written = Object.fromEntries(Object.entries(example.routing?.prefix_sets ?? {}).filter(([, set]) => set && "prefixes" in set));
const router: Device = { ...example, routing: { ...example.routing, prefix_sets: written } };
const device: Device = {
    ...router,
    routing: {
        ...router.routing,
        prefix_sets: { ...written, "as64501-v4": { source: { registry: "ripe-stat", query: "AS64501", family: "ipv4" } } },
    },
};

test("a set with a registry as its source gets the prefixes of the registry, only in its family", async () => {
    const asked = ripeStat(["198.51.100.0/24", "203.0.113.0/24", "2001:db8:1::/48"]);
    const told: string[] = [];

    const fetched = await Registries.resolve(device, (line) => told.push(line));

    expect(asked).toEqual(["https://stat.ripe.net/data/announced-prefixes/data.json?resource=AS64501"]);
    expect(fetched.routing?.prefix_sets?.["as64501-v4"]).toEqual({ prefixes: ["198.51.100.0/24", "203.0.113.0/24"] });
    expect(told).toEqual(["as64501-v4: ripe-stat AS64501 gave 2 ipv4 prefixes"]);
    expect(device.routing?.prefix_sets?.["as64501-v4"]).toEqual({ source: { registry: "ripe-stat", query: "AS64501", family: "ipv4" } });
});

test("on RouterOS, the registry prefixes are entries of the list, and the plan adds them one at a time", async () => {
    ripeStat(["198.51.100.0/24", "203.0.113.0/24"]);
    const platform = Platforms.get("routeros");
    const fetched = await Registries.resolve(device);

    const before = platform.render({
        ...fetched,
        routing: {
            ...fetched.routing,
            prefix_sets: { ...fetched.routing?.prefix_sets, "as64501-v4": { prefixes: ["198.51.100.0/24"] } },
        },
    });
    const plan = platform.plan(platform.render(fetched), before, { secrets: false, rollback: 10 });
    const sent = plan.steps.flatMap((step) => step.send).join("\n");

    expect(sent).toContain("add address=203.0.113.0/24 list=as64501-v4");
    expect(sent).not.toContain("remove");
});

test("Circuit stops before it sends a command when the registry gives no answer, an empty answer, or too many prefixes", async () => {
    ripeStat([], 200);
    await expect(Registries.resolve(device)).rejects.toThrow(
        "routing.prefix_sets.as64501-v4: ripe-stat gave no ipv4 prefix for AS64501. Circuit sent no commands to the device."
    );

    ripeStat([], 503);
    await expect(Registries.resolve(device)).rejects.toThrow(
        "routing.prefix_sets.as64501-v4: ripe-stat AS64501: ripe-stat replied with status 503."
    );

    ripeStat(
        Array.from({ length: Registries.MAX_PREFIXES + 1 }, (_, index) => `10.${index >> 16}.${(index >> 8) & 255}.${index & 255}/32`)
    );
    await expect(Registries.resolve(device)).rejects.toThrow(
        `The limit is ${Registries.MAX_PREFIXES}. Make sure that the query is correct.`
    );
});

test("Circuit does not change a device without such a set, and sends no query to a registry", async () => {
    const asked = ripeStat(["198.51.100.0/24"]);
    expect(await Registries.resolve(router)).toBe(router);
    expect(asked).toEqual([]);
});
