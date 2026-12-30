import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { AclRule, Device, Family, Ports, Protocol } from "../../model";
import { VrpPolicies } from "./policies";

type Printed = { match: string; description?: string };

export class VrpAcls {
    private static readonly STEP = 5;

    private static readonly MAX_NAME_LENGTH = 32;

    private static readonly LAST_PORT = 65535;

    private static readonly PROTOCOL_NAMES: Record<Family, Readonly<Record<number, string>>> = {
        ipv4: { 1: "icmp", 2: "igmp", 4: "ipinip", 6: "tcp", 17: "udp", 47: "gre", 89: "ospf" },
        ipv6: { 6: "tcp", 17: "udp", 47: "gre", 50: "ipv6-esp", 51: "ipv6-ah", 58: "icmpv6", 89: "ospf" },
    };

    private static readonly ANY: Record<Family, string> = { ipv4: "ip", ipv6: "ipv6" };

    private static readonly PORT_NAMES: Record<"tcp" | "udp", Record<number, string>> = {
        tcp: {
            7: "echo",
            9: "discard",
            13: "daytime",
            19: "chargen",
            20: "ftp-data",
            21: "ftp",
            23: "telnet",
            25: "smtp",
            37: "time",
            43: "whois",
            49: "tacacs",
            53: "domain",
            70: "gopher",
            79: "finger",
            80: "www",
            101: "hostname",
            109: "pop2",
            110: "pop3",
            111: "sunrpc",
            119: "nntp",
            179: "bgp",
            194: "irc",
            512: "exec",
            513: "login",
            514: "cmd",
            515: "lpd",
            517: "talk",
            540: "uucp",
            543: "klogin",
            544: "kshell",
        },
        udp: {
            7: "echo",
            9: "discard",
            37: "time",
            42: "nameserver",
            53: "dns",
            65: "tacacs-ds",
            67: "bootps",
            68: "bootpc",
            69: "tftp",
            90: "dnsix",
            111: "sunrpc",
            123: "ntp",
            137: "netbios-ns",
            138: "netbios-dgm",
            139: "netbios-ssn",
            161: "snmp",
            162: "snmptrap",
            177: "xdmcp",
            434: "mobilip-ag",
            435: "mobilip-mn",
            512: "biff",
            513: "who",
            514: "syslog",
            517: "talk",
            520: "rip",
        },
    };

