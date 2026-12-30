import { afterEach, beforeEach, expect, test } from "bun:test";
import { made, mark, mergeAll, resolve, ruleList, source, writtenAt } from "../../src/config/merge";

const accept = { if: { dst_port: 22 }, then: "accept" };
const drop = { then: "drop" };

let read: typeof source.read;
beforeEach(() => (read = source.read));
afterEach(() => (source.read = read));

test("two parts with one rule list are an error that names the two files", () => {
    const part = (file: string) => mark({ firewall: { nat: { source: [accept] } } }, file);

    expect(() => mergeAll([part("a.ts:1"), part("b.ts:2")], "device.ts:1")).toThrow(
        "firewall.nat.source is a rule list, but it is written in a.ts:1 and in b.ts:2. Write the full list in one location, and use merge to add the other rules."
    );
});

test("two rule lists from part join, and equal rules stay", () => {
    const rules = () => ruleList([drop]);

    expect(mergeAll([{ rules: { input: rules() } }, { rules: { input: rules() } }], "index.ts:1")).toEqual({
        rules: { input: [drop, drop] },
    });
});

test("a list without rules keeps one of two equal items", () => {
    expect(mergeAll([{ trunk_vlans: ["mgmt", "exchange"] }, { trunk_vlans: ["exchange", "transit"] }], "index.ts:1")).toEqual({
        trunk_vlans: ["mgmt", "exchange", "transit"],
    });
});

test("merge does not make one value from a part of two values", () => {
    const values: [string, object, object][] = [
        ["link", { device: "switch-01", port: "10g-1" }, { device: "switch-01", through: "Zayo local loop" }],
        ["broadcast", { pps: 100 }, { percent: 1 }],
        ["password", { secret: "A" }, { secret_file: "a.pem" }],
        ["dst_port", { min: 1, max: 2 }, { min: 1, max: 3 }],
    ];

    for (const [key, a, b] of values) expect(() => mergeAll([{ [key]: a }, { [key]: b }], "index.ts:1")).toThrow(`${key} has two values: `);
});

test("the same map two times in one merge is an error", () => {
    const tenant = { parts: {} };

    expect(() => made([tenant, tenant], "index.ts:3")).toThrow(
        "index.ts:3: merge has the same value two times. Write each value one time."
    );
});

test("two rules in one merge are two rules in a rule list, although their then is different", () => {
    expect(resolve(made([accept, drop], "device.ts:5"), "firewall.filter.input.rules")).toEqual([accept, drop]);
});

test("a merge of maps with different values shows the two values when a file reads a field of it", async () => {
    const tenants = made([{ parts: { mtu: 1500 } }, { parts: { mtu: 9000 } }], "index.ts:3") as { parts?: unknown };

    expect(() => tenants.parts).toThrow("index.ts:3: merge: parts.mtu has two values: 1500 in index.ts:3, and 9000 in index.ts:3.");
});

test("a `Promise` can contain a merge of rules with different values", async () => {
    const rules = made([accept, drop], "index.ts:3");

    expect(await Promise.resolve(rules)).toBe(rules);
});

test("an error shows the line of the key after the line that made the map", () => {
    source.read = () => ["vlans: {", "part({", "  // mtu: 1,", "  vlans: {", "    exchange: { id: 5 },", "  },", "})"].join("\n");
    const vlans = mark({ exchange: { id: 5 } }, "keys.ts:2");

    expect(writtenAt(vlans, "exchange", ["vlans", "exchange"])).toBe("keys.ts:5: ");
    expect(writtenAt(vlans, "exchange", ["switching", "exchange"])).toBe("keys.ts:5: ");
    expect(writtenAt(mark({ mtu: 1 }, "keys.ts:2"), "mtu")).toBe("keys.ts:2: ");
    expect(writtenAt({}, "mtu")).toBe("");
});

test("an error shows the line of the function in `lib/` that writes the key", () => {
    source.read = (file) => (file === "lib/port.ts" ? "part({\n  mtu: 1,\n})" : "port()");

    expect(writtenAt(mark({ mtu: 1 }, "tenants/a.ts:1", "lib/port.ts:1"), "mtu")).toBe("lib/port.ts:2: ");
});

test("two rule lists in a merge below `firewall` or `routing` are an error with the full path", () => {
    const filter = made([{ input: { rules: [accept] } }, { input: { rules: [drop] } }], "device.ts:5");
    const policies = made([{ export: [accept] }, { export: [drop] }], "device.ts:9");

    expect(() => resolve({ firewall: { filter } }, "")).toThrow(
        "device.ts:5: merge: firewall.filter.input.rules is a rule list, but it is written in device.ts:5 and in device.ts:5."
    );
    expect(() => resolve({ routing: { policies } }, "")).toThrow(
        "device.ts:9: merge: routing.policies.export is a rule list, but it is written in device.ts:9 and in device.ts:9."
    );
});

test("two values in a merge of maps are an error with the full path of the field", () => {
    const vlans = made([{ mgmt: { id: 10 } }, { mgmt: { id: 20 } }], "device.ts:5");

    expect(() => resolve({ switching: { vlans } }, "")).toThrow(
        "device.ts:5: merge: switching.vlans.mgmt.id has two values: 10 in device.ts:5, and 20 in device.ts:5."
    );
});

test("an error shows the line that made the map if Circuit cannot read the file", () => {
    source.read = () => {
        throw new Error("ENOENT");
    };

    expect(writtenAt(mark({ mtu: 1 }, "removed.ts:7"), "mtu")).toBe("removed.ts:7: ");
});
