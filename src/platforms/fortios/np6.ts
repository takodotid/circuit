// The NP6 chips' own protection, under `config system np6`: the anomaly checks they run before any policy, `config fp-anomaly`, and the host protection engine, which limits what reaches the CPU, `config hpe`. Each chip is an entry the device holds whatever the config says, so the plan never creates or deletes one. Each chip gets the same settings.

import type { CpuProtection, Device, Finding } from "../../model";
import type { FortiOsNode } from "./tree";

type Kind = keyof CpuProtection;

export class FortiOsNp6 {
    static readonly SECTION = "system np6";

    /** How many NP6 chips each model has, `np6_0` and on, as `show system np6` named them on a FG-3700D. */
    private static readonly CHIPS: Readonly<Record<string, number>> = { "FG-3700D": 4 };

    /** Every anomaly check, with what the factory sets it to, as `show full-configuration system np6` printed it on 6.2.2. The checksum checks take only `drop` and `trap-to-host`, which hands a packet to the CPU. */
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

    /**
     * The checks `firewall.malformed` sets to `drop`. The rest stay as the factory set them. A SYN with data, urgent data to port 139, and a fragmented ICMP message are legal. RFC 7126 keeps the unknown and security IPv4 options, and RFC 9288 permits the other IPv6 ones. `*-proto-err` means a protocol the chip doesn't process, as a Fortinet technical note says.
     */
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
        // RFC 4291: a multicast source, and an unspecified or loopback destination.
        "ipv6-saddr-err",
        "ipv6-daddr-err",
        "ipv6-optinvld",
        // RFC 7126 sections 4.3 to 4.7.
        "ipv4-optlsrr",
        "ipv4-optssrr",
        "ipv4-optrr",
        "ipv4-optstream",
        "ipv4-opttimestamp",
        // RFC 9288 section 4.4.13.
        "ipv6-optendpid",
    ];

    /** Each kind's limit in `config hpe`, with the factory's value in packets per second, from Fortinet's 6.2.2 CLI reference and `show full-configuration system np6`. */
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

    /** What a limit takes, in packets per second (Fortinet's 6.2.2 CLI reference). */
    private static readonly PPS = { min: 10_000, max: 4_000_000_000 } as const;

    /** The settings `show` leaves out at their defaults, which the plan counts as held. */
    static readonly DEFAULTS: Readonly<Record<string, string>> = {
        ...FortiOsNp6.ANOMALIES,
        ...Object.fromEntries(Object.values(FortiOsNp6.LIMITS).map(({ key, factory }) => [key, String(factory)])),
        "enable-shaper": "disable",
    };

    /** The chips' names on the device's model, none on a model Circuit knows no NP6 of. */
    static chips(device: Device): string[] {
        return Array.from({ length: FortiOsNp6.CHIPS[device.model] ?? 0 }, (_, index) => `np6_${index}`);
    }

    /** Each chip gets the limits before the engine starts, so it never drops at the factory's limits on the way. */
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
            for (const where of used) found.push(`${where}, which Circuit writes on NP6 chips only`);

        const { min, max } = FortiOsNp6.PPS;
        for (const [kind, limit] of Object.entries(protection ?? {})) {
            if (limit && (!Number.isInteger(limit.pps) || limit.pps < min || limit.pps > max))
                found.push(`system.cpu_protection.${kind}.pps ${limit.pps}, a whole number from ${min} to ${max}`);
        }

        return found;
    }

    /** On a FG-3700D, one chip of four passed almost nothing to the CPU with the engine on. Why is unknown (TRAPS.md). */
    static warnings(device: Device): Finding[] {
        if (!device.system?.cpu_protection) return [];

        return [
            {
                level: "warning",
                device: device.name,
                message:
                    "system.cpu_protection: on a FG-3700D it made one NP6 chip pass about one packet a second to the CPU, with no flood, which stalled new connections and the firewall's management. The cause is unknown. Have the console at hand, and take the key out if the firewall stops answering.",
            },
        ];
    }

    /** A FG-3700D took the engine with every limit at its largest, and one anomaly check at `drop`, and gave both back. No flood came to show what either drops (TRAPS.md). */
    static experimental(device: Device): string[] {
        return [
            ...(device.system?.cpu_protection ? ["system.cpu_protection"] : []),
            ...(device.firewall?.malformed ? ["firewall.malformed"] : []),
        ];
    }
}
