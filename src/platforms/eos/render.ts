import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import { portsOf, spell } from "../../config/models";
import type { Device, Port, Severity } from "../../model";

/** The whole configuration, in the form `show running-config` prints it: blocks indented three spaces, lines in the order a session takes them. */
export class EosRender {
    /** How deep a block's lines sit. */
    static readonly INDENT = "   ";

    /** The line that ends a banner's text. A banner can't hold it as a line of its own. */
    static readonly BANNER_END = "EOF";

    /** The class of the out-of-band management port, which routes and switches nothing. */
    static readonly MANAGEMENT_CLASS = "1g";

    /** Circuit's `admin` role: EOS's `network-admin`, at the privilege level that runs every command. */
    static readonly ADMIN = "privilege 15 role network-admin";

    /** The account EOS has from its factory default, without a password, which logs in on the console. A config without it removes it. */
    static readonly BUILT_IN_USER = "admin";

    /** Circuit's severities as `logging trap` spells them. */
    static readonly SEVERITIES: Readonly<Record<Severity, string>> = {
        emergency: "emergencies",
        alert: "alerts",
        critical: "critical",
        error: "errors",
        warning: "warnings",
        notice: "notifications",
        info: "informational",
        debug: "debugging",
    };

    /** A forced speed as EOS prints it, by Circuit's speed. */
    static readonly SPEEDS = {
        "100m": "100full",
        "1g": "1000full",
        "10g": "10000full",
        "25g": "25gfull",
        "40g": "40gfull",
        "50g": "50gfull",
        "100g": "100gfull",
    } as const;

    /** The service ACLs Circuit writes for SSH's sources, one for each family. */
    static readonly SSH_ACL = { ipv4: "circuit-ssh", ipv6: "circuit-ssh6" } as const;

    /** An ACL's first sequence number, and the step between two, as EOS numbers a list entered without them. */
    private static readonly ACL_STEP = 10;

    /** The VLAN a port is in when nothing says otherwise: the native VLAN of a trunk. */
    static readonly DEFAULT_VLAN = 1;

    /** VLAN 1's name from the factory default. */
    static readonly DEFAULT_VLAN_NAME = "default";

    /** The least severe message sent to collectors when `logging trap` is not set. */
    static readonly DEFAULT_TRAP_LEVEL: Severity = "info";

    private readonly lines: string[] = [];

    private constructor(private readonly device: Device) {}

    static of(device: Device): string {
        const render = new EosRender(device);
        render.system();
        render.monitoring();
        render.switching();
        render.management();
        render.interfaces();
        render.routing();
        return `${render.lines.join("\n")}\n`;
    }

    /** What EOS calls a port, from the model's spelling: `100g-3` is `Ethernet3/1`. */
    static portName(device: Device, port: string): string {
        return spell(device.platform, device.model, port);
    }

    /** What EOS calls a loopback: `Loopback0` and on, numbered in the order the config lists them. */
    static loopbackName(device: Device, name: string): string {
        return `Loopback${Object.keys(device.interfaces?.loopback ?? {}).indexOf(name)}`;
    }

    /** The VLAN interface of a VLAN: `Vlan` and the VLAN's ID. */
    static vlanInterfaceName(device: Device, vlan: string): string {
        return `Vlan${device.switching!.vlans![vlan]!.id}`;
    }

    /** VLAN IDs as EOS prints a list of them: in order, a run of three or more as a range. */
    static vlanList(ids: readonly number[]): string {
        const sorted = [...new Set(ids)].sort((a, b) => a - b);
        const parts: string[] = [];

        for (let i = 0; i < sorted.length;) {
            let end = i;
            while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end++;
            const first = sorted[i]!;
            const last = sorted[end]!;
            if (last - first >= 2) parts.push(`${first}-${last}`);
            else parts.push(...sorted.slice(i, end + 1).map(String));
            i = end + 1;
        }

        return parts.join(",");
    }

    /** The sources a service takes: its own `allow`, or `management.allow`. Undefined when every source may use it. */
    static sources(device: Device, own: readonly string[] | undefined): readonly string[] | undefined {
        if (own) return own;

        const shared = device.management?.allow;
        if (shared === undefined) return undefined;
        return typeof shared === "string" ? Derive.addressSet(device, shared) : shared;
    }

    /** Whether the port is the out-of-band management port. */
    static isManagement(port: string): boolean {
        return port.startsWith(`${EosRender.MANAGEMENT_CLASS}-`);
    }

    /** Whether the port or LAG switches: it is in a VLAN. */
    static isSwitched(port: Port): boolean {
        return port.access_vlan !== undefined || port.trunk_vlans !== undefined;
    }

    private line(text: string): void {
        this.lines.push(text);
    }

    private block(header: string, body: readonly string[]): void {
        this.lines.push(header, ...body.map((text) => `${EosRender.INDENT}${text}`));
    }

