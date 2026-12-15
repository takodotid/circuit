// Flood limits are DoS policies, `firewall DoS-policy` and `DoS-policy6`: one for each rule and family, on the interface the traffic arrives on, with an entry for every anomaly the device knows.

import type { Device, Finding, FloodLimitRule, FloodLimits } from "../../model";
import { FortiOsFirewall } from "./firewall";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

type Limit = NonNullable<FloodLimits[keyof FloodLimits]>;

export class FortiOsDos {
    static readonly SECTIONS = { ipv4: "firewall DoS-policy", ipv6: "firewall DoS-policy6" } as const;

    /** Each anomaly in the order `show` lists it, with the limit it is and the threshold it holds unused, as FortiOS 6.2.2 printed them in both families. */
    private static readonly ANOMALIES: readonly { name: string; limit: keyof FloodLimits; threshold: number }[] = [
        { name: "tcp_syn_flood", limit: "tcp_syn", threshold: 2000 },
        { name: "tcp_port_scan", limit: "tcp_syn_from_source", threshold: 1000 },
        { name: "tcp_src_session", limit: "tcp_sessions_from_source", threshold: 5000 },
        { name: "tcp_dst_session", limit: "tcp_sessions_to_destination", threshold: 5000 },
        { name: "udp_flood", limit: "udp", threshold: 2000 },
        { name: "udp_scan", limit: "new_udp_sessions_from_source", threshold: 2000 },
        { name: "udp_src_session", limit: "udp_sessions_from_source", threshold: 5000 },
        { name: "udp_dst_session", limit: "udp_sessions_to_destination", threshold: 5000 },
        { name: "icmp_flood", limit: "icmp", threshold: 250 },
        { name: "icmp_sweep", limit: "new_icmp_sessions_from_source", threshold: 100 },
        { name: "icmp_src_session", limit: "icmp_sessions_from_source", threshold: 300 },
        { name: "icmp_dst_session", limit: "icmp_sessions_to_destination", threshold: 1000 },
        { name: "ip_src_session", limit: "sessions_from_source", threshold: 5000 },
        { name: "ip_dst_session", limit: "sessions_to_destination", threshold: 5000 },
        { name: "sctp_flood", limit: "sctp", threshold: 2000 },
        { name: "sctp_scan", limit: "new_sctp_sessions_from_source", threshold: 1000 },
        { name: "sctp_src_session", limit: "sctp_sessions_from_source", threshold: 5000 },
        { name: "sctp_dst_session", limit: "sctp_sessions_to_destination", threshold: 5000 },
    ];

    /** An anomaly's settings that `show` leaves out at their defaults. `quarantine-log` shows `disable` once a quarantine is set. */
    static readonly DEFAULTS: Readonly<Record<string, string>> = {
        status: "disable",
        log: "disable",
        action: "pass",
        quarantine: "none",
        "quarantine-expiry": "5m",
        "quarantine-log": "enable",
    };

    /** Each `then`, as the device writes it. `pass` is the default, which `show` leaves out. */
    private static readonly ACTIONS: Readonly<Record<Limit["then"], string>> = { log: "pass", drop: "block", syn_proxy: "proxy" };

    /** What a threshold takes: `The threshold value 0 must be in the range of 1-2147483647.` */
    private static readonly MAX_THRESHOLD = 2_147_483_647;

    /** The longest quarantine, `364d23h59m`, in minutes. */
    private static readonly MAX_MINUTES = 525_599;

    private static readonly MINUTES_PER_HOUR = 60;
    private static readonly MINUTES_PER_DAY = 1440;

    static render(root: FortiOsNode, device: Device): void {
        const objects = FortiOsFirewall.objects(root, device);
        const counts = { ipv4: 0, ipv6: 0 };

        for (const rule of device.firewall?.flood_limits ?? []) {
            for (const family of FortiOsFirewall.familiesOf(device, rule.if)) {
                const entry = root.block(FortiOsDos.SECTIONS[family]).entry(++counts[family]);
                const match = rule.if;

                if (rule.description) entry.set("comments", FortiOsTree.quote(rule.description));
                // `unsupported()` refuses a rule without an interface: 6.2.2 takes no `any` here.
                entry.set("interface", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.in_interface)));
                entry.set("srcaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.src), match?.src_address_set, family)));
                entry.set("dstaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.dst), match?.dst_address_set, family)));
                entry.set("service", FortiOsTree.quote(objects.service(match, family)));
                FortiOsDos.anomalies(entry.block("anomaly"), rule);
            }
        }
    }

