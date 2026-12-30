import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import type { Device } from "../../model";

export class VrpMonitoring {
    private static readonly LOGFILE_CHANNEL = 9;

    private static readonly DEFAULT_LOGFILES = 200;

    private static readonly LOGFILES = { min: 3, max: 500 };

    private static readonly DEFAULT_SYSLOG_PORT = 514;

    private static readonly LOG_LEVEL = {
        emergency: "emergencies",
        alert: "alert",
        critical: "critical",
        error: "error",
        warning: "warning",
        notice: "notification",
        info: "informational",
        debug: "debugging",
    } as const;

    private static readonly FIRST_COLLECTOR = 1;

    private static readonly SAMPLING = { min: 4096, max: 4294967295 };

    private static readonly DEFAULT_TRAP_PORT = 162;

    private static readonly SNMP_GROUP = "circuit";

    private static readonly SNMP_AUTH = { sha1: "sha", sha256: "sha2-256" } as const;
    private static readonly SNMP_PRIVACY = { aes128: "aes128", des: "des56" } as const;

    static flowLines(device: Device): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "sflow") return [];

        const lines = device.connection.host ? [`sflow agent ip ${device.connection.host}`] : [];
        flow.collectors.forEach((collector, index) => {
            const number = VrpMonitoring.FIRST_COLLECTOR + index;
            lines.push(`sflow collector ${number} ip ${collector.address} udp-port ${collector.port ?? 6343}`);
        });

        return [...lines, "#"];
    }

    static portLines(device: Device, port: string): string[] {
        const flow = device.monitoring?.flow_export;
        const observed = flow?.protocol === "sflow" && (!flow.interfaces || flow.interfaces.includes(port));
        if (!observed) return [];

        const lines = flow.collectors.map((_, index) => `sflow sampling collector ${VrpMonitoring.FIRST_COLLECTOR + index}`);
        return [...lines, `sflow sampling rate ${flow.sampling}`, "sflow sampling inbound"];
    }

    static loggingLines(device: Device): string[] {
        const local = device.system?.logging?.local;
        const collectors = device.monitoring?.syslog;
        if (!device.system?.logging && !collectors) return [];

        const lines: string[] = [];
        if (local && local.level !== "debug")
            lines.push(
                `info-center source default channel ${VrpMonitoring.LOGFILE_CHANNEL} log level ${VrpMonitoring.LOG_LEVEL[local.level]}`
            );

        if (local?.files !== undefined && local.files !== VrpMonitoring.DEFAULT_LOGFILES)
            lines.push(`info-center max-logfile-number ${local.files}`);

        for (const collector of collectors ?? []) {
            const level = collector.level === "debug" ? "" : ` level ${VrpMonitoring.LOG_LEVEL[collector.level]}`;
            const port =
                collector.port !== undefined && collector.port !== VrpMonitoring.DEFAULT_SYSLOG_PORT ? ` port ${collector.port}` : "";
            const vrf = collector.vrf ? ` vpn-instance ${collector.vrf}` : "";
            lines.push(`info-center loghost ${collector.address}${vrf}${level}${port}`);
        }

        return [...lines, "#"];
    }

    static snmpLines(device: Device, acl: number | undefined): string[] {
        const snmp = device.monitoring?.snmp;
        if (!snmp) return [];

        const versions = [snmp.community ? "v2c" : "", snmp.users ? "v3" : ""].filter(Boolean).join(" ");
        const guard = acl === undefined ? "" : ` acl ${acl}`;
        const lines = ["snmp-agent", `snmp-agent sys-info version ${versions}`];

        if (snmp.contact) lines.push(`snmp-agent sys-info contact ${snmp.contact}`);
        if (snmp.location) lines.push(`snmp-agent sys-info location ${snmp.location}`);
        if (snmp.community) lines.push(`snmp-agent community read cipher ${Secrets.marker(snmp.community)}${guard}`);
        if (snmp.users) {
            lines.push("snmp-agent mib-view included all iso");
            lines.push(`snmp-agent group v3 ${VrpMonitoring.SNMP_GROUP} privacy read-view all${guard}`);

            for (const [name, user] of Object.entries(snmp.users)) {
                const auth = VrpMonitoring.SNMP_AUTH[user.auth];
                const privacy = VrpMonitoring.SNMP_PRIVACY[user.privacy];
                lines.push(
                    `snmp-agent usm-user v3 ${name}`,
                    `snmp-agent usm-user v3 ${name} group ${VrpMonitoring.SNMP_GROUP}`,
                    `snmp-agent usm-user v3 ${name} authentication-mode ${auth} cipher ${Secrets.marker(user.auth_password)}`,
                    `snmp-agent usm-user v3 ${name} privacy-mode ${privacy} cipher ${Secrets.marker(user.privacy_password)}`
                );
            }
        }

        lines.push(...VrpMonitoring.trapLines(device));
        if (snmp.vrf) lines.push(`snmp-agent protocol vpn-instance ${snmp.vrf}`);
        return [...lines, "#"];
    }

    private static trapLines(device: Device): string[] {
        const snmp = device.monitoring?.snmp;
        const traps = snmp?.traps ?? [];
        if (!traps.length) return [];

        const lines = traps.map((trap) => {
            const port = trap.port !== undefined && trap.port !== VrpMonitoring.DEFAULT_TRAP_PORT ? ` udp-port ${trap.port}` : "";
            const vrf = snmp?.vrf ? ` vpn-instance ${snmp.vrf}` : "";
            return `snmp-agent target-host trap address udp-domain ${trap.address}${port}${vrf} params securityname ${trap.user} v3 privacy`;
        });

        return [...lines, "snmp-agent trap enable"];
    }

    static undo(line: string): string | undefined {
        const target = /^(snmp-agent target-host trap .* params securityname \S+) v3 privacy$/.exec(line);
        return target ? `undo ${target[1]}` : undefined;
    }

    static head(line: string): string | undefined {
        return line.startsWith("snmp-agent target-host trap ") ? line : undefined;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const local = device.system?.logging?.local;
        const { min: fewest, max: most } = VrpMonitoring.LOGFILES;

        if (local?.lines_per_file !== undefined)
            found.push(
                "system.logging.local.lines_per_file: The switch sets the maximum size of a log file in megabytes. Remove lines_per_file."
            );
        if (local?.files !== undefined && !VrpMonitoring.inRange(local.files, VrpMonitoring.LOGFILES))
            found.push(`system.logging.local.files: The switch accepts ${fewest} to ${most} files. Write a number in that range.`);

        const monitoring = device.monitoring ?? {};

        for (const collector of monitoring.syslog ?? []) {
            if (Address.family(collector.address) === "ipv6")
                found.push(`monitoring.syslog ${collector.address}: IPv6 is not tested on a switch. Write an IPv4 address.`);
        }

        for (const source of monitoring.snmp?.allow ?? []) {
            if (Address.family(Address.split(source).addr) === "ipv6")
                found.push(`monitoring.snmp.allow ${source}: IPv6 is not tested on a switch. Write an IPv4 prefix.`);
        }

        (monitoring.snmp?.traps ?? []).forEach((trap, index) => {
            if (Address.family(trap.address) === "ipv6")
                found.push(`monitoring.snmp.traps[${index}].address: IPv6 is not tested on a switch. Write an IPv4 address.`);
            if (trap.community)
                found.push(
                    `monitoring.snmp.traps[${index}].community: The switch removes a receiver only with its community, and shows the community as a cipher that Circuit cannot read. Write user.`
                );
        });

        if (monitoring.transceivers !== undefined) found.push("monitoring.transceivers");
        (monitoring.syslog ?? []).forEach((collector, index) => {
            if (collector.transport_security)
                found.push(
                    `monitoring.syslog[${index}].transport_security: The switch loads a CA only from a file on its flash, and Circuit does not copy the file there. Remove transport_security.`
                );
        });

        const flow = monitoring.flow_export;
        if (flow?.protocol === "ipfix")
            found.push("monitoring.flow_export.protocol ipfix: IPFIX is not tested on a switch. Write sflow or netflow-v9.");
        const sampling = flow?.protocol === "sflow" ? flow.sampling : undefined;
        const { min, max } = VrpMonitoring.SAMPLING;

        if (flow?.protocol === "sflow" && !(sampling !== undefined && VrpMonitoring.inRange(sampling, VrpMonitoring.SAMPLING))) {
            found.push(
                `monitoring.flow_export.sampling: The switch samples a maximum of one packet in ${min}. Write a number from ${min} to ${max}.`
            );
        }

        return found;
    }

    private static inRange(value: number, range: { min: number; max: number }): boolean {
        return Number.isInteger(value) && value >= range.min && value <= range.max;
    }
}