    private system(): void {
        const system = this.device.system;

        this.line(`hostname ${this.device.name}`);
        if (system?.timezone) this.line(`clock timezone ${system.timezone}`);
        if (system?.banner !== undefined) this.lines.push("banner login", ...system.banner.split("\n"), EosRender.BANNER_END);

        // Every user is an admin: the unsupported check refuses the other roles.
        const users = Object.entries(system?.users ?? {});
        for (const [name, user] of users)
            if (user) this.line(`username ${name} ${EosRender.ADMIN} secret sha512 ${Secrets.marker(user.password)}`);
        if (!users.some(([name]) => name === EosRender.BUILT_IN_USER)) this.line(`no username ${EosRender.BUILT_IN_USER}`);

        for (const server of system?.dns?.servers ?? []) this.line(`ip name-server vrf default ${Address.canonical(server)}`);

        // EOS has no order of preference, only one server it prefers: the first.
        const ntp = system?.ntp?.servers ?? [];
        ntp.forEach((server, index) => {
            const host = Address.isValid(Address.host(server)) ? Address.canonical(Address.host(server)) : server;
            this.line(`ntp server ${host}${index === 0 && ntp.length > 1 ? " prefer" : ""}`);
        });
    }

    private monitoring(): void {
        const monitoring = this.device.monitoring;
        const syslog = monitoring?.syslog ?? [];

        // One level for every collector: the unsupported check refuses collectors that differ. EOS's own level, informational, doesn't print.
        const level = syslog[0]?.level;
        if (level && level !== EosRender.DEFAULT_TRAP_LEVEL) this.line(`logging trap ${EosRender.SEVERITIES[level]}`);
        for (const collector of syslog) {
            const port = collector.port === undefined ? "" : ` ${collector.port}`;
            this.line(`logging host ${Address.canonical(collector.address)}${port}`);
        }

        const snmp = monitoring?.snmp;
        if (snmp?.contact !== undefined) this.line(`snmp-server contact ${snmp.contact}`);
        if (snmp?.location !== undefined) this.line(`snmp-server location ${snmp.location}`);
        if (snmp?.community) this.line(`snmp-server community ${Secrets.marker(snmp.community)} ro`);
    }

    private switching(): void {
        const switching = this.device.switching;

        if (switching?.stp?.mode) this.line(`spanning-tree mode ${switching.stp.mode}`);
        if (switching?.stp?.priority !== undefined) {
            // MSTP, the default mode, sets the priority of its instance 0, which every VLAN is in.
            const instance = (switching.stp.mode ?? "mstp") === "mstp" ? "mst 0 " : "";
            this.line(`spanning-tree ${instance}priority ${switching.stp.priority}`);
        }

        // LLDP runs on every port unless it is turned off.
        if (!switching?.lldp) this.line("no lldp run");

        // VLAN 1 is there from the factory default, named `default`, and doesn't print until it is named otherwise.
        for (const [name, vlan] of Object.entries(switching?.vlans ?? {})) {
            if (vlan && !(vlan.id === EosRender.DEFAULT_VLAN && name === EosRender.DEFAULT_VLAN_NAME))
                this.block(`vlan ${vlan.id}`, [`name ${name}`]);
        }
    }

    /** SSH answers only its sources: a service ACL for each family, each denying what it doesn't permit. Without SSH, the server is shut. */
    private management(): void {
        const ssh = this.device.management?.ssh;
        if (!ssh) {
            this.block("management ssh", ["shutdown"]);
            return;
        }

        const sources = EosRender.sources(this.device, ssh.allow);
        if (sources) {
            for (const family of ["ipv4", "ipv6"] as const) {
                const own = sources.filter((prefix) => Address.family(prefix) === family);
                const keyword = family === "ipv4" ? "ip" : "ipv6";
                this.block(
                    `${keyword} access-list standard ${EosRender.SSH_ACL[family]}`,
                    own.map((prefix, index) => `${(index + 1) * EosRender.ACL_STEP} permit ${EosRender.aclSource(prefix)}`)
                );
            }
        }

        const body: string[] = [];
        if (ssh.port !== undefined) body.push(`server-port ${ssh.port}`);
        if (ssh.auth_timeout !== undefined) body.push(`login timeout ${ssh.auth_timeout}`);
        if (sources) body.push(`ip access-group ${EosRender.SSH_ACL.ipv4} in`, `ipv6 access-group ${EosRender.SSH_ACL.ipv6} in`);
        this.block("management ssh", body);
    }

    /** One address is `host` and the address, as EOS prints it. */
    private static aclSource(prefix: string): string {
        const { addr, len, family } = Address.split(Address.withLength(prefix));
        return len === Address.bits(family) ? `host ${Address.canonical(addr)}` : Address.prefixOf(`${addr}/${len}`);
    }

