import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import { Utils } from "../../core/utils";
import type { Device, Ethertype, Limit, Port, Prefix, RateLimit, Severity, SnmpUser, Switched, Vrrp } from "../../model";
import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import { RaisecomRosAcls } from "./acls";
import { RaisecomRosBgp } from "./bgp";
import { RaisecomRosIsis } from "./isis";
import { RaisecomRosOspf } from "./ospf";
import { RaisecomRosQos } from "./qos";
import { RaisecomRosRouting } from "./routing";
import { RaisecomRosServices } from "./services";
import { RaisecomRosSwitching } from "./switching";

export class RaisecomRosRender {
    static readonly MANAGEMENT_ACL = 1000;

    static readonly SNMP_ACL = 1001;

    private static readonly FIRST_MAC_ACL = 3001;

    private static readonly RULE_STEP = 10;
    private static readonly DENY_RULE = 100;

    private static readonly LOG_LEVELS: Record<Severity, number> = {
        emergency: 0,
        alert: 1,
        critical: 2,
        error: 3,
        warning: 4,
        notice: 5,
        info: 6,
        debug: 7,
    };

    static readonly MAC_LIMIT_MAX = 1024;

    static readonly BITS_PER_KBIT = 1000;
    static readonly BYTES_PER_KB = 1000;

    static readonly RATE_KBPS_MAX = 100_000_000;
    static readonly BURST_KB = { min: 1, max: 4096 };

    static readonly STORM_PPS = { min: 1, max: 262_143 };

    private static readonly KBITS_PER_MEGABIT = 1000;

    private static readonly ETHERTYPES: Record<Ethertype, string> = { ipv4: "ip", arp: "arp", ipv6: "86dd ffff" };

    private static readonly LOG_DEFAULTS = { level: 6, port: 514 };

    static readonly SNMP_AUTH: Partial<Record<SnmpUser["auth"], string>> = { sha1: "sha" };

    private static readonly SNMP_GROUP = "circuit";

    static portKbps(device: Device, port: string): number | undefined {
        const speed = Catalog.highestSpeed(device, port);
        return speed === undefined ? undefined : Catalog.megabits(speed) * RaisecomRosRender.KBITS_PER_MEGABIT;
    }

    static bpduGuard(device: Device): boolean {
        return Derive.ports(device).some(([, port]) => typeof port.stp === "object" && port.stp.bpdu_guard);
    }

    static switches(settings: Switched): boolean {
        return Boolean(settings.access_vlan || settings.trunk_vlans || settings.qinq_vlan);
    }

    private static lldpRuns(device: Device, name: string, port: Port): boolean {
        if (port.lldp !== undefined) return port.lldp;

        const lldp = device.switching?.lldp;
        if (!lldp || lldp === true) return Boolean(lldp);
        return lldp.interfaces.includes(name) || (port.in_lag !== undefined && lldp.interfaces.includes(port.in_lag));
    }

    private static lldpOn(device: Device): boolean {
        return Boolean(device.switching?.lldp) || Derive.ports(device).some(([, port]) => port.lldp === true);
    }

    static vlanList(ids: number[]): string {
        const sorted = [...new Set(ids)].sort((a, b) => a - b);
        const ranges: string[] = [];

        for (let i = 0; i < sorted.length; i++) {
            let end = i;
            while (sorted[end + 1] === sorted[end]! + 1) end++;
            ranges.push(i === end ? `${sorted[i]}` : `${sorted[i]}-${sorted[end]}`);
            i = end;
        }

        return ranges.join(",");
    }

