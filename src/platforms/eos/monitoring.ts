import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, Severity } from "../../model";
import { EosNames } from "./names";

type Snmp = NonNullable<NonNullable<Device["monitoring"]>["snmp"]>;
type Probe = NonNullable<NonNullable<Device["monitoring"]>["probes"]>[string];

export class EosMonitoring {
    private static readonly SEVERITIES: Readonly<Record<Severity, string>> = {
        emergency: "emergencies",
        alert: "alerts",
        critical: "critical",
        error: "errors",
        warning: "warnings",
        notice: "notifications",
        info: "informational",
        debug: "debugging",
    };

    private static readonly TRAP_LEVEL: Severity = "info";
    private static readonly BUFFER_LEVEL: Severity = "debug";

    private static readonly MAIN_TABLE = "default";

    private static readonly SYSLOG_PORT = 514;
    private static readonly SNMP_PORT = 161;
    private static readonly TRAP_PORT = 162;
    private static readonly SFLOW_PORT = 6343;

    private static readonly SNMP_GROUP = "circuit";
    private static readonly SNMP_VIEW = "circuit";
    private static readonly SNMP_TREE = "iso";

    private static readonly SNMP_ACL = { ipv4: "circuit-snmp", ipv6: "circuit-snmp6" } as const;

    private static readonly ACL_STEP = 10;

    private static readonly SNMP_AUTH = { sha1: "sha", sha256: "sha256" } as const;
    private static readonly SNMP_PRIVACY = { aes128: "aes", des: "des" } as const;

    private static readonly MAX_NAME_SERVERS = 16;

    private static readonly SAMPLING = { safest: 16_384, most: 16_777_215 };

    private static readonly PROBE_INTERVAL = { default: 10, most: 65_535 };

    static readonly RENDERED: readonly string[] = [
        ...["community", "contact", "location", "allow", "port", "vrf"].map((key) => `monitoring.snmp.${key}`),
        ...["auth", "auth_password", "privacy", "privacy_password"].map((key) => `monitoring.snmp.users.*.${key}`),
        ...["address", "port", "community", "user"].map((key) => `monitoring.snmp.traps[].${key}`),
        ...["address", "port", "level", "vrf", "transport_security"].map((key) => `monitoring.syslog[].${key}`),
        ...["protocol", "sampling", "interfaces", "active_timeout", "idle_timeout"].map((key) => `monitoring.flow_export.${key}`),
        ...["address", "port"].map((key) => `monitoring.flow_export.collectors[].${key}`),
        ...["target", "interval", "source_address", "vrf"].map((key) => `monitoring.probes.*.${key}`),
        "monitoring.transceivers",
        ...["servers", "vrf"].flatMap((key) => [`system.dns.${key}`, `system.ntp.${key}`]),
        "services.ntp_server",
        ...["level", "files", "lines_per_file"].map((key) => `system.logging.local.${key}`),
        ...["icmp_redirects", "syn_cookies"].map((key) => `system.ip_stack.${key}`),
        "system.alarms.*.severity",
    ];

    static lines(device: Device): string[] {
        return [
            ...EosMonitoring.dns(device),
            ...EosMonitoring.ntp(device),
            ...EosMonitoring.logging(device),
            ...EosMonitoring.snmp(device),
            ...EosMonitoring.sflow(device),
            ...EosMonitoring.stack(device),
            ...EosMonitoring.probes(device),
        ];
    }