    /** Every port of the model, in order: a port the config doesn't list is shut down. Then loopbacks and VLAN interfaces. */
    private interfaces(): void {
        const listed = new Map(Derive.ports(this.device));

        for (const port of portsOf(this.device.platform, this.device.model)) {
            const settings = listed.get(port);
            this.block(`interface ${EosRender.portName(this.device, port)}`, settings ? this.port(port, settings) : ["shutdown"]);
        }

        for (const [name, loopback] of Object.entries(this.device.interfaces?.loopback ?? {})) {
            if (!loopback) continue;
            this.block(`interface ${EosRender.loopbackName(this.device, name)}`, [
                ...EosRender.description(loopback.description),
                ...EosRender.addresses(loopback.addresses),
            ]);
        }

        for (const [, iface] of Object.entries(this.device.interfaces?.vlan_interface ?? {})) {
            if (!iface) continue;
            this.block(`interface ${EosRender.vlanInterfaceName(this.device, iface.vlan)}`, [
                ...EosRender.description(iface.description),
                ...(iface.mtu === undefined ? [] : [`mtu ${iface.mtu}`]),
                ...EosRender.addresses(iface.addresses),
            ]);
        }
    }

    /** A port's lines in the order EOS prints them. A port that switches nothing is routed. */
    private port(port: string, settings: Port): string[] {
        const lines = [...EosRender.description(settings.description)];
        if (settings.mtu !== undefined) lines.push(`mtu ${settings.mtu}`);
        if (settings.speed) lines.push(`speed forced ${EosRender.SPEEDS[settings.speed]}`);

        if (EosRender.isManagement(port)) return [...lines, ...EosRender.addresses(settings.addresses)];
        if (!EosRender.isSwitched(settings)) return [...lines, "no switchport", ...EosRender.addresses(settings.addresses)];

        const vlans = this.device.switching?.vlans ?? {};
        const idOf = (vlan: string) => vlans[vlan]!.id;

        if (settings.access_vlan !== undefined) {
            // VLAN 1 is every port's own: EOS doesn't print it.
            const id = idOf(settings.access_vlan);
            return id === EosRender.DEFAULT_VLAN ? lines : [...lines, `switchport access vlan ${id}`];
        }

        const trunk = (settings.trunk_vlans ?? []).map(idOf);
        const native = settings.native_vlan === undefined ? undefined : idOf(settings.native_vlan);
        // Untagged frames are in the native VLAN, VLAN 1 when none is set. When VLAN 1 is carried tagged, its frames stay tagged.
        if (native !== undefined && native !== EosRender.DEFAULT_VLAN) lines.push(`switchport trunk native vlan ${native}`);
        if (native === undefined && trunk.includes(EosRender.DEFAULT_VLAN)) lines.push("switchport trunk native vlan tag");
        lines.push(`switchport trunk allowed vlan ${trunk.length ? EosRender.vlanList(trunk) : "none"}`, "switchport mode trunk");
        return lines;
    }

    private static description(text: string | undefined): string[] {
        return text === undefined ? [] : [`description ${text}`];
    }

    /** IPv4 first: EOS takes the first IPv4 address as primary and prints each later one as `secondary`. */
    private static addresses(addresses: Port["addresses"]): string[] {
        const plain = (addresses ?? []).flatMap((entry) => (typeof entry === "string" ? [entry] : []));
        const ipv4 = plain.filter((address) => Address.family(address) === "ipv4");
        const ipv6 = plain.filter((address) => Address.family(address) === "ipv6");

        return [
            ...ipv4.map((address, index) => `ip address ${address}${index ? " secondary" : ""}`),
            ...ipv6.map((address) => `ipv6 address ${Address.canonical(address)}`),
        ];
    }

    /** IP routing is on once an interface other than the management port has an address of the family, or a static route is for it. */
    private routing(): void {
        const routes = this.device.routing?.static_routes ?? [];

        for (const family of ["ipv4", "ipv6"] as const) {
            const routed =
                Derive.holders(this.device).some(
                    ({ kind, name, settings }) =>
                        !(kind === "ethernet" && EosRender.isManagement(name)) && Derive.hasFamily(settings, family)
                ) || routes.some((route) => Address.family(route.prefix) === family);
            if (routed) this.line(family === "ipv4" ? "ip routing" : "ipv6 unicast-routing");
        }

        for (const route of routes) {
            const family = Address.family(route.prefix);
            const target = route.blackhole ? "Null0" : Address.canonical(Address.host(route.next_hop!));
            const distance = route.distance === undefined ? "" : ` ${route.distance}`;
            this.line(`${family === "ipv4" ? "ip" : "ipv6"} route ${Address.prefixOf(route.prefix)} ${target}${distance}`);
        }
    }
}