    static blocks(device: Device): string[] {
        const lines: string[] = [];

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {})) {
            for (const family of ["ipv4", "ipv6"] as const) {
                const printed = VrpAcls.rulesOf(rules ?? [], family);
                if (!printed.length) continue;

                lines.push(VrpAcls.header(name, family));
                printed.forEach(({ match, description }, index) => {
                    const id = (index + 1) * VrpAcls.STEP;
                    lines.push(` rule ${id} ${match}`);
                    if (description) lines.push(` rule ${id} description ${description}`);
                });
                lines.push("#");
            }
        }

        return lines;
    }

    static portLines(device: Device, acl: string | undefined): string[] {
        const rules = acl ? device.switching?.acls?.[acl] : undefined;
        if (!acl || !rules) return [];

        return (["ipv4", "ipv6"] as const)
            .filter((family) => VrpAcls.rulesOf(rules, family).length)
            .map((family) => `traffic-filter ${family === "ipv4" ? "acl" : "ipv6 acl"} ${acl} inbound`);
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {})) {
            const where = `switching.acls.${name}`;
            if (name.length > VrpAcls.MAX_NAME_LENGTH || /^\d+$/.test(name) || !/^[A-Za-z0-9]/.test(name))
                found.push(
                    `${where}: The switch does not accept this name. Write a maximum of ${VrpAcls.MAX_NAME_LENGTH} characters, with a letter or a digit first, and not only digits.`
                );

            (rules ?? []).forEach((rule, index) => {
                const at = `${where}[${index}]`;
                if (rule.rate) found.push(`${at}.rate: A traffic filter on the switch only accepts or drops packets. Remove rate.`);
                if (rule.if?.vlan) found.push(`${at}.if.vlan: An IP ACL on the switch cannot match a VLAN. Remove vlan.`);

                const protocol = rule.if?.protocol;
                const ported = rule.if?.src_port !== undefined || rule.if?.dst_port !== undefined;
                if (ported && protocol && protocol !== "tcp" && protocol !== "udp")
                    found.push(
                        `${at}.if, ports with protocol ${protocol}: Only TCP and UDP have ports. Remove the ports, or write tcp or udp.`
                    );
            });
        }

        for (const { where } of Derive.protocolMatches(device).filter(({ match }) => match.protocol === 0))
            found.push(`${where}.if.protocol 0: The switch reads 0 as all protocols. Remove protocol.`);

        for (const [port, settings] of Object.entries(device.interfaces?.ethernet ?? {})) {
            if (!settings?.ingress_acl) continue;

            const where = `interfaces.ethernet.${port}.ingress_acl`;
            if (settings.in_lag) found.push(`${where} on a LAG member: The switch does not filter the ports of a LAG. Remove ingress_acl.`);
            if (settings.ethertypes)
                found.push(
                    `${where} with ethertypes: The switch filters ethertypes with a different ACL, of layer 2. Remove one of the two.`
                );
        }

        return found;
    }

    static header(name: string, family: Family): string {
        return `acl ${family === "ipv6" ? "ipv6 " : ""}name ${name} advance`;
    }

    private static rulesOf(rules: readonly AclRule[], family: Family): Printed[] {
        const printed: Printed[] = [];
        const seen = new Set<string>();

        for (const rule of rules) {
            for (const words of VrpAcls.matchesOf(rule, family)) {
                if (seen.has(words)) continue;

                seen.add(words);
                printed.push({ match: `${rule.then === "accept" ? "permit" : "deny"} ${words}`, description: rule.description });
            }
        }

        return printed;
    }

    static matchesOf(rule: AclRule, family: Family): string[] {
        const match = rule.if;
        if (match?.family && match.family !== family) return [];

        const sources = VrpAcls.addressesOf(match?.src, family);
        const destinations = VrpAcls.addressesOf(match?.dst, family);
        if (!sources || !destinations) return [];

        const ported = match?.src_port !== undefined || match?.dst_port !== undefined;
        const protocols: (Protocol | number | undefined)[] =
            match?.protocol !== undefined ? [match.protocol] : ported ? ["tcp", "udp"] : [undefined];

        return protocols.flatMap((protocol) =>
            sources.flatMap((source) =>
                destinations.flatMap((destination) =>
                    VrpAcls.portsOf(match?.src_port).flatMap((sourcePort) =>
                        VrpAcls.portsOf(match?.dst_port).map((destinationPort) =>
                            [
                                protocol === undefined ? VrpAcls.ANY[family] : VrpAcls.protocol(protocol, family),
                                ...(source ? ["source", VrpAcls.address(source)] : []),
                                ...(sourcePort ? ["source-port", VrpAcls.port(sourcePort, protocol)] : []),
                                ...(destination ? ["destination", VrpAcls.address(destination)] : []),
                                ...(destinationPort ? ["destination-port", VrpAcls.port(destinationPort, protocol)] : []),
                            ].join(" ")
                        )
                    )
                )
            )
        );
    }

    private static addressesOf(value: string | readonly string[] | undefined, family: Family): (string | undefined)[] | undefined {
        if (value === undefined) return [undefined];

        const ofFamily = [value].flat().filter((prefix) => Address.family(Address.host(prefix)) === family);
        if (!ofFamily.length) return undefined;

        return ofFamily.map((prefix) => (prefix.includes("/") && Address.split(prefix).len === 0 ? undefined : prefix));
    }

    private static address(prefix: string): string {
        const length = prefix.includes("/") ? Address.split(prefix).len : Address.bits(Address.family(prefix));

        if (Address.family(Address.host(prefix)) === "ipv6")
            return VrpPolicies.spell(Address.prefixOf(`${Address.host(prefix)}/${length}`));

        const network = Address.host(Address.prefixOf(`${Address.host(prefix)}/${length}`));
        return `${network} ${length === Address.bits("ipv4") ? "0" : Address.wildcard(length)}`;
    }

    private static portsOf(ports: Ports | undefined): ({ min: number; max: number } | undefined)[] {
        if (ports === undefined) return [undefined];

        return [ports]
            .flat()
            .map((port) => (typeof port === "number" ? { min: port, max: port } : port))
            .map((range) => (range.min === 0 && range.max === VrpAcls.LAST_PORT ? undefined : range));
    }

    private static protocol(protocol: Protocol | number, family: Family): string {
        const number = Derive.protocolNumber(protocol, family);
        return VrpAcls.PROTOCOL_NAMES[family][number] ?? String(number);
    }

    private static port({ min, max }: { min: number; max: number }, protocol: Protocol | number | undefined): string {
        const names = protocol === "tcp" || protocol === "udp" ? VrpAcls.PORT_NAMES[protocol] : {};

        if (min === max) return `eq ${names[min] ?? min}`;
        if (min === 0) return `lt ${max + 1}`;
        if (max === VrpAcls.LAST_PORT) return `gt ${min - 1}`;
        return `range ${min} ${max}`;
    }
}
