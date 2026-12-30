import { expect, test } from "bun:test";
import { address } from "../../src/config/address";

test("an address keeps its value, with or without its length", () => {
    expect(address.host("192.0.2.33/27")).toBe("192.0.2.33");
    expect(address.host("192.0.2.33")).toBe("192.0.2.33");
    expect(address.first("192.0.2.33/27")).toBe("192.0.2.32");
    expect(address.last("192.0.2.32/27")).toBe("192.0.2.63");
    expect(address.last("2001:db8::/32")).toBe("2001:db8:ffff:ffff:ffff:ffff:ffff:ffff");
});

test("an IPv6 address has the format of RFC 5952", () => {
    expect(address.host("2001:DB8:0:0::33/64")).toBe("2001:db8::33");
    expect(address.host("2001:db8:0:1:1:1:1:1")).toBe("2001:db8:0:1:1:1:1:1");
    expect(address.host("2001:db8:0:0:1:0:0:1")).toBe("2001:db8::1:0:0:1");
    expect(address.host("::")).toBe("::");
});

test("the last 32 bits of an IPv6 address can be an IPv4 address", () => {
    expect(address.host("::ffff:192.0.2.1")).toBe("::ffff:c000:201");
    expect(address.family("::ffff:192.0.2.1")).toBe("ipv6");
});

test("a prefix contains and overlaps only addresses of its family", () => {
    expect(address.contains("192.0.2.0/24", "192.0.2.128/25")).toBe(true);
    expect(address.contains("192.0.2.128/25", "192.0.2.0/24")).toBe(false);
    expect(address.contains("::/0", "192.0.2.1")).toBe(false);
    expect(address.overlaps("192.0.2.128/25", "192.0.2.0/24")).toBe(true);
    expect(address.overlaps("192.0.2.0/25", "192.0.2.128/25")).toBe(false);
});

test("the error shows the text that is not an address", () => {
    for (const text of [
        "192.0.2",
        "192.0.2.256",
        "192.0.2.1/33",
        "192.0.2.1/24/8",
        "2001:db8",
        "1::2::3",
        "1:2:3:4:5:6:7::8",
        "2001:db8::g",
    ])
        expect(() => address.host(text as "192.0.2.1")).toThrow(
            `address: ${JSON.stringify(text)} is not an IPv4 or IPv6 address, with or without its length.`
        );
});
