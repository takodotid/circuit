import { expect, test } from "bun:test";
import { Format } from "../../src/studio/app/src/lib/format";

test("a field with an empty list does not show", () => {
    const rule = { if: { protocol: "tcp", tcp_flags: { set: ["fin", "syn"], unset: [] } }, then: "drop" };

    expect(Format.compact(rule)).toBe("if protocol tcp, tcp_flags set fin, syn, then drop");
});

test("a secret shows as its name in the project", () => {
    expect(Format.compact({ password: { secret: "EDGE_01_PASSWORD" } })).toBe('password secret("EDGE_01_PASSWORD")');
    expect(Format.compact({ private_key: { secret_file: "keys/wg.key" } })).toBe('private_key secretFile("keys/wg.key")');
});

test("an empty object shows as on, and a list of objects has a mark between its items", () => {
    expect(Format.compact({ ssh: {} })).toBe("ssh on");
    expect(Format.compact([{ id: 1 }, { id: 2 }])).toBe("id 1 / id 2");
    expect(Format.compact([1, 2])).toBe("1, 2");
});

test("a value of null is empty text, and a field with only an empty value does not show", () => {
    expect(Format.compact(null)).toBe("");
    expect(Format.compact({ mtu: 9000, description: undefined })).toBe("mtu 9000");
});

test("a number of 1 has a noun without an s, and a different number has a noun with an s", () => {
    expect(Format.count(1, "device")).toBe("1 device");
    expect(Format.count(0, "device")).toBe("0 devices");
    expect(Format.count(2, "switch", "switches")).toBe("2 switches");
});
