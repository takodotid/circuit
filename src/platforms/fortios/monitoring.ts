import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import type { Device, Finding, Secret, Severity, SnmpTrapTarget } from "../../model";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

export class FortiOsMonitoring {
    static readonly PROBE_INTERVAL = { min: 1, max: 3600 } as const;

    private static readonly PROBE_NAME_CHARS = 35;

    private static readonly MS_PER_SECOND = 1000;

    private static readonly TRAP_PORT = 162;

    private static readonly SYSLOG_PORT = { udp: 514, tls: 6514 } as const;

    private static readonly SECONDS_PER_MINUTE = 60;

    static readonly COLLECTORS = 4;

    static readonly FLOW_TIMEOUTS = {
        active: { min: 60, max: 3600, default: 1800 },
        inactive: { min: 10, max: 600, default: 15 },
    } as const;

    static readonly LEVEL: Record<Severity, string> = {
        emergency: "emergency",
        alert: "alert",
        critical: "critical",
        error: "error",
        warning: "warning",
        notice: "notification",
        info: "information",
        debug: "debug",
    };

    private static readonly BLOCK_LOG_LEVELS: readonly Severity[] = ["notice", "info", "debug"];

    static blockLogs(device: Device): Finding[] {
        const pools = (device.firewall?.nat?.source ?? []).flatMap((rule) =>
            "to_pool" in rule && rule.port_allocation === "dynamic" ? [rule.to_pool] : []
        );
        const collectors = (device.monitoring?.syslog ?? []).slice(0, FortiOsMonitoring.COLLECTORS);
        if (collectors.some((collector) => FortiOsMonitoring.BLOCK_LOG_LEVELS.includes(collector.level))) return [];

        return [...new Set(pools)].map((pool) => ({
            level: "warning",
            device: device.name,
            message: `firewall.nat.source, to_pool ${pool}: The device logs each block of ports at the level notice. Only that log tells which subscriber used a pool address and port. No collector in monitoring.syslog gets that level. Write a collector with level "notice" or "info".`,
        }));
    }

    static snmp(root: FortiOsNode, device: Device): void {
        const snmp = device.monitoring?.snmp;
        if (!snmp) return;

        const sysinfo = root.block("system snmp sysinfo");
        sysinfo.set("status", "enable");
        if (snmp.contact) sysinfo.set("contact-info", FortiOsTree.quote(snmp.contact));
        if (snmp.location) sysinfo.set("location", FortiOsTree.quote(snmp.location));

        FortiOsMonitoring.communities(root, device);

        const traps = snmp.traps ?? [];
        for (const [name, user] of Object.entries(snmp.users ?? {})) {
            const entry = root.block("system snmp user").entry(name);
            entry.set("security-level", "auth-priv");
            if (snmp.port) entry.set("query-port", snmp.port);
            entry.set("auth-pwd", FortiOsTree.quote(Secrets.marker(user.auth_password)));
            if (user.privacy === "des") entry.set("priv-proto", "des");
            entry.set("priv-pwd", FortiOsTree.quote(Secrets.marker(user.privacy_password)));

            const receivers = traps.filter((target) => target.user === name);
            const ipv4 = receivers.filter((target) => Address.family(target.address) === "ipv4");
            const ipv6 = receivers.filter((target) => Address.family(target.address) === "ipv6");
            if (ipv4.length) entry.set("notify-hosts", ipv4.map((target) => target.address).join(" "));
            if (ipv6.length) entry.set("notify-hosts6", ipv6.map((target) => target.address).join(" "));
            const port = receivers[0]?.port;
            if (port && port !== FortiOsMonitoring.TRAP_PORT) entry.set("trap-rport", port);
        }
    }

    private static communities(root: FortiOsNode, device: Device): void {
        const snmp = device.monitoring?.snmp;
        const communities: { community: Secret; read: boolean; receivers: SnmpTrapTarget[] }[] = [];
        if (snmp?.community) communities.push({ community: snmp.community, read: true, receivers: [] });

        for (const target of snmp?.traps ?? []) {
            if (!target.community) continue;

            const reference = Secrets.referenceOf(target.community);
            const known = communities.find((each) => Secrets.referenceOf(each.community) === reference);
            if (known) known.receivers.push(target);
            else communities.push({ community: target.community, read: false, receivers: [target] });
        }

        communities.forEach(({ community, read, receivers }, index) => {
            const entry = root.block("system snmp community").entry(index + 1);
            entry.set("name", FortiOsTree.quote(Secrets.marker(community)));

            const hosts: { prefix: string; trap: boolean }[] = [
                ...(read ? (snmp?.allow ?? FortiOsNames.allowed(device)) : []).map((prefix) => ({ prefix, trap: false })),
                ...receivers.map((target) => ({ prefix: target.address, trap: true })),
            ];
            for (const family of ["ipv4", "ipv6"] as const) {
                hosts
                    .filter(({ prefix }) => Address.family(Address.host(prefix)) === family)
                    .forEach(({ prefix, trap }, number) => {
                        const network = FortiOsNames.network(prefix);
                        const host = entry.block(family === "ipv4" ? "hosts" : "hosts6").entry(number + 1);
                        host.set(family === "ipv4" ? "ip" : "ipv6", family === "ipv4" ? FortiOsNames.subnet(network) : network);
                        if (receivers.length) host.set("host-type", trap ? "trap" : "query");
                    });
            }

            entry.set("query-v1-status", "disable");
            if (!read) entry.set("query-v2c-status", "disable");
            if (read && snmp?.port) entry.set("query-v2c-port", snmp.port);
            entry.set("trap-v1-status", "disable");
            if (!receivers.length) entry.set("trap-v2c-status", "disable");
            const port = receivers[0]?.port;
            if (port && port !== FortiOsMonitoring.TRAP_PORT) entry.set("trap-v2c-rport", port);
        });
    }

