import type { CpuProtection, Device, Finding } from "../../model";
import type { FortiOsNode } from "./tree";

type Kind = keyof CpuProtection;

export class FortiOsNp6 {
    static readonly SECTION = "system np6";

    private static readonly CHIPS: Readonly<Record<string, number>> = { "FG-3700D": 4 };

    private static readonly ANOMALIES = {
        "tcp-syn-fin": "allow",
        "tcp-fin-noack": "trap-to-host",
        "tcp-fin-only": "trap-to-host",
        "tcp-no-flag": "allow",
        "tcp-syn-data": "allow",
        "tcp-winnuke": "trap-to-host",
        "tcp-land": "trap-to-host",
        "udp-land": "trap-to-host",
        "icmp-land": "trap-to-host",
        "icmp-frag": "allow",
        "ipv4-land": "trap-to-host",
        "ipv4-proto-err": "trap-to-host",
        "ipv4-unknopt": "trap-to-host",
        "ipv4-optrr": "trap-to-host",
        "ipv4-optssrr": "trap-to-host",
        "ipv4-optlsrr": "trap-to-host",
        "ipv4-optstream": "trap-to-host",
        "ipv4-optsecurity": "trap-to-host",
        "ipv4-opttimestamp": "trap-to-host",
        "ipv4-csum-err": "drop",
        "tcp-csum-err": "drop",
        "udp-csum-err": "drop",
        "icmp-csum-err": "drop",
        "ipv6-land": "trap-to-host",
        "ipv6-proto-err": "trap-to-host",
        "ipv6-unknopt": "trap-to-host",
        "ipv6-saddr-err": "trap-to-host",
        "ipv6-daddr-err": "trap-to-host",
        "ipv6-optralert": "trap-to-host",
        "ipv6-optjumbo": "trap-to-host",
        "ipv6-opttunnel": "trap-to-host",
        "ipv6-opthomeaddr": "trap-to-host",
        "ipv6-optnsap": "trap-to-host",
        "ipv6-optendpid": "trap-to-host",
        "ipv6-optinvld": "trap-to-host",
    } as const;

    private static readonly MALFORMED: readonly (keyof typeof FortiOsNp6.ANOMALIES)[] = [
        "tcp-syn-fin",
        "tcp-fin-noack",
        "tcp-fin-only",
        "tcp-no-flag",
        "tcp-land",
        "udp-land",
        "icmp-land",
        "ipv4-land",
        "ipv6-land",
        "ipv4-csum-err",
        "tcp-csum-err",
        "udp-csum-err",
        "icmp-csum-err",
        "ipv6-saddr-err",
        "ipv6-daddr-err",
        "ipv6-optinvld",
        "ipv4-optlsrr",
        "ipv4-optssrr",
        "ipv4-optrr",
        "ipv4-optstream",
        "ipv4-opttimestamp",
        "ipv6-optendpid",
    ];

    private static readonly LIMITS: Readonly<Record<Kind, { key: string; factory: number }>> = {
        tcp_syn: { key: "tcpsyn-max", factory: 5_000_000 },
        tcp: { key: "tcp-max", factory: 5_000_000 },
        udp: { key: "udp-max", factory: 5_000_000 },
        icmp: { key: "icmp-max", factory: 1_000_000 },
        sctp: { key: "sctp-max", factory: 1_000_000 },
        esp: { key: "esp-max", factory: 1_000_000 },
        fragments: { key: "ip-frag-max", factory: 1_000_000 },
        other_ip: { key: "ip-others-max", factory: 1_000_000 },
        arp: { key: "arp-max", factory: 1_000_000 },
        other_l2: { key: "l2-others-max", factory: 1_000_000 },
    };

    private static readonly PPS = { min: 10_000, max: 4_000_000_000 } as const;

    static readonly DEFAULTS: Readonly<Record<string, string>> = {
        ...FortiOsNp6.ANOMALIES,
        ...Object.fromEntries(Object.values(FortiOsNp6.LIMITS).map(({ key, factory }) => [key, String(factory)])),
        "enable-shaper": "disable",
    };

    static chips(device: Device): string[] {
        return Array.from({ length: FortiOsNp6.CHIPS[device.model] ?? 0 }, (_, index) => `np6_${index}`);
    }

    static render(section: FortiOsNode, device: Device): void {
        const protection = device.system?.cpu_protection;
        const malformed = device.firewall?.malformed;
        if (!protection && !malformed) return;

        for (const chip of FortiOsNp6.chips(device)) {
            const entry = section.entry(chip);

            if (protection) {
                const hpe = entry.block("hpe");
                for (const kind of Object.keys(FortiOsNp6.LIMITS) as Kind[]) {
                    const limit = protection[kind];
                    if (limit) hpe.set(FortiOsNp6.LIMITS[kind].key, limit.pps);
                }
                hpe.set("enable-shaper", "enable");
            }

            if (malformed) {
                const anomalies = entry.block("fp-anomaly");
                for (const anomaly of FortiOsNp6.MALFORMED) anomalies.set(anomaly, malformed);
            }
        }
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const protection = device.system?.cpu_protection;
        const used = [...(protection ? ["system.cpu_protection"] : []), ...(device.firewall?.malformed ? ["firewall.malformed"] : [])];

        if (used.length && !FortiOsNp6.chips(device).length)
            for (const where of used)
                found.push(`${where}: Circuit writes this only on NP6 chips, and this model has none that Circuit knows. Remove it.`);

        const { min, max } = FortiOsNp6.PPS;
        for (const [kind, limit] of Object.entries(protection ?? {})) {
            if (limit && (!Number.isInteger(limit.pps) || limit.pps < min || limit.pps > max))
                found.push(
                    `system.cpu_protection.${kind}.pps ${limit.pps}: FortiOS accepts an integer from ${min} to ${max}. Write a number in that range.`
                );
        }

        return found;
    }

    static warnings(device: Device): Finding[] {
        if (!device.system?.cpu_protection) return [];

        return [
            {
                level: "warning",
                device: device.name,
                message:
                    "system.cpu_protection: On a FG-3700D, one NP6 chip sent only approximately one packet each second to the CPU, without a flood. This stopped new connections and the management of the firewall. The cause is unknown. Before you apply, connect to the console. If the firewall does not reply, remove the key.",
            },
        ];
    }

    static experimental(device: Device): string[] {
        return [
            ...(device.system?.cpu_protection ? ["system.cpu_protection"] : []),
            ...(device.firewall?.malformed ? ["firewall.malformed"] : []),
        ];
    }
}
