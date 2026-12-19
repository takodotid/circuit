import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, Severity } from "../../model";
import { EosNames } from "./names";

type Snmp = NonNullable<NonNullable<Device["monitoring"]>["snmp"]>;
type Probe = NonNullable<NonNullable<Device["monitoring"]>["probes"]>[string];

/** What the switch reports to others and the services it uses for itself: SNMP, syslog, sFlow, probes, DNS, NTP, local logs, and its IP stack. */
export class EosMonitoring {
    /** Circuit's severities as `logging` spells them. */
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

    /** The level EOS sends to collectors, and keeps in its buffer, when not told: it prints neither. */
    private static readonly TRAP_LEVEL: Severity = "info";
    private static readonly BUFFER_LEVEL: Severity = "debug";

    /** The name EOS gives the main routing table. */
    private static readonly MAIN_TABLE = "default";

    /** The ports EOS uses when none is written: syslog (RFC 5424), SNMP, SNMP traps (RFC 3417), and sFlow (RFC 3176). */
    private static readonly SYSLOG_PORT = 514;
    private static readonly SNMP_PORT = 161;
    private static readonly TRAP_PORT = 162;
    private static readonly SFLOW_PORT = 6343;

    /** The group and the view every SNMPv3 user joins, which reads the whole MIB tree. The group is also the receivers' notify view. */
    private static readonly SNMP_GROUP = "circuit";
    private static readonly SNMP_VIEW = "circuit";
    private static readonly SNMP_TREE = "iso";

    /** The ACLs Circuit writes for the sources SNMP answers, one for each family. */
    private static readonly SNMP_ACL = { ipv4: "circuit-snmp", ipv6: "circuit-snmp6" } as const;

    /** The step between two entries of an ACL, as EOS numbers a list entered without numbers. */
    private static readonly ACL_STEP = 10;

    /** Circuit's SNMPv3 methods as `snmp-server user` spells them. */
    private static readonly SNMP_AUTH = { sha1: "sha", sha256: "sha256" } as const;
    private static readonly SNMP_PRIVACY = { aes128: "aes", des: "des" } as const;

    /** How many name servers EOS ranks: its priorities run from 0 to 15. */
    private static readonly MAX_NAME_SERVERS = 16;

    /** The sampling rates sFlow takes without `dangerous`, and the most it takes at all. */
    private static readonly SAMPLING = { safest: 16_384, most: 16_777_215 };

    /** Connectivity Monitor's seconds between two probes when not told, which it doesn't print, and the most it takes. */
    private static readonly PROBE_INTERVAL = { default: 10, most: 65_535 };

    /** The keys of this file, in the form `EosUnsupported` takes: `*` for any name and `[]` for a list's items. */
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

    /** Every top-level line: name servers, NTP, logs, SNMP, sFlow, the IP stack, and probes. A VRF named here must exist first. */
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

