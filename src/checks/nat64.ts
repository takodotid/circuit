import { Address } from "../core/address";
import type { Device } from "../model";

type Report = (message: string) => void;

export class Nat64Checks {
    private static readonly PREFIX_LENGTHS: readonly string[] = ["32", "40", "48", "56", "64", "96"];

    private static readonly ZERO_BITS = { first: 64, count: 8 } as const;

    private static readonly WELL_KNOWN = "64:ff9b::/96";

    static check(device: Device, report: Report): void {
        const nat = device.firewall?.nat;

        (nat?.destination ?? []).forEach((rule, index) => {
            if (rule.then === "nat64")
                report(`firewall.nat.destination[${index}]: nat64 also changes the source address. Move the rule to firewall.nat.source.`);
        });

        (nat?.source ?? []).forEach((rule, index) => {
            if (rule.then !== "nat64") return;

            const where = `firewall.nat.source[${index}]${rule.description ? ` (${rule.description})` : ""}`;
            const match = rule.if;
            const dst = [match?.dst].flat().filter((one) => one !== undefined);

            if (match?.dst_address_set !== undefined)
                report(
                    `${where}: nat64 gets its prefix from if.dst, and not from dst_address_set. Write the prefix in if.dst, such as ${Nat64Checks.WELL_KNOWN}.`
                );
            if (dst.length !== 1)
                report(`${where} must have one NAT64 prefix in if.dst. Write one prefix, such as ${Nat64Checks.WELL_KNOWN}.`);
            else Nat64Checks.prefix(`${where}: if.dst`, dst[0]!, report);

            if (match?.family === "ipv4") report(`${where}: nat64 is only for IPv6 packets. Write family: "ipv6", or remove family.`);
            for (const src of [match?.src].flat())
                if (src && Address.isCidr(src) && Address.family(src) === "ipv4")
                    report(
                        `${where}: if.src ${src} is IPv4, but nat64 is only for packets from IPv6 hosts. Write the IPv6 prefix of the hosts.`
                    );
        });

        const dns64 = device.services?.dns64;
        if (!dns64) return;

        if (!device.services?.dns_server)
            report("services.dns64 is a function of the DNS server, but the DNS server is off. Write services.dns_server: true.");
        Nat64Checks.prefix("services.dns64: prefix", dns64.prefix, report);
    }

    private static prefix(where: string, prefix: string, report: Report): void {
        if (!Address.isCidr(prefix) || Address.family(prefix) !== "ipv6") {
            report(`${where} ${prefix} is not an IPv6 prefix. Write the NAT64 prefix, such as ${Nat64Checks.WELL_KNOWN}.`);
            return;
        }

        const { addr, len } = Address.split(prefix);
        if (!Nat64Checks.PREFIX_LENGTHS.includes(String(len))) {
            report(
                `${where} ${prefix} does not have the length of a NAT64 prefix (RFC 6052). The permitted lengths are /${Nat64Checks.PREFIX_LENGTHS.join(", /")}. Write one of them.`
            );
            return;
        }
        if (Address.prefixOf(prefix) !== Address.canonical(prefix)) {
            report(`${where} ${prefix} has bits after its length. Write ${Address.prefixOf(prefix)}.`);
            return;
        }

        const { first, count } = Nat64Checks.ZERO_BITS;
        const shift = BigInt(Address.bits("ipv6") - first - count);
        const reserved = (Address.toNumber(addr)! >> shift) & ((1n << BigInt(count)) - 1n);
        if (len > first && reserved !== 0n)
            report(
                `${where} ${prefix}: bits ${first} to ${first + count - 1} of a NAT64 prefix must be zero (RFC 6052 §2.2). Write a prefix in which these bits are zero.`
            );
    }
}
