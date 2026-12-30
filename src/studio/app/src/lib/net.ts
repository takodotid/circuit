export type Family = "ipv4" | "ipv6";
export type Range = { family: Family; first: bigint; last: bigint; length: number };

export class Net {
    private static readonly IPV4_BITS = 32;
    private static readonly IPV6_BITS = 128;
    private static readonly IPV4_OCTETS = 4;
    private static readonly OCTET_MAX = 255;
    private static readonly IPV6_GROUPS = 8;

    private static bits(family: Family): number {
        return family === "ipv4" ? Net.IPV4_BITS : Net.IPV6_BITS;
    }

    static parseAddress(text: string): { family: Family; value: bigint } | undefined {
        if (!text.includes(":")) {
            const octets = text.split(".");
            if (octets.length !== Net.IPV4_OCTETS || !octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= Net.OCTET_MAX))
                return undefined;
            return { family: "ipv4", value: octets.reduce((value, octet) => (value << 8n) | BigInt(octet), 0n) };
        }

        const [before, after, extra] = text.split("::");
        if (extra !== undefined || before === undefined) return undefined;

        const groupsOf = (part: string | undefined) => (part ? part.split(":") : []);
        const leading = groupsOf(before);
        const trailing = groupsOf(after);

        const zeros = after === undefined ? 0 : Net.IPV6_GROUPS - leading.length - trailing.length;
        if (zeros < 0) return undefined;
        const groups = [...leading, ...Array<string>(zeros).fill("0"), ...trailing];
        if (groups.length !== Net.IPV6_GROUPS || !groups.every((group) => /^[0-9a-fA-F]{1,4}$/.test(group))) return undefined;

        return { family: "ipv6", value: groups.reduce((value, group) => (value << 16n) | BigInt(parseInt(group, 16)), 0n) };
    }

    static parseRange(text: string): Range | undefined {
        const [addressText, lengthText] = text.split("/");
        const address = Net.parseAddress(addressText ?? "");
        if (!address) return undefined;

        const bits = Net.bits(address.family);
        const length = lengthText === undefined ? bits : Number(lengthText);
        if (!Number.isInteger(length) || length < 0 || length > bits) return undefined;

        const hostBits = (1n << BigInt(bits - length)) - 1n;
        const first = address.value & ~hostBits & ((1n << BigInt(bits)) - 1n);
        return { family: address.family, first, last: first | hostBits, length };
    }

    static covers(outer: string, inner: string): boolean {
        const a = Net.parseRange(outer);
        const b = Net.parseRange(inner);
        return Boolean(a && b && a.family === b.family && a.first <= b.first && b.last <= a.last);
    }

    static samePrefix(a: string, b: string): boolean {
        const x = Net.parseRange(a);
        const y = Net.parseRange(b);
        return Boolean(x && y && x.family === y.family && x.first === y.first && x.length === y.length);
    }

    static sameAddress(a: string, b: string): boolean {
        const x = Net.parseAddress(a.split("/")[0] ?? "");
        const y = Net.parseAddress(b.split("/")[0] ?? "");
        return Boolean(x && y && x.family === y.family && x.value === y.value);
    }

    static lengthOf(text: string): number {
        return Net.parseRange(text)?.length ?? 0;
    }
}
