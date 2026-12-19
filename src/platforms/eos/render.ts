import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { EosAccess } from "./access";
import { EosAcls } from "./acls";
import { EosBgp } from "./bgp";
import { EosDhcpServer } from "./dhcp-server";
import { EosIgp } from "./igp";
import { EosMonitoring } from "./monitoring";
import { EosNames } from "./names";
import { EosPolicies } from "./policies";
import { EosQos } from "./qos";
import { EosSwitching } from "./switching";
import { EosTunnels } from "./tunnels";
import { portsOf } from "../../config/models";
import type { Device, Lag, Port, Routed, Vrrp } from "../../model";

/** The whole configuration, in the form `show running-config` prints it: blocks indented three spaces, lines in the order a session takes them. */
export class EosRender {
    /** The line that ends a banner's text. A banner can't hold it as a line of its own. */
    static readonly BANNER_END = "EOF";

    /** The routing model the render is written for. */
    static readonly ROUTING_MODEL = "multi-agent";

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

    /** The VLAN a port is in when nothing says otherwise: the native VLAN of a trunk. */
    static readonly DEFAULT_VLAN = 1;

    /** VLAN 1's name from the factory default. */
    static readonly DEFAULT_VLAN_NAME = "default";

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
        render.switching();
        render.vrfs();
        // Lists, class maps, and policy maps exist before an interface takes them, and VRFs before the control plane's list names them.
        render.lines.push(...EosAcls.lines(device), ...EosQos.lines(device));
        render.interfaces();
        render.routing();
        // A route-map exists before a routing protocol takes it.
        render.lines.push(...EosPolicies.lines(device), ...EosIgp.lines(device), ...EosBgp.lines(device));
        // These name interfaces and VRFs, which exist by now.
        render.lines.push(...EosDhcpServer.lines(device), ...EosMonitoring.lines(device), ...EosAccess.lines(device));
        return `${render.lines.join("\n")}\n`;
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

    private line(text: string): void {
        this.lines.push(text);
    }

    private block(header: string, body: readonly string[]): void {
        this.lines.push(header, ...body.map((text) => `${EosNames.INDENT}${text}`));
    }

    private system(): void {
        const system = this.device.system;

        // EVPN runs only under multi-agent, the only model from EOS 4.32. A switch on another model takes it at its next reload.
        this.line(`service routing protocols model ${EosRender.ROUTING_MODEL}`);
        this.line(`hostname ${this.device.name}`);
        if (system?.timezone) this.line(`clock timezone ${system.timezone}`);
        if (system?.banner !== undefined) this.lines.push("banner login", ...system.banner.split("\n"), EosRender.BANNER_END);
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

        // A VLAN range for routed ports comes before any VLAN or routed port takes an ID from it.
        this.lines.push(...EosSwitching.lines(this.device));

        // VLAN 1 is there from the factory default, named `default`, and doesn't print until it is named otherwise.
        for (const name of EosSwitching.vlanOrder(this.device)) {
            const vlan = switching!.vlans![name]!;
            if (!(vlan.id === EosRender.DEFAULT_VLAN && name === EosRender.DEFAULT_VLAN_NAME))
                this.block(`vlan ${vlan.id}`, [`name ${name}`, ...EosSwitching.vlanLines(this.device, name)]);
        }
    }

    /** Every port of the model, in order: a port the config doesn't list is shut down. Then LAGs, loopbacks, and VLAN interfaces. */
    private interfaces(): void {
        const listed = new Map(Derive.ports(this.device));
        const lldpOff = EosRender.lldpRuns(this.device) ? ["no lldp transmit", "no lldp receive"] : [];

        for (const port of portsOf(this.device.platform, this.device.model)) {
            const settings = listed.get(port);
            const lldp = settings && !this.lldp.has(port) ? lldpOff : [];
            this.block(
                `interface ${EosNames.port(this.device, port)}`,
                settings ? [...this.port(port, settings), ...lldp, ...this.extras(port)] : ["shutdown"]
            );
        }

        for (const [name, lag] of Object.entries(this.device.interfaces?.lag ?? {})) {
            if (lag)
                this.block(`interface ${EosNames.lag(this.device, name)}`, [
                    ...EosRender.description(lag.description),
                    ...this.carries(name, lag),
                    ...this.extras(name),
                ]);
        }

        for (const [name, loopback] of Object.entries(this.device.interfaces?.loopback ?? {})) {
            if (!loopback) continue;
            this.block(`interface ${EosNames.loopback(this.device, name)}`, [
                ...EosRender.description(loopback.description),
                ...this.routed(name, loopback, false),
                ...EosIgp.interfaceLines(this.device, name),
            ]);
        }

        for (const [name, iface] of Object.entries(this.device.interfaces?.vlan_interface ?? {})) {
            if (!iface) continue;
            this.block(`interface ${EosNames.vlanInterface(this.device, iface.vlan)}`, [
                ...EosRender.description(iface.description),
                ...(iface.mtu === undefined ? [] : [`mtu ${iface.mtu}`]),
                ...this.routed(name, iface, true),
                ...EosSwitching.interfaceLines(this.device, name),
                ...this.extras(name),
            ]);
        }

        this.lines.push(...EosTunnels.lines(this.device));
    }

    /** What the routing protocols, sFlow, QoS, lists, and the DHCP server put in the block of a port, a LAG, or a VLAN interface. Each gives nothing where it has nothing. */
    private extras(name: string): string[] {
        return [
            ...EosIgp.interfaceLines(this.device, name),
            ...EosMonitoring.interfaceLines(this.device, name),
            ...EosQos.interfaceLines(this.device, name),
            ...EosAcls.interfaceLines(this.device, name),
            ...EosDhcpServer.interfaceLines(this.device, name),
        ];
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
        if (EosNames.isManagement(port)) return [...lines, ...this.routed(port, settings, true)];
        return [...lines, ...this.carries(port, settings)];
    }

    /** What a port or a LAG carries: its MTU and what routes on it when it routes, or its VLANs, spanning tree, storm control, and MAC limit when it switches. A port or LAG that switches nothing is routed. */
    private carries(name: string, settings: Port | Lag): string[] {
        if (!EosNames.isSwitched(settings))
            return [...(settings.mtu === undefined ? [] : [`mtu ${settings.mtu}`]), "no switchport", ...this.routed(name, settings, true)];

        return [
            // A QinQ port's VLAN lines are its tunnel's: EosSwitching writes them, and a trunk's translations after the trunk.
            ...(settings.qinq_vlan === undefined ? this.vlans(settings) : []),
            ...EosSwitching.interfaceLines(this.device, name),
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
        const holders = Derive.holders(this.device).filter(({ kind, name }) => !(kind === "ethernet" && EosNames.isManagement(name)));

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
            const through = route.interface === undefined ? [] : [EosNames.of(this.device, route.interface)];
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