    static interfaceLines(device: Device, name: string): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "sflow" || flow.interfaces === undefined) return [];

        const watched = new Set<string>(flow.interfaces);
        const port = device.interfaces?.ethernet?.[name];
        if (port) {
            const covered = watched.has(name) || (port.in_lag !== undefined && watched.has(port.in_lag));
            return covered || EosNames.isManagement(device, name) ? [] : ["no sflow enable"];
        }

        return device.interfaces?.lag?.[name] && !watched.has(name) ? ["no sflow enable"] : [];
    }

    static refused(device: Device): string[] {
        return [
            ...EosMonitoring.snmpRefusals(device),
            ...EosMonitoring.syslogRefusals(device),
            ...EosMonitoring.flowRefusals(device),
            ...EosMonitoring.probeRefusals(device),
            ...EosMonitoring.systemRefusals(device),
        ];
    }

    private static indented(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    private static sources(device: Device, own: readonly string[] | undefined): readonly string[] | undefined {
        if (own) return own;

        const shared = device.management?.allow;
        if (shared === undefined) return undefined;
        return typeof shared === "string" ? Derive.addressSet(device, shared) : shared;
    }

    private static aclSource(prefix: string): string {
        const { addr, len, family } = Address.split(Address.withLength(prefix));
        return len === Address.bits(family) ? `host ${Address.canonical(addr)}` : Address.prefixOf(`${addr}/${len}`);
    }

    private static table(vrf: string | undefined): string {
        return vrf === undefined ? "" : ` vrf ${vrf}`;
    }

    private static dns(device: Device): string[] {
        const dns = device.system?.dns;
        return (dns?.servers ?? []).map((server, index) => {
            const priority = index === 0 ? "" : ` priority ${index}`;
            return `ip name-server vrf ${dns?.vrf ?? EosMonitoring.MAIN_TABLE} ${Address.canonical(server)}${priority}`;
        });
    }

    private static ntp(device: Device): string[] {
        const ntp = device.system?.ntp;
        const servers = ntp?.servers ?? [];
        const lines = servers.map((server, index) => {
            const host = Address.isValid(Address.host(server)) ? Address.canonical(Address.host(server)) : server;
            return `ntp server${EosMonitoring.table(ntp?.vrf)} ${host}${index === 0 && servers.length > 1 ? " prefer" : ""}`;
        });

        return device.services?.ntp_server ? [...lines, "ntp serve all"] : lines;
    }

    private static logging(device: Device): string[] {
        const lines: string[] = [];

        const local = device.system?.logging?.local;
        if (local && local.level !== EosMonitoring.BUFFER_LEVEL) lines.push(`logging buffered ${EosMonitoring.SEVERITIES[local.level]}`);

        const syslog = device.monitoring?.syslog ?? [];
        const level = syslog[0]?.level;
        if (level && level !== EosMonitoring.TRAP_LEVEL) lines.push(`logging trap ${EosMonitoring.SEVERITIES[level]}`);

        for (const collector of syslog) {
            const port = collector.port === undefined || collector.port === EosMonitoring.SYSLOG_PORT ? "" : ` ${collector.port}`;
            lines.push(`logging${EosMonitoring.table(collector.vrf)} host ${Address.canonical(collector.address)}${port}`);
        }

        return lines;
    }

    private static snmp(device: Device): string[] {
        const snmp = device.monitoring?.snmp;
        if (!snmp) return [];

        const lines = EosMonitoring.snmpSources(device, snmp);
        if (snmp.contact !== undefined) lines.push(`snmp-server contact ${snmp.contact}`);
        if (snmp.location !== undefined) lines.push(`snmp-server location ${snmp.location}`);
        if (snmp.community) lines.push(`snmp-server community ${Secrets.marker(snmp.community)} ro`);
        lines.push(...EosMonitoring.snmpUsers(snmp));

        if (snmp.vrf !== undefined) lines.push(`snmp-server vrf ${snmp.vrf}`, `no snmp-server vrf ${EosMonitoring.MAIN_TABLE}`);
        return [...lines, ...EosMonitoring.snmpTraps(snmp)];
    }

    private static snmpSources(device: Device, snmp: Snmp): string[] {
        const sources = EosMonitoring.sources(device, snmp.allow);
        if (!sources) return [];

        const lines: string[] = [];
        for (const family of ["ipv4", "ipv6"] as const) {
            const own = sources.filter((prefix) => Address.family(prefix) === family);
            const keyword = family === "ipv4" ? "ip" : "ipv6";
            lines.push(
                `${keyword} access-list standard ${EosMonitoring.SNMP_ACL[family]}`,
                ...EosMonitoring.indented(
                    own.map((prefix, index) => `${(index + 1) * EosMonitoring.ACL_STEP} permit ${EosMonitoring.aclSource(prefix)}`)
                )
            );
        }

        for (const family of ["ipv4", "ipv6"] as const)
            lines.push(`snmp-server ${family} access-list ${EosMonitoring.SNMP_ACL[family]}${EosMonitoring.table(snmp.vrf)}`);

        return lines;
    }

    private static snmpUsers(snmp: Snmp): string[] {
        const users = Object.entries(snmp.users ?? {});
        if (!users.length) return [];

        const notifies = (snmp.traps ?? []).some((target) => target.user !== undefined);
        const group = `snmp-server group ${EosMonitoring.SNMP_GROUP} v3 priv read ${EosMonitoring.SNMP_VIEW}`;

        return [
            `snmp-server view ${EosMonitoring.SNMP_VIEW} ${EosMonitoring.SNMP_TREE} included`,
            notifies ? `${group} notify ${EosMonitoring.SNMP_VIEW}` : group,
            ...users.map(([name, user]) => {
                const auth = `auth ${EosMonitoring.SNMP_AUTH[user.auth]} ${Secrets.marker(user.auth_password)}`;
                const privacy = `priv ${EosMonitoring.SNMP_PRIVACY[user.privacy]} ${Secrets.marker(user.privacy_password)}`;
                return `snmp-server user ${name} ${EosMonitoring.SNMP_GROUP} v3 ${auth} ${privacy}`;
            }),
        ];
    }

    private static snmpTraps(snmp: Snmp): string[] {
        const targets = snmp.traps ?? [];
        const lines = targets.flatMap((target) => {
            const host = `snmp-server host ${Address.canonical(target.address)}${EosMonitoring.table(snmp.vrf)}`;
            const port = target.port === undefined || target.port === EosMonitoring.TRAP_PORT ? "" : ` udp-port ${target.port}`;
            return [
                ...(target.community ? [`${host} version 2c ${Secrets.marker(target.community)}${port}`] : []),
                ...(target.user ? [`${host} version 3 priv ${target.user}${port}`] : []),
            ];
        });

        return targets.length ? [...lines, "snmp-server enable traps"] : lines;
    }

    private static sflow(device: Device): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "sflow") return [];

        const lines: string[] = [];
        if (flow.sampling !== undefined) {
            const risky = flow.sampling < EosMonitoring.SAMPLING.safest ? "dangerous " : "";
            lines.push(`sflow sample ${risky}${flow.sampling}`);
        }

        for (const collector of flow.collectors) {
            const port = collector.port === undefined || collector.port === EosMonitoring.SFLOW_PORT ? "" : ` ${collector.port}`;
            lines.push(`sflow destination ${Address.canonical(collector.address)}${port}`);
        }

        return [...lines, "sflow run"];
    }

    private static stack(device: Device): string[] {
        return device.system?.ip_stack?.icmp_redirects ? [] : ["no ip icmp redirect"];
    }

    private static holderOf(device: Device, address: string, vrf: string | undefined): string | undefined {
        const wanted = Address.canonical(address);
        const holder = Derive.holders(device).find(
            ({ settings }) =>
                settings.vrf === vrf &&
                (settings.addresses ?? []).some((entry) => {
                    const own = typeof entry === "string" ? entry : entry.address;
                    return Address.canonical(Address.host(own)) === wanted;
                })
        );

        return holder && EosNames.of(device, holder.name);
    }

    private static probes(device: Device): string[] {
        const probes = Object.entries(device.monitoring?.probes ?? {});
        if (!probes.length) return [];

        const interval = probes[0]![1].interval;
        const body = interval === EosMonitoring.PROBE_INTERVAL.default ? [] : [`interval ${interval}`];

        const named = new Set(probes.flatMap(([, probe]) => probe.vrf ?? []));
        for (const vrf of [undefined, ...named]) {
            const own = probes
                .filter(([, probe]) => probe.vrf === vrf)
                .flatMap(([name, probe]) => EosMonitoring.probe(device, name, probe));
            if (vrf === undefined) body.push(...own);
            else body.push(`vrf ${vrf}`, ...EosMonitoring.indented(own));
        }

        return ["monitor connectivity", ...EosMonitoring.indented(body)];
    }

    private static probe(device: Device, name: string, probe: Probe): string[] {
        const source = probe.source_address === undefined ? undefined : EosMonitoring.holderOf(device, probe.source_address, probe.vrf);
        const through = source === undefined ? [] : [`local-interfaces ${name} address-only`];

        return [
            ...(source === undefined ? [] : [`interface set ${name} ${source}`]),
            `host ${name}`,
            ...EosMonitoring.indented([...through, `ip ${Address.canonical(probe.target)}`]),
        ];
    }

    private static snmpRefusals(device: Device): string[] {
        const snmp = device.monitoring?.snmp;
        if (!snmp) return [];

        const found: string[] = [];
        if (snmp.port !== undefined && snmp.port !== EosMonitoring.SNMP_PORT)
            found.push(`monitoring.snmp.port ${snmp.port}: EOS answers SNMP on UDP ${EosMonitoring.SNMP_PORT} only. Remove port.`);

        (snmp.traps ?? []).forEach((target, index) => {
            if (target.user !== undefined && !Object.hasOwn(snmp.users ?? {}, target.user))
                found.push(
                    `monitoring.snmp.traps[${index}].user ${target.user}: monitoring.snmp.users has no user with that name. Write the name of a user from it.`
                );
        });

        return found;
    }

    private static syslogRefusals(device: Device): string[] {
        const syslog = device.monitoring?.syslog ?? [];
        const found: string[] = [];

        if (new Set(syslog.map((collector) => collector.level)).size > 1)
            found.push("monitoring.syslog: EOS sends the same levels to all collectors. Write the same `level` for each collector.");

        syslog.forEach((collector, index) => {
            if (collector.transport_security)
                found.push(
                    `monitoring.syslog[${index}].transport_security: TLS needs an SSL profile, and Circuit does not build one on EOS at this time. If you remove this key, EOS sends the messages through UDP.`
                );
        });

        return found;
    }

    private static flowRefusals(device: Device): string[] {
        const flow = device.monitoring?.flow_export;
        if (!flow) return [];

        const found: string[] = [];
        if (flow.protocol !== "sflow")
            found.push(
                `monitoring.flow_export.protocol ${flow.protocol}: EOS exports IPFIX only through flow tracking, and Circuit does not build that at this time. Write sflow.`
            );

        if (
            flow.sampling !== undefined &&
            (!Number.isInteger(flow.sampling) || flow.sampling < 1 || flow.sampling > EosMonitoring.SAMPLING.most)
        )
            found.push(
                `monitoring.flow_export.sampling ${flow.sampling}: sFlow on EOS accepts an integer from 1 to ${EosMonitoring.SAMPLING.most}. Write a rate in that range.`
            );

        for (const key of ["active_timeout", "idle_timeout"] as const)
            if (flow[key] !== undefined)
                found.push(`monitoring.flow_export.${key}: sFlow sends packet samples and has no flow timeouts. Remove it.`);

        for (const name of flow.interfaces ?? []) {
            const port = device.interfaces?.ethernet?.[name];
            const sampled = (port && !EosNames.isManagement(device, name)) || device.interfaces?.lag?.[name];
            if (!sampled)
                found.push(
                    `monitoring.flow_export.interfaces: ${name} is not a port or LAG. EOS samples only on Ethernet ports and port channels.`
                );
        }

        return found;
    }

    private static probeRefusals(device: Device): string[] {
        const probes = Object.entries(device.monitoring?.probes ?? {});
        const found: string[] = [];

        if (new Set(probes.map(([, probe]) => probe.interval)).size > 1)
            found.push("monitoring.probes: EOS uses one interval for all hosts. Write the same `interval` for each host.");

        for (const [name, probe] of probes) {
            const where = `monitoring.probes.${name}`;
            if (/\s/.test(name)) found.push(`${where}: EOS gives a host a name of one word. Write the name without spaces.`);
            if (probe.interval > EosMonitoring.PROBE_INTERVAL.most)
                found.push(
                    `${where}.interval ${probe.interval}: EOS accepts 1 to ${EosMonitoring.PROBE_INTERVAL.most} seconds. Write a number in that range.`
                );
            if (probe.source_address !== undefined && EosMonitoring.holderOf(device, probe.source_address, probe.vrf) === undefined)
                found.push(
                    `${where}.source_address ${probe.source_address}: EOS sends from an interface, and no port or interface in that VRF has this address. Write the address of an interface.`
                );
        }

        return found;
    }

    private static systemRefusals(device: Device): string[] {
        const { system, monitoring, services } = device;
        const found: string[] = [];

        if ((system?.dns?.servers.length ?? 0) > EosMonitoring.MAX_NAME_SERVERS)
            found.push(`system.dns.servers: EOS accepts a maximum of ${EosMonitoring.MAX_NAME_SERVERS} name servers. Remove some.`);

        if (services?.ntp_server && !system?.ntp?.servers.length)
            found.push(
                "services.ntp_server without system.ntp: EOS answers time queries only while it gets the time from servers. Write system.ntp."
            );

        const local = system?.logging?.local;
        if (local?.files !== undefined)
            found.push(
                "system.logging.local.files: EOS keeps one log buffer in memory, with its size in messages. It does not rotate files. Remove it."
            );
        if (local?.lines_per_file !== undefined)
            found.push(
                "system.logging.local.lines_per_file: EOS keeps one log buffer in memory, with its size in messages. It does not rotate files. Remove it."
            );

        if (system?.ip_stack?.syn_cookies !== undefined)
            found.push("system.ip_stack.syn_cookies: EOS has no command for SYN cookies. Remove it.");

        for (const name of Object.keys(system?.alarms ?? {}))
            found.push(`system.alarms.${name}: EOS has no command to change the severity of an alarm. Remove it.`);

        if (monitoring?.transceivers === false)
            found.push("monitoring.transceivers false: EOS always reads the temperature, power, and voltage of each optic. Remove it.");

        return found;
    }
}