    /** Every anomaly, as `show` prints each: one the rule doesn't limit holds its threshold alone. */
    private static anomalies(block: FortiOsNode, rule: FloodLimitRule): void {
        for (const anomaly of FortiOsDos.ANOMALIES) {
            const entry = block.entry(anomaly.name);
            const limit = rule.limits[anomaly.limit] as Limit | undefined;
            if (!limit) {
                entry.set("threshold", anomaly.threshold);
                continue;
            }

            entry.set("status", "enable");
            entry.set("log", "enable");
            entry.set("action", FortiOsDos.ACTIONS[limit.then]);

            const minutes = "block_source_minutes" in limit ? limit.block_source_minutes : undefined;
            if (minutes !== undefined) {
                entry.set("quarantine", "attacker");
                entry.set("quarantine-expiry", FortiOsDos.expiry(minutes));
                entry.set("quarantine-log", "enable");
            }

            entry.set("threshold", FortiOsDos.valueOf(limit));
        }
    }

    private static valueOf(limit: Limit): number {
        if ("pps" in limit) return limit.pps;
        if ("per_second" in limit) return limit.per_second;
        return limit.max;
    }

    /** Minutes as the device prints a quarantine, `1d5m`: days, hours, and minutes, each left out at 0. */
    static expiry(minutes: number): string {
        const days = Math.floor(minutes / FortiOsDos.MINUTES_PER_DAY);
        const hours = Math.floor((minutes % FortiOsDos.MINUTES_PER_DAY) / FortiOsDos.MINUTES_PER_HOUR);
        const rest = minutes % FortiOsDos.MINUTES_PER_HOUR;
        return `${days ? `${days}d` : ""}${hours ? `${hours}h` : ""}${rest ? `${rest}m` : ""}`;
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];

        (device.firewall?.flood_limits ?? []).forEach((rule, index) => {
            const where = `firewall.flood_limits[${index}]`;
            if (!rule.if?.in_interface)
                found.push(`${where}.if.in_interface, which a FortiOS DoS policy needs: it takes one interface, and not any`);

            for (const [name, limit] of Object.entries(rule.limits) as [string, Limit | undefined][]) {
                if (!limit) continue;
                if (FortiOsDos.valueOf(limit) > FortiOsDos.MAX_THRESHOLD)
                    found.push(
                        `${where}.limits.${name} ${FortiOsDos.valueOf(limit)}, the platform takes up to ${FortiOsDos.MAX_THRESHOLD}`
                    );

                const minutes = "block_source_minutes" in limit ? limit.block_source_minutes : undefined;
                if (minutes !== undefined && minutes > FortiOsDos.MAX_MINUTES)
                    found.push(
                        `${where}.limits.${name}.block_source_minutes ${minutes}, the platform takes up to ${FortiOsDos.MAX_MINUTES}`
                    );
            }
        });

        return found;
    }

    /** A SYN proxy and a source's quarantine took and read back in a test VDOM, but no traffic showed what they do. ICMP past its limit was logged, then dropped. */
    static experimental(device: Device): string[] {
        const found: string[] = [];

        (device.firewall?.flood_limits ?? []).forEach((rule, index) => {
            for (const [name, limit] of Object.entries(rule.limits) as [string, Limit | undefined][]) {
                const where = `firewall.flood_limits[${index}].limits.${name}`;
                if (limit?.then === "syn_proxy") found.push(`${where}.then syn_proxy`);
                if (limit && "block_source_minutes" in limit && limit.block_source_minutes !== undefined)
                    found.push(`${where}.block_source_minutes`);
            }
        });

        return found;
    }

    /** A session a DoS policy matches is not offloaded, so everything a rule matches runs on the CPU (Fortinet's hardware acceleration guide). */
    static warnings(device: Device): Finding[] {
        if (!device.system?.hardware_offload) return [];

        return (device.firewall?.flood_limits ?? []).map((_, index) => ({
            level: "warning",
            device: device.name,
            message: `firewall.flood_limits[${index}]: the NP6 chips don't offload a session a DoS policy matches, so all it matches runs on the CPU. Match only the traffic the limits protect.`,
        }));
    }
}
