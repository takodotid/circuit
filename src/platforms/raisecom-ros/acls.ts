import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { AclRule, Device, Family, Ports, Protocol } from "../../model";

export class RaisecomRosAcls {
    private static readonly FIRST: Record<Family, number> = { ipv4: 2001, ipv6: 7001 };

    static readonly MAX_LISTS = 999;

    private static readonly STEP = 10;
    private static readonly LAST_RULE = 65_535;

    private static readonly NAME_LENGTH = 32;
    private static readonly SUFFIX: Record<Family, string> = { ipv4: "-v4", ipv6: "-v6" };

    private static readonly PROTOCOL_NAMES: Record<Family, Readonly<Record<number, string>>> = {
        ipv4: { 1: "icmp", 2: "igmp", 6: "tcp", 17: "udp" },
        ipv6: { 6: "tcp", 17: "udp", 58: "icmpv6" },
    };

    private static readonly ANY: Record<Family, string> = { ipv4: "ip", ipv6: "ipv6" };

    private static readonly LAST_PORT = 65_535;

    static number(device: Device, acl: string, family: Family): number | undefined {
        const names = Object.keys(device.switching?.acls ?? {});
        const rules = device.switching?.acls?.[acl];
        if (!rules || !RaisecomRosAcls.rulesOf(rules, family).length) return undefined;
        return RaisecomRosAcls.FIRST[family] + names.indexOf(acl);
    }

