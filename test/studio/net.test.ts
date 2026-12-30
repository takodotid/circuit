import { expect, test } from "bun:test";
import { Net } from "../../src/studio/app/src/lib/net";

test("an address of each family becomes a number", () => {
    expect(Net.parseAddress("192.0.2.5")).toEqual({ family: "ipv4", value: 0xc0000205n });
    expect(Net.parseAddress("2001:db8::5")).toEqual({ family: "ipv6", value: 0x20010db8000000000000000000000005n });
    expect(Net.parseAddress("::")).toEqual({ family: "ipv6", value: 0n });
});

test("a text that is not an address gives no result", () => {
    for (const text of ["", "192.0.2", "192.0.2.256", "2001:db8::1::2", "2001:db8", "1:2:3:4:5:6:7:8:9", "edge-01"])
        expect(Net.parseAddress(text), text).toBeUndefined();
    for (const text of ["192.0.2.0/33", "2001:db8::/129", "192.0.2.0/x"]) expect(Net.parseRange(text), text).toBeUndefined();
});

test("a prefix contains its addresses and its smaller prefixes, but not an address of the other family", () => {
    expect(Net.covers("192.0.2.0/24", "192.0.2.255")).toBe(true);
    expect(Net.covers("192.0.2.0/24", "192.0.2.128/25")).toBe(true);
    expect(Net.covers("192.0.2.128/25", "192.0.2.0/24")).toBe(false);
    expect(Net.covers("0.0.0.0/0", "2001:db8::1")).toBe(false);
});

test("the short text and the full text of an address or a prefix are equal", () => {
    expect(Net.sameAddress("2001:db8::1/64", "2001:0db8:0:0:0:0:0:1")).toBe(true);
    expect(Net.samePrefix("2001:db8::/32", "2001:0db8::/32")).toBe(true);
    expect(Net.samePrefix("2001:db8::/32", "2001:db8::/48")).toBe(false);
});

test("an address without a prefix length has the full length of its family", () => {
    expect(["192.0.2.5", "2001:db8::5", "192.0.2.0/24"].map(Net.lengthOf)).toEqual([32, 128, 24]);
});
