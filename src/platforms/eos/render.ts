import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import { portsOf, spell } from "../../config/models";
import type { Device, Lag, Port, Routed, Severity, Vrrp } from "../../model";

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

    /** A port's spanning-tree priority when not set, which EOS doesn't print. */
    static readonly DEFAULT_PORT_PRIORITY = 128;

    /** A storm-control threshold that holds nothing back. */
    static readonly FULL_PERCENT = 100;

    /** EOS's own router advertisements: the most seconds between two, and how long hosts use the router as their gateway. */
    static readonly RA_INTERVAL = 200;
    static readonly RA_LIFETIME = 1800;
    static readonly MS_PER_SECOND = 1000;

    /** EOS's own VRRP priority and seconds between advertisements, as RFC 5798 has them. */
    static readonly VRRP_PRIORITY = 100;
    static readonly VRRP_INTERVAL = 1;

    private readonly lines: string[] = [];

    /** The ports LLDP runs on. */
    private readonly lldp: Set<string>;

    private constructor(private readonly device: Device) {
        this.lldp = EosRender.lldpPorts(device);
    }

    static of(device: Device): string {
        const render = new EosRender(device);
        render.system();
        render.monitoring();
        render.switching();
        render.vrfs();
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

    /** What EOS calls a LAG: `Port-Channel` and its number. */
    static lagName(device: Device, name: string): string {
        return `Port-Channel${Derive.lagIds(device).get(name)}`;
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
    static isSwitched(settings: Port | Lag): boolean {
        return settings.access_vlan !== undefined || settings.trunk_vlans !== undefined;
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

        // LLDP runs on every port unless it is turned off: off when it runs on none.
        if (!EosRender.lldpRuns(this.device)) this.line("no lldp run");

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

    /** Every port of the model, in order: a port the config doesn't list is shut down. Then LAGs, loopbacks, and VLAN interfaces. */
    private interfaces(): void {
        const listed = new Map(Derive.ports(this.device));
        const lldpOff = EosRender.lldpRuns(this.device) ? ["no lldp transmit", "no lldp receive"] : [];

        for (const port of portsOf(this.device.platform, this.device.model)) {
            const settings = listed.get(port);
            const lldp = settings && !this.lldp.has(port) ? lldpOff : [];
            this.block(
                `interface ${EosRender.portName(this.device, port)}`,
                settings ? [...this.port(port, settings), ...lldp] : ["shutdown"]
            );
        }

        for (const [name, lag] of Object.entries(this.device.interfaces?.lag ?? {})) {
            if (lag)
                this.block(`interface ${EosRender.lagName(this.device, name)}`, [
                    ...EosRender.description(lag.description),
                    ...this.carries(name, lag),
                ]);
        }

        for (const [name, loopback] of Object.entries(this.device.interfaces?.loopback ?? {})) {
            if (!loopback) continue;
            this.block(`interface ${EosRender.loopbackName(this.device, name)}`, [
                ...EosRender.description(loopback.description),
                ...this.routed(name, loopback, false),
            ]);
        }

        for (const [name, iface] of Object.entries(this.device.interfaces?.vlan_interface ?? {})) {
            if (!iface) continue;
            this.block(`interface ${EosRender.vlanInterfaceName(this.device, iface.vlan)}`, [
                ...EosRender.description(iface.description),
                ...(iface.mtu === undefined ? [] : [`mtu ${iface.mtu}`]),
                ...this.routed(name, iface, true),
            ]);
        }
    }

    /** What EOS calls a port or an interface, by its name in the config. */
    private interfaceName(name: string): string {
        const interfaces = this.device.interfaces;
        if (interfaces?.lag?.[name]) return EosRender.lagName(this.device, name);
        if (interfaces?.loopback?.[name]) return EosRender.loopbackName(this.device, name);
        const vlanInterface = interfaces?.vlan_interface?.[name];
        return vlanInterface ? EosRender.vlanInterfaceName(this.device, vlanInterface.vlan) : EosRender.portName(this.device, name);
    }

    /** What routes on a port, a LAG, or an interface. Its VRF comes first, as EOS prints it, then its addresses, uRPF, router advertisements where the link has hosts, VRRP, and DHCP relay. */
    private routed(name: string, settings: Routed, onLink: boolean): string[] {
        const lines = [...(settings.vrf ? [`vrf ${settings.vrf}`] : []), ...EosRender.addresses(settings.addresses)];

        for (const family of ["ipv4", "ipv6"] as const) {
            const mode = settings.urpf?.[family];
            if (mode)
                lines.push(`${family === "ipv4" ? "ip" : "ipv6"} verify unicast source reachable-via ${mode === "strict" ? "rx" : "any"}`);
        }

        // EOS advertises on every link with an IPv6 address until told not to.
        if (onLink && Derive.hasFamily(settings, "ipv6")) lines.push(...EosRender.routerAdvertisement(settings.ipv6_ra));
        for (const vrrp of settings.vrrp ?? []) lines.push(...EosRender.vrrp(vrrp));

        for (const relay of Object.values(this.device.services?.dhcp_relay ?? {})) {
            if (relay?.interface !== name) continue;
            for (const server of relay.servers)
                lines.push(
                    Address.family(server) === "ipv4"
                        ? `ip helper-address ${server}`
                        : `ipv6 dhcp relay destination ${Address.canonical(server)}`
                );
        }

        return lines;
    }

    /** Router advertisements as EOS prints them: a value at EOS's own default doesn't print. */
    private static routerAdvertisement(ra: Routed["ipv6_ra"]): string[] {
        if (!ra) return ["ipv6 nd ra disabled"];
        if (ra === true) return [];

        const lines: string[] = [];
        if (ra.interval !== undefined && ra.interval !== EosRender.RA_INTERVAL)
            lines.push(`ipv6 nd ra interval msec ${ra.interval * EosRender.MS_PER_SECOND}`);
        if (ra.lifetime !== undefined && ra.lifetime !== EosRender.RA_LIFETIME) lines.push(`ipv6 nd ra lifetime ${ra.lifetime}`);
        if (ra.managed) lines.push("ipv6 nd managed-config-flag");
        if (ra.other_config) lines.push("ipv6 nd other-config-flag");

        for (const prefix of ra.prefixes ?? []) {
            // EOS takes both lifetimes or neither: the unsupported check refuses one alone.
            const lifetimes = prefix.valid_lifetime === undefined ? "" : ` ${prefix.valid_lifetime} ${prefix.preferred_lifetime}`;
            lines.push(
                `ipv6 nd prefix ${Address.canonical(prefix.prefix)}${lifetimes}${prefix.disable_autoconfiguration ? " no-autoconfig" : ""}`
            );
        }

        for (const server of ra.dns_servers ?? []) lines.push(`ipv6 nd ra dns-server ${Address.canonical(server)}`);
        for (const domain of ra.dns_search_list ?? []) lines.push(`ipv6 nd ra dns-suffix ${domain}`);
        return lines;
    }

    /** A VRRP group. EOS preempts unless told not to, and prints `no vrrp N peer authentication` for each group. */
    private static vrrp(vrrp: Vrrp): string[] {
        const { id } = vrrp;
        const lines: string[] = [];
        if (vrrp.priority !== undefined && vrrp.priority !== EosRender.VRRP_PRIORITY)
            lines.push(`vrrp ${id} priority-level ${vrrp.priority}`);
        if (vrrp.interval !== undefined && vrrp.interval !== EosRender.VRRP_INTERVAL)
            lines.push(`vrrp ${id} advertisement interval ${vrrp.interval}`);
        if (!vrrp.preempt) lines.push(`no vrrp ${id} preempt`);
        lines.push(`no vrrp ${id} peer authentication`, `vrrp ${id} ${Address.family(vrrp.address)} ${Address.canonical(vrrp.address)}`);
        return lines;
    }

    /** A port's lines. A LAG's member takes its LAG and nothing it carries: the LAG carries it. */
    private port(port: string, settings: Port): string[] {
        const lines = [...EosRender.description(settings.description)];
        if (settings.speed) lines.push(`speed forced ${EosRender.SPEEDS[settings.speed]}`);

        if (settings.in_lag) {
            const mode = this.device.interfaces!.lag![settings.in_lag]!.mode === "static" ? "on" : "active";
            return [...lines, `channel-group ${Derive.lagIds(this.device).get(settings.in_lag)} mode ${mode}`];
        }
        if (EosRender.isManagement(port)) return [...lines, ...this.routed(port, settings, true)];
        return [...lines, ...this.carries(port, settings)];
    }

    /** What a port or a LAG carries: its MTU and what routes on it when it routes, or its VLANs, spanning tree, storm control, and MAC limit when it switches. A port or LAG that switches nothing is routed. */
    private carries(name: string, settings: Port | Lag): string[] {
        if (!EosRender.isSwitched(settings))
            return [...(settings.mtu === undefined ? [] : [`mtu ${settings.mtu}`]), "no switchport", ...this.routed(name, settings, true)];

        return [
            ...this.vlans(settings),
            ...EosRender.stp(settings.stp),
            ...EosRender.stormControl(settings.storm_control),
            ...(settings.mac_limit === undefined ? [] : EosRender.macLimit(settings.mac_limit)),
        ];
    }

    private vlans(settings: Port | Lag): string[] {
        const vlans = this.device.switching?.vlans ?? {};
        const idOf = (vlan: string) => vlans[vlan]!.id;

        if (settings.access_vlan !== undefined) {
            // VLAN 1 is every port's own: EOS doesn't print it.
            const id = idOf(settings.access_vlan);
            return id === EosRender.DEFAULT_VLAN ? [] : [`switchport access vlan ${id}`];
        }

        const lines: string[] = [];
        const trunk = (settings.trunk_vlans ?? []).map(idOf);
        const native = settings.native_vlan === undefined ? undefined : idOf(settings.native_vlan);
        // Untagged frames are in the native VLAN, VLAN 1 when none is set. When VLAN 1 is carried tagged, its frames stay tagged.
        if (native !== undefined && native !== EosRender.DEFAULT_VLAN) lines.push(`switchport trunk native vlan ${native}`);
        if (native === undefined && trunk.includes(EosRender.DEFAULT_VLAN)) lines.push("switchport trunk native vlan tag");
        lines.push(`switchport trunk allowed vlan ${trunk.length ? EosRender.vlanList(trunk) : "none"}`, "switchport mode trunk");
        return lines;
    }

    /** A port's own spanning tree. `false` sends no BPDU and drops those that arrive. A port is an edge port when EOS finds no BPDU on it, unless `edge` says. */
    private static stp(stp: Port["stp"]): string[] {
        if (stp === false) return ["spanning-tree bpdufilter enable"];
        if (stp === undefined || stp === true) return [];

        const lines: string[] = [];
        if (stp.edge !== undefined) lines.push(stp.edge ? "spanning-tree portfast" : "no spanning-tree portfast auto");
        if (stp.bpdu_guard) lines.push("spanning-tree bpduguard enable");
        if (stp.cost !== undefined) lines.push(`spanning-tree cost ${stp.cost}`);
        if (stp.priority !== undefined && stp.priority !== EosRender.DEFAULT_PORT_PRIORITY)
            lines.push(`spanning-tree port-priority ${stp.priority}`);
        if (stp.guard === "root") lines.push("spanning-tree guard root");
        return lines;
    }

    /** A threshold in percent or in packets per second. At 100 percent nothing is held back, and EOS doesn't print it. */
    private static stormControl(storm: Port["storm_control"]): string[] {
        return (["broadcast", "multicast", "unknown_unicast"] as const).flatMap((kind) => {
            const threshold = storm?.[kind];
            const keyword = `storm-control ${kind.replace("_", "-")} level`;
            if (!threshold) return [];
            if ("pps" in threshold) return [`${keyword} pps ${threshold.pps}`];
            return threshold.percent === EosRender.FULL_PERCENT ? [] : [`${keyword} ${threshold.percent}`];
        });
    }

    /** Port security in protect mode: frames from a MAC address past the limit are dropped, and the port stays up. EOS's own mode, shutdown, takes the port down. One address when no maximum is set. */
    private static macLimit(limit: number): string[] {
        return [
            "switchport port-security violation protect",
            ...(limit === 1 ? [] : [`switchport port-security mac-address maximum ${limit}`]),
        ];
    }

    /** The ports LLDP runs on: a port's own `lldp`, or else `switching.lldp`, where a LAG stands for its members. */
    private static lldpPorts(device: Device): Set<string> {
        const lldp = device.switching?.lldp;
        const listed = new Set(lldp === true || lldp === undefined ? [] : lldp.interfaces);
        const ports = Derive.ports(device).filter(
            ([name, port]) => port.lldp ?? (lldp === true || listed.has(name) || (port.in_lag !== undefined && listed.has(port.in_lag)))
        );
        return new Set(ports.map(([name]) => name));
    }

    /** LLDP runs on the switch while it runs on any port. */
    private static lldpRuns(device: Device): boolean {
        return device.switching?.lldp === true || EosRender.lldpPorts(device).size > 0;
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

    /** Each VRF, which exists before an interface is put in it. */
    private vrfs(): void {
        for (const [name, vrf] of Object.entries(this.device.routing?.vrfs ?? {})) {
            if (vrf) this.block(`vrf instance ${name}`, EosRender.description(vrf.description));
        }
    }

    /** IP routing is on in a table once an interface there other than the management port has an address of the family, or a static route there is for it. Then the static routes, and the relay's Option 82, which is one setting for every relay. */
    private routing(): void {
        const routes = this.device.routing?.static_routes ?? [];
        const holders = Derive.holders(this.device).filter(({ kind, name }) => !(kind === "ethernet" && EosRender.isManagement(name)));

        for (const vrf of [undefined, ...Object.keys(this.device.routing?.vrfs ?? {})]) {
            const table = vrf === undefined ? "" : ` vrf ${vrf}`;
            for (const family of ["ipv4", "ipv6"] as const) {
                const routed =
                    holders.some(({ settings }) => settings.vrf === vrf && Derive.hasFamily(settings, family)) ||
                    routes.some((route) => route.vrf === vrf && Address.family(route.prefix) === family);
                if (routed) this.line(`${family === "ipv4" ? "ip routing" : "ipv6 unicast-routing"}${table}`);
            }
        }

        for (const route of routes) {
            const family = Address.family(route.prefix);
            const table = route.vrf === undefined ? "" : ` vrf ${route.vrf}`;
            const through = route.interface === undefined ? [] : [this.interfaceName(route.interface)];
            const hop = route.blackhole ? ["Null0"] : route.next_hop ? [Address.canonical(Address.host(route.next_hop))] : [];
            const distance = route.distance === undefined ? [] : [String(route.distance)];
            // A route's name is one word: the unsupported check refuses a description with a space.
            const name = route.description === undefined ? [] : ["name", route.description];
            this.line(
                [
                    `${family === "ipv4" ? "ip" : "ipv6"} route${table}`,
                    Address.prefixOf(route.prefix),
                    ...through,
                    ...hop,
                    ...distance,
                    ...name,
                ].join(" ")
            );
        }

        if (Object.values(this.device.services?.dhcp_relay ?? {}).some((relay) => relay?.relay_agent_information))
            this.line("ip dhcp relay information option");
    }
}