    static of(device: Device): string {
        const lines: string[] = [];
        const vlans = device.switching?.vlans ?? {};
        const vlanId = (name: string) => vlans[name]!.id;
        const management = device.management ?? {};
        const allow = RaisecomRosRender.managementAllow(device);

        const ids = Object.values(vlans).flatMap((vlan) => (vlan ? [vlan.id] : []));
        if (ids.length) lines.push(`create vlan ${RaisecomRosRender.vlanList(ids)} active`);
        lines.push(...RaisecomRosSwitching.privateVlans(device, vlanId, RaisecomRosRender.vlanList));
        if (ids.length) lines.push("!");

        lines.push(...RaisecomRosQos.lines(device), ...RaisecomRosRouting.vrfs(device));
        const lagNumbers = Derive.lagIds(device);

        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {})) {
            if (!lag) continue;

            lines.push(`interface port-channel ${lagNumbers.get(name)}`);
            if (lag.description) lines.push(`description ${lag.description}`);
            if (lag.mode === "static") lines.push("mode manual");
            lines.push(...RaisecomRosRender.switching(lag, vlanId), ...RaisecomRosRender.rateLimit(lag.rate_limit));
            if (lag.dhcp_trusted) lines.push("ip dhcp snooping trust");
            lines.push("!");
        }

        if (allow.length) lines.push(...RaisecomRosRender.accessList(RaisecomRosRender.MANAGEMENT_ACL, "management", allow));
        const snmp = device.monitoring?.snmp;
        const snmpSources = snmp?.allow;
        if (snmpSources) lines.push(...RaisecomRosRender.accessList(RaisecomRosRender.SNMP_ACL, "snmp", snmpSources));
        lines.push(...RaisecomRosAcls.blocks(device));
        lines.push(...RaisecomRosServices.pools(device));

        const ports = RaisecomRosRender.ports(device);

        ports.forEach((port, index) => {
            const ethertypes = device.interfaces?.ethernet?.[port]?.ethertypes;
            if (!ethertypes) return;

            lines.push(`access-list ${RaisecomRosRender.ethertypeAcl(index)}`);
            ethertypes.forEach((type, rule) =>
                lines.push(
                    `  rule ${(rule + 1) * RaisecomRosRender.RULE_STEP} permit any any ethertype ${RaisecomRosRender.ETHERTYPES[type]}`
                )
            );
            lines.push(`  rule ${RaisecomRosRender.DENY_RULE} deny any any`, "!");
        });

        for (const [name, user] of Object.entries(device.system?.users ?? {}))
            if (user) lines.push(`user name ${name} password ${Secrets.marker(user.password)}`);
        if (management.privilege_password) lines.push(`enable password ${Secrets.marker(management.privilege_password)}`);
        lines.push(`hostname ${device.name}`);

        const timezone = device.system?.timezone;
        if (timezone) {
            const minutes = Utils.timeZoneOffset(timezone);
            const absolute = Math.abs(minutes);
            lines.push(`clock timezone ${minutes < 0 ? "-" : "+"} ${Math.floor(absolute / 60)} ${absolute % 60} 0`);
        }

        lines.push("!");

        ports.forEach((port, index) => {
            const settings = device.interfaces?.ethernet?.[port];
            const lldpOff =
                settings !== undefined && RaisecomRosRender.lldpOn(device) && !RaisecomRosRender.lldpRuns(device, port, settings);
            const portLines =
                settings && RaisecomRosRouting.routes(settings)
                    ? RaisecomRosRender.routedPort(device, port, settings, lldpOff)
                    : RaisecomRosRender.physicalPort(device, settings, vlanId, lagNumbers, lldpOff);
            lines.push(
                `interface ${Catalog.spell(device.platform, device.model, port)}`,
                ...portLines,
                ...(settings?.ethertypes ? [`filter ingress access-list ${RaisecomRosRender.ethertypeAcl(index)}`] : []),
                "!"
            );
        });

        lines.push(...RaisecomRosRouting.loopbacks(device));

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            if (!iface) continue;

            lines.push(
                `interface vlan ${vlanId(iface.vlan)}`,
                ...RaisecomRosRouting.layer3(device, name, iface),
                ...RaisecomRosServices.interfaceLines(device, name)
            );

            for (const group of iface.vrrp ?? []) lines.push(...RaisecomRosRender.vrrp(group));

            lines.push("!");
        }

        lines.push(...RaisecomRosOspf.process(device), ...RaisecomRosIsis.process(device), ...RaisecomRosBgp.lines(device));

        if (Derive.ports(device).some(([, port]) => port.storm_control)) lines.push("storm-control detection enable");
        if (device.monitoring?.transceivers) lines.push("transceiver ddm enable");
        const switching = device.switching;
        if (RaisecomRosRender.lldpOn(device)) lines.push("lldp enable");
        if (switching?.stp) {
            lines.push("spanning-tree enable");
            if (switching.stp.priority !== undefined) lines.push(`spanning-tree priority ${switching.stp.priority}`);
            if (RaisecomRosRender.bpduGuard(device)) lines.push("spanning-tree bpduguard enable");
        }
        if (switching?.dhcp_snooping) lines.push("ip dhcp snooping");
        if (switching?.arp_inspection) lines.push(RaisecomRosSwitching.ARP_INSPECTION);
        lines.push(...RaisecomRosServices.relayGlobal(device));

        lines.push("no snmp-server community public", "no snmp-server community private");
        if (snmp?.community) lines.push(`snmp-server community ${Secrets.marker(snmp.community)} ro`);

        const snmpUsers = Object.entries(snmp?.users ?? {});
        if (snmpUsers.length) lines.push(`snmp-server access ${RaisecomRosRender.SNMP_GROUP} read internet usm authpriv`);

        for (const [name, user] of snmpUsers) {
            const authentication = `authentication ${RaisecomRosRender.SNMP_AUTH[user.auth]} ${Secrets.marker(user.auth_password)}`;
            const privacy = `privacy ${user.privacy} ${Secrets.marker(user.privacy_password)}`;
            lines.push(
                `snmp-server user ${name} ${authentication} ${privacy}`,
                `snmp-server group ${RaisecomRosRender.SNMP_GROUP} user ${name} usm`
            );
        }

        lines.push(...RaisecomRosServices.trapHosts(device));

        const snmpAcl = snmpSources ? RaisecomRosRender.SNMP_ACL : allow.length ? RaisecomRosRender.MANAGEMENT_ACL : undefined;
        if ((snmp?.community || snmpUsers.length) && snmpAcl) lines.push(`snmp-server access-list ${snmpAcl}`);

        for (const [via, session] of RaisecomRosRouting.bfdSessions(device)) {
            lines.push(`bfd ${session.id} bind peer-ip ${via} interface vlan ${vlanId(session.vlan)}`, "session enable", "!");
        }

        lines.push(...RaisecomRosRouting.staticRoutes(device), ...RaisecomRosServices.reservations(device));

        if (management.telnet) {
            lines.push("telnet-server enable");
            if (allow.length) lines.push(`telnet-server access-list ${RaisecomRosRender.MANAGEMENT_ACL}`);
        } else lines.push("telnet-server disable");

        const ssh = management.ssh;
        if (ssh?.auth_timeout) lines.push(`ssh2 server authentication-timeout ${ssh.auth_timeout}`);
        if (ssh?.auth_retries) lines.push(`ssh2 server authentication-retries ${ssh.auth_retries}`);
        if (ssh && allow.length) lines.push(`ssh2 access-list ${RaisecomRosRender.MANAGEMENT_ACL}`);

        const ntp = device.system?.ntp;
        if (ntp?.servers.length) lines.push("ntp enable", ...ntp.servers.map((server) => `ntp server ${server}`));

        for (const host of device.monitoring?.syslog ?? []) {
            const level = RaisecomRosRender.LOG_LEVELS[host.level];
            const port = host.port ?? RaisecomRosRender.LOG_DEFAULTS.port;
            let line = `logging host ${host.address}`;
            if (level !== RaisecomRosRender.LOG_DEFAULTS.level) line += ` ${level}`;
            if (port !== RaisecomRosRender.LOG_DEFAULTS.port) line += ` udpport ${port}`;
            lines.push(line);
        }

        return `${lines.join("\n")}\n`;
    }

    private static managementAllow(device: Device): readonly Prefix[] {
        const allow = device.management?.allow ?? [];
        if (typeof allow === "string")
            throw new Error(`${device.name}: \`management.allow\` is the address set ${allow}, and not the addresses of the set`);
        return allow;
    }

    /** The number of an ethertype list is the position of its port, thus the sequence must not change. */
    private static ports(device: Device): string[] {
        const ports = Catalog.ports(device.platform, device.model);
        const nameOf = (port: string) => Catalog.spell(device.platform, device.model, port);
        const sorted = Map.groupBy(ports, (port) => port.split("-")[0])
            .values()
            .map((group) =>
                group.toSorted((a, b) =>
                    nameOf(a).replace(/^\S+ /, "").localeCompare(nameOf(b).replace(/^\S+ /, ""), "en", { numeric: true })
                )
            );
        return [...sorted].flat();
    }

    private static accessList(number: number, description: string, sources: readonly Prefix[]): string[] {
        const { RULE_STEP, DENY_RULE } = RaisecomRosRender;
        const rules = sources.map(
            (cidr, index) => `  rule ${(index + 1) * RULE_STEP} permit ${Address.host(cidr)} ${Address.netmask(Address.split(cidr).len)}`
        );
        const denyRule = Math.max(DENY_RULE, (sources.length + 1) * RULE_STEP);

        return [`access-list ${number}`, `  description ${description}`, ...rules, `  rule ${denyRule} deny any`, "!"];
    }

    private static switching(settings: Switched, vlanId: (name: string) => number): string[] {
        const lines: string[] = [];
        if (settings.access_vlan) lines.push(`switchport access vlan ${vlanId(settings.access_vlan)}`);
        if (settings.qinq_vlan) lines.push(`switchport access vlan ${vlanId(settings.qinq_vlan)}`, "dot1q-tunnel");

        if (settings.trunk_vlans) {
            if (settings.native_vlan) lines.push(`switchport trunk native vlan ${vlanId(settings.native_vlan)}`);
            lines.push(
                `switchport trunk allowed vlan ${RaisecomRosRender.vlanList(settings.trunk_vlans.map(vlanId))}`,
                "switchport mode trunk"
            );
        }

        return lines;
    }

    private static vrrp(group: Vrrp): string[] {
        const lines = [`vrrp ${group.id} ip ${group.address}`];
        if (group.interval !== undefined && group.interval !== 1)
            lines.push(`vrrp ${group.id} timers advertise-interval ${group.interval}`);
        if (group.priority !== undefined && group.priority !== 100) lines.push(`vrrp ${group.id} priority ${group.priority}`);
        if (!group.preempt) lines.push(`no vrrp ${group.id} preempt`);
        return lines;
    }

    static routedPort(device: Device, name: string, settings: Port, lldpOff: boolean): string[] {
        const lines = settings.description ? [`description ${settings.description}`] : [];
        lines.push(...RaisecomRosRouting.layer3(device, name, settings));
        if (settings.lldp === false || lldpOff) lines.push("lldp disable");
        return [...lines, ...RaisecomRosQos.portLines(device, settings, true)];
    }

    private static physicalPort(
        device: Device,
        settings: Port | undefined,
        vlanId: (name: string) => number,
        lagNumbers: Map<string, number>,
        lldpOff: boolean
    ): string[] {
        if (!settings) return ["shutdown"];

        const lines: string[] = [];
        if (settings.description) lines.push(`description ${settings.description}`);
        const lldp = settings.lldp === false || lldpOff ? ["lldp disable"] : [];
        if (settings.in_lag) return [...lines, `port-channel ${lagNumbers.get(settings.in_lag)}`, ...lldp];

        lines.push(
            ...RaisecomRosRender.switching(settings, vlanId),
            ...RaisecomRosSwitching.portLines(device, settings, vlanId, RaisecomRosRender.vlanList),
            ...lldp,
            ...RaisecomRosRender.portStp(settings.stp)
        );

        const storm = settings.storm_control;
        const thresholds = [
            ["broadcast", storm?.broadcast],
            ["dlf", storm?.unknown_unicast],
        ] as const;
        const pps = thresholds.flatMap(([kind, threshold]) =>
            threshold && "pps" in threshold ? [`storm-control ${kind} pps ${threshold.pps}`] : []
        );
        if (pps.length) lines.push("storm-control mode pps", ...pps);

        lines.push(...RaisecomRosRender.rateLimit(settings.rate_limit));

        if (settings.mac_limit !== undefined) {
            lines.push("switchport port-security");
            if (settings.mac_limit !== RaisecomRosRender.MAC_LIMIT_MAX)
                lines.push(`switchport port-security maximum ${settings.mac_limit}`);
        }

        if (settings.dhcp_trusted) lines.push("ip dhcp snooping trust");
        const routed = !RaisecomRosRender.switches(settings);
        lines.push(...RaisecomRosQos.portLines(device, settings, routed), ...RaisecomRosAcls.portLines(device, settings.ingress_acl));

        return lines;
    }

    private static portStp(stp: Switched["stp"]): string[] {
        if (stp === false) return ["spanning-tree disable"];
        if (typeof stp !== "object") return [];

        const lines: string[] = [];
        if (stp.edge !== undefined) lines.push(`spanning-tree edged-port force-${stp.edge}`);
        if (stp.priority !== undefined) lines.push(`spanning-tree instance 0 priority ${stp.priority}`);
        if (stp.guard === "root") lines.push("spanning-tree rootguard enable");
        return lines;
    }

    private static rateLimit(rateLimit: RateLimit | undefined): string[] {
        const line = (direction: string, limit: Limit) => {
            const { rate, burst } = Derive.limit(limit);
            const kbps = Derive.bitsPerSecond(rate) / RaisecomRosRender.BITS_PER_KBIT;
            const own = Math.min(kbps / Derive.BITS_PER_BYTE, RaisecomRosRender.BURST_KB.max);
            const kilobytes = burst === undefined ? own : burst / RaisecomRosRender.BYTES_PER_KB;
            return `rate-limit ${direction} cir ${kbps}${kilobytes === own ? "" : ` cbs ${kilobytes}`}`;
        };

        const input = Derive.oneRate(rateLimit?.input);
        const output = Derive.oneRate(rateLimit?.output);
        return [...(input ? [line("ingress", input)] : []), ...(output ? [line("egress", output)] : [])];
    }

    static ethertypeAcl(index: number): number {
        return RaisecomRosRender.FIRST_MAC_ACL + index;
    }
}