    static blocks(device: Device): string[] {
        const lines: string[] = [];

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {})) {
            for (const family of ["ipv4", "ipv6"] as const) {
                const number = RaisecomRosAcls.number(device, name, family);
                if (number === undefined) continue;

                const matches = RaisecomRosAcls.rulesOf(rules ?? [], family);
                lines.push(`access-list ${number} name ${name}${RaisecomRosAcls.SUFFIX[family]}`);
                matches.forEach((match, index) => lines.push(`  rule ${(index + 1) * RaisecomRosAcls.STEP} ${match}`));
                const everything = `${RaisecomRosAcls.ANY[family]} any any`;
                if (!matches.some((match) => match.split(" ").slice(1).join(" ") === everything))
                    lines.push(`  rule ${RaisecomRosAcls.LAST_RULE} permit ${everything}`);
                lines.push("!");
            }
        }

        return lines;
    }

    static portLines(device: Device, acl: string | undefined): string[] {
        if (!acl) return [];

        return (["ipv4", "ipv6"] as const).flatMap((family) => {
            const number = RaisecomRosAcls.number(device, acl, family);
            return number === undefined ? [] : [`filter ingress access-list ${number}`];
        });
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const acls = Object.entries(device.switching?.acls ?? {});

        if (acls.length > RaisecomRosAcls.MAX_LISTS)
            found.push(
                `switching.acls, ${acls.length} ACLs: The switch has ${RaisecomRosAcls.MAX_LISTS} extended lists of each family. Remove the others.`
            );

        for (const [name, rules] of acls) {
            const where = `switching.acls.${name}`;
            const longest = RaisecomRosAcls.NAME_LENGTH - RaisecomRosAcls.SUFFIX.ipv4.length;
            if (name.length > longest || /\s/.test(name))
                found.push(
                    `${where}: The name of an ACL on this platform has a maximum of ${longest} characters and no spaces, because Circuit adds -v4 or -v6 to it. Write a different name.`
                );

            (rules ?? []).forEach((rule, index) => {
                const at = `${where}[${index}]`;
                if (rule.description) found.push(`${at}.description: A rule on this platform has no description. Remove description.`);
                if (rule.rate) found.push(`${at}.rate: An ACL on this platform only accepts or drops packets. Remove rate.`);
                if (rule.if?.vlan) found.push(`${at}.if.vlan: An IP access-list of the switch cannot match a VLAN. Remove vlan.`);

                const protocol = rule.if?.protocol;
                const ported = rule.if?.src_port !== undefined || rule.if?.dst_port !== undefined;
                if (ported && protocol !== undefined && protocol !== "tcp" && protocol !== "udp")
                    found.push(
                        `${at}.if, ports with protocol ${protocol}: Only TCP and UDP have ports. Remove the ports, or write protocol tcp or udp.`
                    );
                if (protocol === 0) found.push(`${at}.if.protocol 0: The switch rejects protocol 0. Write a different protocol.`);

                for (const key of ["src_port", "dst_port"] as const)
                    if (RaisecomRosAcls.portsOf(rule.if?.[key]).some((port) => port && port.min !== port.max))
                        found.push(`${at}.if.${key}: A rule on this platform matches one port, not a range. Write a list of the ports.`);
            });
        }

        for (const [port, settings] of Derive.ports(device)) {
            if (!settings.ingress_acl) continue;

            const where = `interfaces.ethernet.${port}.ingress_acl`;
            if (settings.in_lag)
                found.push(`${where} on a LAG member: Circuit tested an ACL only on a port that is not in a LAG. Remove ingress_acl.`);
            else if (!settings.access_vlan && !settings.trunk_vlans && !settings.qinq_vlan)
                found.push(`${where} on a port that does not switch: Circuit tested an ACL only on switched ports. Remove ingress_acl.`);
            if (settings.ethertypes)
                found.push(
                    `${where} with ethertypes: It is not known in which sequence the switch checks the two lists. Remove one of them.`
                );
        }

        return found;
    }

    private static rulesOf(rules: readonly AclRule[], family: Family): string[] {
        const printed: string[] = [];
        const seen = new Set<string>();

        for (const rule of rules) {
            for (const words of RaisecomRosAcls.matchesOf(rule, family)) {
                if (seen.has(words)) continue;

                seen.add(words);
                printed.push(`${rule.then === "accept" ? "permit" : "deny"} ${words}`);
            }
        }

        return printed;
    }

    private static matchesOf(rule: AclRule, family: Family): string[] {
        const match = rule.if;
        if (match?.family && match.family !== family) return [];

        const sources = RaisecomRosAcls.addressesOf(match?.src, family);
        const destinations = RaisecomRosAcls.addressesOf(match?.dst, family);
        if (!sources || !destinations) return [];

        const ported = match?.src_port !== undefined || match?.dst_port !== undefined;
        const protocols: (Protocol | number | undefined)[] =
            match?.protocol !== undefined ? [match.protocol] : ported ? ["tcp", "udp"] : [undefined];

        return protocols.flatMap((protocol) =>
            sources.flatMap((source) =>
                RaisecomRosAcls.portsOf(match?.src_port).flatMap((sourcePort) =>
                    destinations.flatMap((destination) =>
                        RaisecomRosAcls.portsOf(match?.dst_port).map((destinationPort) =>
                            [
                                protocol === undefined ? RaisecomRosAcls.ANY[family] : RaisecomRosAcls.protocol(protocol, family),
                                RaisecomRosAcls.address(source, family),
                                ...(sourcePort ? [`${sourcePort.min}`] : []),
                                RaisecomRosAcls.address(destination, family),
                                ...(destinationPort ? [`${destinationPort.min}`] : []),
                            ].join(" ")
                        )
                    )
                )
            )
        );
    }

    private static protocol(protocol: Protocol | number, family: Family): string {
        const number = Derive.protocolNumber(protocol, family);
        return RaisecomRosAcls.PROTOCOL_NAMES[family][number] ?? String(number);
    }

    private static addressesOf(value: string | readonly string[] | undefined, family: Family): (string | undefined)[] | undefined {
        if (value === undefined) return [undefined];

        const ofFamily = [value].flat().filter((prefix) => Address.family(Address.host(prefix)) === family);
        if (!ofFamily.length) return undefined;

        return ofFamily.map((prefix) => (prefix.includes("/") && Address.split(prefix).len === 0 ? undefined : Address.withLength(prefix)));
    }

    private static address(prefix: string | undefined, family: Family): string {
        if (!prefix) return "any";

        const { len } = Address.split(prefix);
        const network = Address.prefixOf(prefix);
        if (family === "ipv6") return network.toUpperCase();
        return `${Address.host(network)} ${Address.netmask(len)}`;
    }

    private static portsOf(ports: Ports | undefined): ({ min: number; max: number } | undefined)[] {
        if (ports === undefined) return [undefined];

        return [ports]
            .flat()
            .map((port) => (typeof port === "number" ? { min: port, max: port } : port))
            .map((range) => (range.min === 0 && range.max === RaisecomRosAcls.LAST_PORT ? undefined : range));
    }
}