    static logging(root: FortiOsNode, device: Device): void {
        const logging = device.system?.logging;

        root.block("log memory setting").set("status", logging?.local ? "enable" : "disable");
        if (logging?.local && logging.local.level !== "info")
            root.block("log memory filter").set("severity", FortiOsMonitoring.LEVEL[logging.local.level]);

        root.block("log disk setting").set("status", "disable");

        (device.monitoring?.syslog ?? []).slice(0, FortiOsMonitoring.COLLECTORS).forEach((collector, index) => {
            const number = index === 0 ? "" : String(index + 1);
            const setting = root.block(`log syslogd${number} setting`);
            setting.set("status", "enable");
            setting.set("server", FortiOsTree.quote(collector.address));
            if (collector.transport_security) {
                setting.set("mode", "reliable");
                setting.set("enc-algorithm", "high");
            }
            const port =
                collector.port ?? (collector.transport_security ? FortiOsMonitoring.SYSLOG_PORT.tls : FortiOsMonitoring.SYSLOG_PORT.udp);
            if (port !== FortiOsMonitoring.SYSLOG_PORT.udp) setting.set("port", port);

            if (collector.level !== "info")
                root.block(`log syslogd${number} filter`).set("severity", FortiOsMonitoring.LEVEL[collector.level]);
        });
    }

    static flowExport(root: FortiOsNode, device: Device): void {
        const flow = device.monitoring?.flow_export;
        const collector = flow?.collectors[0];
        if (!flow || !collector) return;

        if (flow.protocol === "sflow") {
            const block = root.block("system sflow").set("collector-ip", collector.address);
            if (collector.port && collector.port !== 6343) block.set("collector-port", collector.port);
        }

        if (flow.protocol === "netflow-v9") {
            const block = root.block("system netflow").set("collector-ip", collector.address);
            if (collector.port && collector.port !== 2055) block.set("collector-port", collector.port);

            const { active, inactive } = FortiOsMonitoring.FLOW_TIMEOUTS;
            if (flow.active_timeout && flow.active_timeout !== active.default)
                block.set("active-flow-timeout", flow.active_timeout / FortiOsMonitoring.SECONDS_PER_MINUTE);
            if (flow.idle_timeout && flow.idle_timeout !== inactive.default) block.set("inactive-flow-timeout", flow.idle_timeout);
        }
    }

    static probes(section: FortiOsNode, device: Device): void {
        for (const [name, probe] of Object.entries(device.monitoring?.probes ?? {})) {
            const ipv6 = Address.family(probe.target) === "ipv6";
            const entry = section.entry(name);
            if (ipv6) entry.set("addr-mode", "ipv6");
            entry.set("server", FortiOsTree.quote(Address.canonical(probe.target)));
            if (ipv6) entry.set("protocol", "ping6");
            if (probe.source_address) entry.set(ipv6 ? "source-ip6" : "source-ip", Address.canonical(probe.source_address));
            entry.set("interval", probe.interval * FortiOsMonitoring.MS_PER_SECOND);
            entry.set("update-cascade-interface", "disable");
            entry.set("update-static-route", "disable");
        }
    }

    static probeGaps(device: Device): string[] {
        const found: string[] = [];
        const { min, max } = FortiOsMonitoring.PROBE_INTERVAL;

        for (const [name, probe] of Object.entries(device.monitoring?.probes ?? {})) {
            const where = `monitoring.probes.${name}`;
            if (name.length > FortiOsMonitoring.PROBE_NAME_CHARS)
                found.push(
                    `${where}: The name of a FortiOS link monitor has a maximum of ${FortiOsMonitoring.PROBE_NAME_CHARS} characters. Write a shorter name.`
                );
            if (probe.vrf)
                found.push(`${where}.vrf: A FortiOS link monitor has no VRF setting, and uses the default routing table. Remove vrf.`);
            if (probe.interval < min || probe.interval > max)
                found.push(`${where}.interval ${probe.interval}: FortiOS accepts ${min} to ${max} seconds. Write a number in that range.`);
        }

        return found;
    }
}