    /** What sFlow takes from a port or a LAG: it samples every one until told not to, so a port outside `interfaces` is told. */
    static interfaceLines(device: Device, name: string): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "sflow" || flow.interfaces === undefined) return [];

        const watched = new Set<string>(flow.interfaces);
        const port = device.interfaces?.ethernet?.[name];
        if (port) {
            // A LAG in the list stands for its members, and the management port has no sFlow.
            const covered = watched.has(name) || (port.in_lag !== undefined && watched.has(port.in_lag));
            return covered || EosNames.isManagement(name) ? [] : ["no sflow enable"];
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

    /** The sources a service takes: its own `allow`, or `management.allow`. Undefined when every source may use it. */
    private static sources(device: Device, own: readonly string[] | undefined): readonly string[] | undefined {
        if (own) return own;

        const shared = device.management?.allow;
        if (shared === undefined) return undefined;
        return typeof shared === "string" ? Derive.addressSet(device, shared) : shared;
    }

    /** One address is `host` and the address, as EOS prints a standard ACL entry. */
    private static aclSource(prefix: string): string {
        const { addr, len, family } = Address.split(Address.withLength(prefix));
        return len === Address.bits(family) ? `host ${Address.canonical(addr)}` : Address.prefixOf(`${addr}/${len}`);
    }

    /** A VRF's words in a line, or none for the main table. */
    private static table(vrf: string | undefined): string {
        return vrf === undefined ? "" : ` vrf ${vrf}`;
    }

    /** The first server is the one EOS asks first, at priority 0, which it doesn't print. Each later one is a step behind. */
    private static dns(device: Device): string[] {
        const dns = device.system?.dns;
        return (dns?.servers ?? []).map((server, index) => {
            const priority = index === 0 ? "" : ` priority ${index}`;
            return `ip name-server vrf ${dns?.vrf ?? EosMonitoring.MAIN_TABLE} ${Address.canonical(server)}${priority}`;
        });
    }

    /** EOS has no order of preference among time sources, only one it prefers: the first. It answers time queries only once told. */
    private static ntp(device: Device): string[] {
        const ntp = device.system?.ntp;
        const servers = ntp?.servers ?? [];
        const lines = servers.map((server, index) => {
            const host = Address.isValid(Address.host(server)) ? Address.canonical(Address.host(server)) : server;
            return `ntp server${EosMonitoring.table(ntp?.vrf)} ${host}${index === 0 && servers.length > 1 ? " prefer" : ""}`;
        });

        return device.services?.ntp_server ? [...lines, "ntp serve all"] : lines;
    }

    /** The log kept on the switch, then one level for every collector, then the collectors. */
    private static logging(device: Device): string[] {
        const lines: string[] = [];

        const local = device.system?.logging?.local;
        if (local && local.level !== EosMonitoring.BUFFER_LEVEL) lines.push(`logging buffered ${EosMonitoring.SEVERITIES[local.level]}`);

        // The refusals hold every collector to one level, because `logging trap` is one setting.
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

        // EOS answers in the main table only, until told otherwise.
        if (snmp.vrf !== undefined) lines.push(`snmp-server vrf ${snmp.vrf}`, `no snmp-server vrf ${EosMonitoring.MAIN_TABLE}`);
        return [...lines, ...EosMonitoring.snmpTraps(snmp)];
    }

    /** SNMP answers only its sources: a standard ACL for each family, set on the agent for its VRF. A family with no source gets an empty list. */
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

    /** Each user joins one group that reads the whole tree, at the level that authenticates and encrypts. */
    private static snmpUsers(snmp: Snmp): string[] {
        const users = Object.entries(snmp.users ?? {});
        if (!users.length) return [];

        // A group sends version 3 traps through its notify view.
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

    /** A receiver for each version it gives. The switch sends to it through the VRF SNMP answers in. */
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

    /** Once it has run, sFlow samples every port and LAG: `interfaceLines` leaves out the ones that aren't watched. */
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

    /** EOS sends ICMP redirects until told not to, and Circuit sends none unless asked. */
    private static stack(device: Device): string[] {
        return device.system?.ip_stack?.icmp_redirects ? [] : ["no ip icmp redirect"];
    }

    /** The interface of the device that holds `address` in `vrf`, by its EOS name. */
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

    /** ICMP probes are hosts of Connectivity Monitor. A probe's source is an interface set of the one interface that holds the address. */
    private static probes(device: Device): string[] {
        const probes = Object.entries(device.monitoring?.probes ?? {});
        if (!probes.length) return [];

        // One interval for every probe: the refusals hold them to it.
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
            found.push(`monitoring.snmp.port ${snmp.port}, EOS answers SNMP on UDP ${EosMonitoring.SNMP_PORT} only: remove port`);

        (snmp.traps ?? []).forEach((target, index) => {
            if (target.user !== undefined && !Object.hasOwn(snmp.users ?? {}, target.user))
                found.push(
                    `monitoring.snmp.traps[${index}].user ${target.user}, no user of that name in monitoring.snmp.users: write one of its names`
                );
        });

        return found;
    }

    private static syslogRefusals(device: Device): string[] {
        const syslog = device.monitoring?.syslog ?? [];
        const found: string[] = [];

        // `logging trap` is one level for every collector.
        if (new Set(syslog.map((collector) => collector.level)).size > 1)
            found.push("monitoring.syslog, EOS sends every collector the same levels: give each the same `level`");

        syslog.forEach((collector, index) => {
            if (collector.transport_security)
                found.push(
                    `monitoring.syslog[${index}].transport_security, TLS needs an SSL profile, which Circuit doesn't build on EOS yet: remove it to send over UDP`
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
                `monitoring.flow_export.protocol ${flow.protocol}, EOS exports IPFIX only through flow tracking, which Circuit doesn't build yet: write sflow`
            );

        if (
            flow.sampling !== undefined &&
            (!Number.isInteger(flow.sampling) || flow.sampling < 1 || flow.sampling > EosMonitoring.SAMPLING.most)
        )
            found.push(
                `monitoring.flow_export.sampling ${flow.sampling}, sFlow on EOS takes a whole number from 1 to ${EosMonitoring.SAMPLING.most}: write a rate in that range`
            );

        for (const key of ["active_timeout", "idle_timeout"] as const)
            if (flow[key] !== undefined)
                found.push(`monitoring.flow_export.${key}, sFlow sends packet samples and has no flow timeouts: remove it`);

        for (const name of flow.interfaces ?? []) {
            const port = device.interfaces?.ethernet?.[name];
            const sampled = (port && !EosNames.isManagement(name)) || device.interfaces?.lag?.[name];
            if (!sampled)
                found.push(`monitoring.flow_export.interfaces, ${name} is no port or LAG: EOS samples on Ethernet ports and port channels`);
        }

        return found;
    }

    private static probeRefusals(device: Device): string[] {
        const probes = Object.entries(device.monitoring?.probes ?? {});
        const found: string[] = [];

        // Connectivity Monitor has one interval for every host.
        if (new Set(probes.map(([, probe]) => probe.interval)).size > 1)
            found.push("monitoring.probes, EOS probes every host at one interval: give each the same `interval`");

        for (const [name, probe] of probes) {
            const where = `monitoring.probes.${name}`;
            if (/\s/.test(name)) found.push(`${where}, EOS names a host with one word: write the name without spaces`);
            if (probe.interval > EosMonitoring.PROBE_INTERVAL.most)
                found.push(
                    `${where}.interval ${probe.interval}, EOS takes 1 to ${EosMonitoring.PROBE_INTERVAL.most} seconds: write one in that range`
                );
            if (probe.source_address !== undefined && EosMonitoring.holderOf(device, probe.source_address, probe.vrf) === undefined)
                found.push(
                    `${where}.source_address ${probe.source_address}, EOS sends from an interface and no port or interface in that VRF has it: write an address one has`
                );
        }

        return found;
    }

    /** DNS, NTP, local logs, the IP stack, alarms, and the optics, which EOS reads whatever the config says. */
    private static systemRefusals(device: Device): string[] {
        const { system, monitoring, services } = device;
        const found: string[] = [];

        if ((system?.dns?.servers.length ?? 0) > EosMonitoring.MAX_NAME_SERVERS)
            found.push(`system.dns.servers, EOS ranks at most ${EosMonitoring.MAX_NAME_SERVERS} name servers: write fewer`);

        if (services?.ntp_server && !system?.ntp?.servers.length)
            found.push(
                "services.ntp_server without system.ntp, EOS answers time queries only while it takes time from servers: write system.ntp"
            );

        const local = system?.logging?.local;
        if (local?.files !== undefined)
            found.push("system.logging.local.files, EOS keeps one buffer in memory, sized in messages, and rotates no files: remove it");
        if (local?.lines_per_file !== undefined)
            found.push(
                "system.logging.local.lines_per_file, EOS keeps one buffer in memory, sized in messages, and rotates no files: remove it"
            );

        if (system?.ip_stack?.syn_cookies !== undefined)
            found.push("system.ip_stack.syn_cookies, EOS has no command for SYN cookies: remove it");

        for (const name of Object.keys(system?.alarms ?? {}))
            found.push(`system.alarms.${name}, EOS has no command to change the severity of an alarm: remove it`);

        if (monitoring?.transceivers === false)
            found.push("monitoring.transceivers false, EOS reads every optic's temperature, power, and voltage and can't stop: remove it");

        return found;
    }
}
