import type { Client, ClientChannel } from "ssh2";
import { Address } from "../../core/address";
import type { Neighbor } from "../../core/cabling";
import { Secrets } from "../../core/secrets";
import type { Device, Finding, Lag, Port, Routed } from "../../model";
import { ConsoleShell, SerialConsole } from "../../transport/console";
import type { ConsoleDialect } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import { Utils } from "../../core/utils";
import type { TestedFeature } from "../../core/derive";
import { Platform } from "../platform";
import type {
    ApplyOptions,
    BgpSession,
    HealthCheck,
    HealthOptions,
    NeighborOptions,
    OsSupport,
    Plan,
    ReadOptions,
    ReadSession,
    Tool,
} from "../platform";
import { BgpHealth } from "../bgp-health";
import { JunosLearn } from "./learn";
import { JunosBgp } from "./bgp";
import { JunosBgpSessions } from "./bgp-sessions";
import { JunosDhcp } from "./dhcp";
import { JunosEvpn } from "./evpn";
import { JunosIsis } from "./isis";
import { JunosMarking } from "./marking";
import { JunosModules } from "./modules";
import { JunosMonitoring } from "./monitoring";
import { JunosMpls } from "./mpls";
import { JunosNames } from "./names";
import { JunosOspf } from "./ospf";
import { JunosPolicyRouting } from "./policy-routing";
import { JunosPlan } from "./plan";
import { JunosQos } from "./qos";
import { JunosRateLimits } from "./rate-limits";
import { JunosRender } from "./render";
import { JunosSwitching } from "./switching";

export type Guard = { minutes: number; prove: () => Promise<void> };

export class Junos extends Platform {
    static readonly CONSOLE: ConsoleDialect = {
        login: /(?:^|\n)login: $/,
        password: /Password:\s*$/,
        prompt: /[>%] $/,
        logout: "exit",
        others: [[/# $/, "exit configuration-mode\n"]],
    };

    private static readonly SUPPORTED_MAJOR = 21;
    private static readonly SUPPORTED_MINOR = 3;

    private static readonly COMMAND_TIMEOUT_MS = 60_000;
    private static readonly PROMPT_TIMEOUT_MS = 20_000;
    private static readonly READ_TIMEOUT_MS = 180_000;
    private static readonly LOAD_TIMEOUT_MS = 300_000;
    private static readonly COMMIT_TIMEOUT_MS = 600_000;
    private static readonly SETTLE_MS = 300;
    private static readonly BANNER_SETTLE_MS = 500;
    private static readonly ECHO_SETTLE_MS = 50;

    private static readonly ECHO_TAIL_CHARS = 24;

    private static readonly ANSWER_CHARS = 300;
    private static readonly ANSWER_LINES = 19;
    private static readonly VERSION_CHARS = 200;

    private static readonly DEFAULT_MTU = 1500;
    private static readonly STP_PRIORITY_STEP = 4096;

    private static readonly SYSTEM_ACCOUNTS = new Set(["bind", "daemon", "kmem", "nobody", "operator", "sshd", "tty", "uucp"]);

    private static readonly PROMPT = /[>#%] $/;

    private static readonly EDIT_PROMPT = /\[edit[^\]\n]*\]\n[^\n]*# $/;

    private static readonly REFUSED = /^terminal:\d+:\(\d+\) (?!warning)|^error: /m;

    private static readonly LLDP_NEIGHBORS = "show lldp neighbors detail | display xml | no-more";

    private static readonly READS =
        /^show\s(?:[^;|"]|"[^";]*")*(?:\|\s*(?:compare|count|display|except|find|last|match|no-more|refresh|resolve|trim)\b(?:[^;|"]|"[^";]*")*)*$/;
    private static readonly ESCAPED_QUOTE = '\\"';

    private static readonly PFE_SHOW =
        /^request pfe execute target fpc\d{1,2} command "show(?: [\w.:/-]+)+"(?: \| (?:no-more|count|(?:match|except|find) [\w.:/-]+))*$/;

    private static readonly TESTED: readonly TestedFeature[] = [
        "bfd-timers",
        "static-route-bfd",
        "multihop-bfd",
        "mac-limit",
        "ethertype-filter",
        "port-binding",
        "routing-tables",
    ];

    override readonly name = "junos";

    override readonly os: OsSupport = {
        name: "Juniper Junos",
        versions: "21.3, 21.4",
        testedOn: "QFX5100-48S-6Q, Junos 21.4R3",
        checked: true,
    };

    override readonly extension = ".conf";

    override readonly console = Junos.CONSOLE;
    override readonly hardware = JunosLearn.READER;

    override readonly experimentalTools: readonly Tool[] = ["bgp", "health"];

    override experimental(device: Device): string[] {
        const found = Derive.serviceVrfs(device)
            .filter(({ where }) => where === "system.ntp.vrf" || where.startsWith("system.aaa.") || where === "management.api.vrf")
            .map(({ where }) => where);
        if (device.routing?.vrf_imports) found.push("routing.vrf_imports");
        for (const [name, neighbor] of Object.entries(device.routing?.bgp?.neighbors ?? {}))
            if (neighbor && JunosBgp.settingsOf(device, neighbor).ttl_security) found.push(`routing.bgp.neighbors.${name}.ttl_security`);
        for (const route of device.routing?.static_routes ?? [])
            if (route.next_hop && route.interface) found.push(`routing.static_routes ${route.prefix} interface`);
        found.push(...JunosDhcp.experimental(device));
        if (device.routing?.mpls) found.push("routing.mpls");
        if (device.routing?.isis?.multi_topology) found.push("routing.isis.multi_topology");
        if (device.routing?.isis?.level2_to_level1) found.push("routing.isis.level2_to_level1");
        for (const { where, authentication } of Derive.isisAuthentications(device))
            if (authentication.algorithm === "hmac-sha-1") found.push(`${where}.algorithm hmac-sha-1`);
        for (const { where, settings } of Derive.switchedHolders(device))
            if (settings.vlan_translation) found.push(`${where}.vlan_translation`);
        for (const { where, kind } of Derive.rateLimited(device)) if (kind === "lag") found.push(`${where}.rate_limit`);
        for (const name of Object.keys(device.monitoring?.probes ?? {})) found.push(`monitoring.probes.${name}`);
        found.push(...JunosOspf.experimental(device), ...JunosPolicyRouting.experimental(device));
        found.push(...Derive.evpn(device));
        found.push(...JunosQos.experimental(device), ...JunosMarking.experimental(device));
        for (const { where, match } of Derive.protocolMatches(device))
            if (typeof match.protocol === "number") found.push(`${where}.if.protocol ${match.protocol}`);
        return found;
    }

    override checks(device: Device): Finding[] {
        return JunosQos.findings(device);
    }

    override unsupported(device: Device): string[] {
        const found: string[] = [];
        const interfaces = Derive.interfaces(device);

        if (device.firewall?.malformed) found.push("firewall.malformed: At this time, Circuit builds this only on FortiOS. Remove it.");
        if (device.system?.cpu_protection)
            found.push(
                "system.cpu_protection: Junos limits the packets to its CPU for each control protocol, with `system ddos-protection protocols`, not for all TCP or UDP. At this time, Circuit builds this key on FortiOS, and on EOS for ARP. Remove it."
            );
        if (device.system?.unsupported_transceivers)
            found.push("system.unsupported_transceivers: At this time, Circuit builds this only on EOS. Remove it.");
        if (device.firewall?.flood_limits?.length)
            found.push("firewall.flood_limits: At this time, Circuit builds this only on FortiOS. Remove it.");
        for (const set of Derive.externalSets(device))
            found.push(
                `firewall.address_sets.${set} "external": At this time, Circuit builds this only on RouterOS and FortiOS. Write the prefixes.`
            );

        for (const { name, kind } of interfaces) {
            if (kind === "bridge")
                found.push(
                    `interfaces.bridge.${name}: Circuit does not build a bridge with firewall.filter.forward on Junos. A QFX5100 connects two VLANs only with vlan_translation on a trunk.`
                );
            if (kind === "pseudowire")
                found.push(
                    `interfaces.pseudowire.${name}: Circuit does not build a pseudowire on Junos at this time. MPLS was not tested on a Junos router.`
                );
            if (kind === "vlan_interface" && device.interfaces?.vlan_interface?.[name]?.mac)
                found.push(`interfaces.vlan_interface.${name}.mac: At this time, Circuit builds this only on RouterOS. Remove it.`);
            if (kind === "vlan_interface" && device.interfaces?.vlan_interface?.[name]?.proxy_arp)
                found.push(
                    `interfaces.vlan_interface.${name}.proxy_arp: Junos cannot answer for only some addresses. Its proxy ARP answers for all addresses that have a route, or for none in the subnet of the interface. Remove it.`
                );
        }
        found.push(...JunosSwitching.gaps(device));
        found.push(...JunosMpls.unsupported(device));
        for (const name of Object.keys(device.monitoring?.probes ?? {}))
            if (name.length > JunosMonitoring.TEST_NAME_CHARS)
                found.push(
                    `monitoring.probes.${name}: Junos accepts a test name of a maximum of ${JunosMonitoring.TEST_NAME_CHARS} characters. Write a shorter name.`
                );
        for (const where of Derive.l3vpn(device))
            found.push(`${where}: Circuit does not build L3VPN on Junos at this time. MPLS was not tested on a Junos router.`);
        found.push(...JunosEvpn.unsupported(device));
        for (const where of Derive.vpls(device))
            found.push(`${where}: Circuit does not build a VPLS with BGP on Junos at this time. MPLS was not tested on a Junos router.`);
        const names = new JunosNames(device);
        const users = device.system?.users ?? {};

        const root = users.root;
        if (!root) found.push("system.users: The user root is missing, and Junos needs a root password. Write system.users.root.");
        if (root && root.role !== "admin") found.push("system.users.root.role: The user root is always admin. Write admin.");
        if (root?.description) found.push("system.users.root.description");
        if (device.connection.user === "root")
            found.push("connection.user root: This user gets a shell at the login, not the CLI. Write a different user.");

        for (const [name, user] of Object.entries(users)) {
            if (!user) continue;
            if (Junos.SYSTEM_ACCOUNTS.has(name))
                found.push(`system.users.${name}: Junos keeps this name for a system account. Write a different name.`);
            if (name === "remote" && device.system?.aaa)
                found.push(
                    "system.users.remote: With system.aaa, Junos keeps this name for the users that a server accepts. Write a different name."
                );

            for (const key of user.ssh_keys ?? []) {
                const kind = key.split(" ")[0]!;
                if (!JunosRender.KEY_STATEMENT[kind])
                    found.push(`system.users.${name}.ssh_keys: Junos does not accept a key of the type ${kind}. Write a different key.`);
            }
        }

        const management = device.management ?? {};

        for (const field of ["https", "api_tls", "privilege_password"] as const) {
            if (management[field]) found.push(`management.${field}`);
        }

        if (management.console) found.push("management.console: The console uses the users of the device. Remove it.");
        if (management.interfaces) found.push("management.interfaces: At this time, Circuit builds this only on FortiOS. Remove it.");
        if (management.native_protocol?.interfaces?.length)
            found.push("management.native_protocol.interfaces: NETCONF runs only on IP. Remove it.");
        if (management.ssh?.auth_timeout || management.ssh?.auth_retries)
            found.push("management.ssh: Junos has no auth_timeout or auth_retries in Circuit. Remove them.");

        for (const { where } of Derive.serviceVrfs(device)) {
            if (where.startsWith("management.") && where !== "management.api.vrf")
                found.push(
                    `${where}: Junos runs this service only in the main routing table. Of the management services, only the REST API can use a routing instance. Remove vrf.`
                );
            if (where === "system.dns.vrf") found.push(`${where}: Junos 21.4 connects to a resolver only through mgmt_junos. Remove vrf.`);
            if (where === "monitoring.snmp.vrf")
                found.push(
                    `${where}: A manager in a routing instance sends the community <instance>@<community> to Junos, not the community in the config. Remove vrf.`
                );
        }

        if (management.telnet?.port) found.push("management.telnet.port");
        if (management.ftp?.port) found.push("management.ftp.port");
        if (device.monitoring?.snmp?.port) found.push("monitoring.snmp.port");

        const ports = new Map<string, number | undefined>();
        (device.monitoring?.snmp?.traps ?? []).forEach((target, index) => {
            if (!target.community) return;

            const community = Secrets.referenceOf(target.community);
            if (ports.has(community) && ports.get(community) !== target.port)
                found.push(
                    `monitoring.snmp.traps[${index}].port: A trap group has one port, but the receivers of this community have different ports. Write the same port.`
                );
            ports.set(community, target.port);
        });

        (device.monitoring?.syslog ?? []).forEach((collector, index) => {
            if (collector.transport_security)
                found.push(
                    `monitoring.syslog[${index}].transport_security: The switch needs the CA certificate. Junos loads it with the command \`request security pki ca-certificate load\`, and no statement can do this. Remove it.`
                );
        });

        const system = device.system ?? {};

        if (system.release_channel) found.push("system.release_channel");
        if (device.monitoring?.transceivers !== undefined) found.push("monitoring.transceivers: Junos always reads the optics. Remove it.");
        if (device.services?.dns_server) found.push("services.dns_server");
        if (device.services?.dns64) found.push("services.dns64: Junos has no services.dns_server, which DNS64 uses. Remove it.");
        if (system.ip_stack?.syn_cookies) found.push("system.ip_stack.syn_cookies");
        if (system.logging?.local?.lines_per_file !== undefined)
            found.push("system.logging.local.lines_per_file: Junos rotates files by size. Remove it.");

        if (system.ntp && !device.services?.ntp_server && system.ntp.servers.some((server) => !Address.isValid(server))) {
            found.push(
                "system.ntp.servers: Without services.ntp_server, a filter lets only the time servers in, and the filter needs their addresses. Write addresses, not names."
            );
        }

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const physical = names.port(name);

            if (physical.startsWith("em")) {
                for (const field of [
                    "access_vlan",
                    "trunk_vlans",
                    "native_vlan",
                    "in_lag",
                    "stp",
                    "storm_control",
                    "speed",
                    "vrrp",
                    "vrf",
                    "mtu",
                    "ingress_acl",
                    "ipv6_ra",
                ] as const) {
                    if (port[field] !== undefined) found.push(`${where}.${field}: A management port only routes packets. Remove it.`);
                }
            }

            if (port.speed && !(port.speed === "1g" && physical.startsWith("ge-")))
                found.push(`${where}.speed ${port.speed}: Junos has only 1g here, for a 1G optic in a 10G cage. Remove speed.`);

            if (port.fec) found.push(`${where}.fec: Circuit does not build this on Junos at this time. Remove it.`);

            if (port.hardware_offload !== undefined) found.push(`${where}.hardware_offload`);

            const acl = port.ingress_acl ? device.switching?.acls?.[port.ingress_acl] : undefined;
            if (acl?.some((rule) => rule.if?.vlan))
                found.push(
                    `switching.acls.${port.ingress_acl}: A rule matches a VLAN, and a filter on port ${name} cannot do this. Remove vlan from the rule.`
                );

            found.push(...Junos.routedGaps(where, port));
            found.push(...Junos.switchedGaps(where, port, device));
        }

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {})) {
            (rules ?? []).forEach((rule, index) => {
                for (const field of ["src", "dst", "vlan"] as const) {
                    if (Array.isArray(rule.if?.[field]))
                        found.push(`switching.acls.${name}[${index}].if.${field}: The value is a list. Write one rule for each item.`);
                }
            });
        }

        const loopbackTables = new Set<string>();

        for (const { name, kind, settings } of interfaces) {
            const where = `interfaces.${kind}.${name}`;

            if (kind === "vxlan" && device.interfaces?.vxlan?.[name]?.evpn) continue;
            if (kind === "vxlan" || kind === "wireguard") {
                found.push(`${where}: Circuit does not build an interface of the type ${kind} on Junos. Remove it.`);
                continue;
            }
            if (kind === "ipsec") {
                found.push(`${where}: A QFX switch cannot encrypt the traffic that it forwards, thus it has no IPsec. Remove it.`);
                continue;
            }
            if (kind === "pppoe_client") {
                found.push(`${where}: Junos runs a PPPoE client only on SRX firewalls, not on a QFX switch. Remove it.`);
                continue;
            }

            if (settings.hardware_offload !== undefined) found.push(`${where}.hardware_offload`);
            if (kind === "loopback" && settings.ipv6_ra) found.push(`${where}.ipv6_ra: A loopback has no hosts. Remove it.`);
            if (kind === "loopback" && settings.mtu !== undefined)
                found.push(`${where}.mtu: Circuit does not set an MTU on a loopback. Remove it.`);
            if (kind === "gre" && settings.vrrp?.length) found.push(`${where}.vrrp: Circuit does not build VRRP on a tunnel. Remove it.`);

            const vlanInterface = kind === "vlan_interface" ? device.interfaces?.vlan_interface?.[name] : undefined;
            if (vlanInterface?.mtu !== undefined) {
                const smallest = Math.min(...Junos.carrierMtus(device, vlanInterface.vlan));
                if (vlanInterface.mtu > smallest)
                    found.push(
                        `${where}.mtu ${vlanInterface.mtu}: The ports of its VLAN have a smaller MTU of ${smallest}. Write ${smallest} or less, or give the ports a larger MTU.`
                    );
            }

            found.push(...Junos.routedGaps(where, settings));

            const lag = kind === "lag" ? device.interfaces?.lag?.[name] : undefined;
            if (lag) found.push(...Junos.switchedGaps(where, lag, device));

            if (kind === "loopback") {
                const table = settings.vrf ?? "";
                if (loopbackTables.has(table))
                    found.push(
                        `${where}: This is a second loopback in one routing table, and Junos accepts one. Remove it, or write a different vrf.`
                    );
                loopbackTables.add(table);
                if (settings.vrrp?.length) found.push(`${where}.vrrp: Circuit does not build VRRP on a loopback. Remove it.`);
            }
        }

        const ids = [...Derive.lagIds(device).values()];
        if (ids.length !== new Set(ids).size) found.push("interfaces.lag: Two LAGs have the same number. Write a different id for each.");

        const stp = device.switching?.stp;
        if (stp?.priority !== undefined && stp.priority % Junos.STP_PRIORITY_STEP !== 0)
            found.push("switching.stp.priority: The value must be a multiple of 4096.");
        if (device.switching?.reserved_vlans)
            found.push("switching.reserved_vlans: Junos has no setting for this, because a port that routes uses no VLAN. Remove it.");

        const routing = device.routing;
        found.push(...JunosBgp.unsupported(device));

        const tables = new Map<string, number>();

        for (const route of routing?.static_routes ?? []) {
            if (route.description)
                found.push(`routing.static_routes ${route.prefix} description: Circuit does not write it on Junos. Remove it.`);
            if (route.next_hop && !route.interface && Address.contains("fe80::/10", Address.host(route.next_hop)))
                found.push(
                    `routing.static_routes ${route.prefix} next_hop ${route.next_hop}: This is a link-local address. Write the interface of the route.`
                );

            const table = `${route.vrf ?? Utils.otherTable(route.routing_table) ?? ""} ${Address.split(route.prefix).addr}/${Address.split(route.prefix).len}`;
            tables.set(table, (tables.get(table) ?? 0) + 1);
        }

        for (const route of routing?.static_routes ?? []) {
            const table = `${route.vrf ?? Utils.otherTable(route.routing_table) ?? ""} ${Address.split(route.prefix).addr}/${Address.split(route.prefix).len}`;
            if (route.blackhole && tables.get(table)! > 1)
                found.push(
                    `routing.static_routes ${route.prefix}: A blackhole and a different route have the same prefix. Remove one of them.`
                );
        }

        found.push(...JunosOspf.unsupported(device), ...JunosPolicyRouting.unsupported(device, names));

        if (device.firewall !== undefined) found.push("firewall");
        if (device.firewall?.ipsec)
            found.push("firewall.ipsec: A QFX switch cannot encrypt the traffic that it forwards, thus it has no IPsec. Remove it.");
        if (device.services?.ipsec_remote_access)
            found.push(
                "services.ipsec_remote_access: A QFX switch cannot encrypt the traffic that it forwards, thus it has no IPsec. Remove it."
            );
        if (system.hardware_offload !== undefined) found.push("system.hardware_offload");
        if (system.certificates !== undefined)
            found.push(
                "system.certificates: Junos loads a certificate with the command `request security pki ca-certificate load`, and no statement can do this. Circuit writes no certificate and no crl_url. Remove it."
            );

        found.push(...JunosDhcp.unsupported(device));
        if (device.services?.pppoe_server)
            found.push(
                "services.pppoe_server: Junos has PPPoE subscribers only on MX routers, and Circuit does not configure them. Remove it."
            );

        const flow = device.monitoring?.flow_export;
        if (flow && flow.protocol !== "sflow")
            found.push(`monitoring.flow_export.protocol ${flow.protocol}: Circuit exports only sFlow on Junos. Write sflow.`);
        if (flow?.protocol === "sflow" && flow.sampling === undefined)
            found.push("monitoring.flow_export.sampling: The key is missing, and sFlow needs a rate. Write it.");
        for (const key of ["active_timeout", "idle_timeout"] as const)
            if (flow?.[key] !== undefined)
                found.push(
                    `monitoring.flow_export.${key}: A QFX5100 exports only sFlow, which has no flows. Juniper gives IPFIX to no QFX5100. Remove it.`
                );

        for (const name of flow?.interfaces ?? []) {
            if (names.members(name).some((port) => port.startsWith("em")))
                found.push(`monitoring.flow_export.interfaces ${name}: This is a management port. Remove it.`);
        }

        for (const { where, kind, name, settings } of Derive.holders(device)) {
            if (kind === "ethernet" && names.port(name).startsWith("em") && settings.urpf)
                found.push(`${where}.urpf: Circuit does not build uRPF on a management port. Remove it.`);
            if (kind === "gre" && settings.urpf) found.push(`${where}.urpf: Circuit does not build uRPF on a tunnel. Remove it.`);

            for (const family of ["ipv4", "ipv6"] as const)
                if (settings.urpf?.[family] === "loose")
                    found.push(`${where}.urpf.${family} loose: Juniper does not give this mode to the QFX5100. Write strict.`);
        }

        found.push(...Derive.untested(device, Junos.TESTED));
        found.push(
            ...Derive.unbuilt(device, [
                "urpf",
                "vrf-imports",
                "rate-limit",
                "rate-limit-per-prefix",
                "proxy-arp",
                "queues",
                "qos-trust",
                "marking",
                "marking-class",
                ...JunosOspf.BUILT,
            ])
        );
        found.push(...JunosRateLimits.gaps(device));
        found.push(...JunosQos.unsupported(device), ...JunosMarking.unsupported(device));
        found.push(...JunosIsis.unsupported(device));

        return found;
    }

    override render(device: Device): string {
        return JunosRender.of(device);
    }

    override async read(device: Device, _network: readonly Device[] = [], options: ReadOptions = {}): Promise<string> {
        if (options.console) {
            return Junos.onConsole(device, async (channel) => {
                await Junos.checkVersion((command) => Junos.run(channel, command), device);
                const output = await Junos.run(channel, "show configuration | display set | no-more", Junos.READ_TIMEOUT_MS);
                if (!/^set /m.test(output)) throw new Error(`${device.name} gave no configuration.`);

                return Junos.configurationOf(output);
            });
        }

        const client = await Junos.login(device);

        try {
            await Junos.checkVersion((command) => Ssh.exec(client, command), device);
            const output = await Ssh.exec(client, "show configuration | display set | no-more", Junos.READ_TIMEOUT_MS);
            if (!/^set /m.test(output)) throw new Error(`${device.name} gave no configuration.`);

            return Junos.configurationOf(output);
        } finally {
            client.end();
        }
    }

    override async neighbors(device: Device, _network: readonly Device[] = [], options: NeighborOptions = {}): Promise<Neighbor[]> {
        const session = options.session ?? (await this.session(device, options));

        try {
            return Junos.neighborsOf(device, await session.run(Junos.LLDP_NEIGHBORS));
        } finally {
            if (!options.session) session.close();
        }
    }

    override moduleWarnings(device: Device, session: ReadSession): Promise<string[]> {
        return JunosModules.warnings(device, session);
    }

    static neighborsOf(device: Device, xml: string): Neighbor[] {
        const names = new JunosNames(device);
        const ports = new Map<string, string>();

        for (const port of Catalog.ports(device.platform, device.model)) {
            const name = names.port(port);
            ports.set(name, port);
            ports.set(
                name.replace(/^(?:xe|ge)-/, (prefix) => (prefix === "xe-" ? "ge-" : "xe-")),
                port
            );
        }

        const field = (block: string, tag: string) => {
            const value = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block)?.[1]?.trim();
            return value ? Junos.unescapeXml(value) : undefined;
        };

        const blocks = xml.split("<lldp-neighbor-information>").slice(1);

        return blocks.flatMap((block) => {
            const local = field(block, "lldp-local-interface") ?? field(block, "lldp-local-port-id");
            const port = local && ports.get(local);
            const system = field(block, "lldp-remote-system-name") ?? field(block, "lldp-remote-chassis-id");
            const remotePort = field(block, "lldp-remote-port-id");

            return port && system && remotePort ? [{ port, system, remote_port: remotePort }] : [];
        });
    }

    private static unescapeXml(text: string): string {
        const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
        return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]!);
    }

    override plan(desired: string, current: string, options: Pick<ApplyOptions, "secrets">): Plan {
        return JunosPlan.of(desired, current, options);
    }

    override async apply(device: Device, _network: readonly Device[], plan: Plan, options: ApplyOptions): Promise<void> {
        if (options.console) {
            await Junos.onConsole(device, async (channel, relogin) => {
                await Junos.checkVersion((command) => Junos.run(channel, command), device);

                await Junos.configure(
                    channel,
                    plan,
                    {
                        minutes: options.rollback,
                        prove: async () => {
                            await Junos.run(channel, "exit configuration-mode");
                            await relogin();
                            await Junos.run(channel, "configure exclusive");
                        },
                    },
                    true
                );
            });
            return;
        }

        const client = await Junos.login(device);

        try {
            await Junos.checkVersion((command) => Ssh.exec(client, command), device);

            const channel = await Ssh.shell(client);
            await Junos.openCli(channel);

            await Junos.configure(channel, plan, {
                minutes: options.rollback,
                prove: async () => {
                    const proof = await Ssh.retrying(() => Junos.login(device));
                    proof.end();
                },
            });

            channel.end();
        } finally {
            client.end();
        }
    }

    override readOnly(command: string): boolean {
        return (Junos.READS.test(command) && !command.includes(Junos.ESCAPED_QUOTE)) || Junos.PFE_SHOW.test(command);
    }

    override async session(device: Device, options: ReadOptions = {}): Promise<ReadSession> {
        if (options.console) {
            const opened = await Junos.openConsole(device);
            const shell = new ConsoleShell(opened.channel, Junos.CONSOLE, ConsoleShell.SETTLE);

            return {
                run: (command, timeout) => shell.run(command, timeout),
                close: () => {
                    shell.logout();
                    void opened.close();
                },
            };
        }

        const client = await Junos.login(device);
        return { run: (command, timeout) => Ssh.exec(client, command, timeout), close: () => client.end() };
    }

    override bgpSessions(device: Device, session: ReadSession): Promise<BgpSession[]> {
        return JunosBgpSessions.read(device, session);
    }

    override health(device: Device, _plan: Plan, options: HealthOptions = {}): Promise<HealthCheck> {
        return BgpHealth.check(this, device, options);
    }

    override scrubOutput(text: string): string {
        return Junos.scrub(text);
    }

    private static scrub(text: string): string {
        return text
            .replace(/ ## SECRET-DATA$/gm, "")
            .replace(/((?:encrypted-password|authentication-key|privacy-key) )(?:"[^"]*"|\S+)/g, "$1<redacted>")
            .replace(/^(set snmp (?:community|trap-group) )(?:"[^"]*"|\S+)/gm, "$1<redacted>")
            .replace(/"\$\d\$[^"]*"/g, "<redacted>");
    }

    private static configurationOf(output: string): string {
        const statements = output
            .replace(/\r/g, "")
            .split("\n")
            .map((line) => line.trimEnd())
            .filter((line) => /^(set|deactivate) /.test(line))
            .filter((line) => !JunosPlan.DEVICE_FACTS.some((fact) => fact.test(line)));

        return Junos.scrub(`${statements.join("\n")}\n`);
    }

    private static async login(device: Device): Promise<Client> {
        const { port, user, password, keys } = Secrets.loginOf(device);

        return Ssh.connect({
            host: Ssh.hostOf(device),
            port,
            user,
            password,
            keys,
        });
    }

    private static async checkVersion(ask: (command: string) => Promise<string>, device: Device): Promise<void> {
        const version = await ask("show version | match Junos:");
        const release = /Junos: (\d+)\.(\S+)/.exec(version);

        if (!release) throw new Error(`${device.name} did not show its Junos release: ${version.slice(0, Junos.VERSION_CHARS)}`);
        if (Number(release[1]) !== Junos.SUPPORTED_MAJOR || Number.parseInt(release[2]!, 10) < Junos.SUPPORTED_MINOR) {
            throw new Error(
                `${device.name} runs Junos ${release[1]}.${release[2]}, but this adapter renders for Junos ${Junos.SUPPORTED_MAJOR}.${Junos.SUPPORTED_MINOR} and newer releases of ${Junos.SUPPORTED_MAJOR}.`
            );
        }
    }

    private static async run(channel: ClientChannel, line: string, timeout = Junos.COMMAND_TIMEOUT_MS): Promise<string> {
        channel.write(`${line}\n`);
        const output = await Ssh.readUntil(channel, (text) => Junos.PROMPT.test(text.replace(/\r/g, "")), timeout, Junos.SETTLE_MS);
        return output.replace(/\r/g, "");
    }

    private static async edit(channel: ClientChannel, line: string, timeout = Junos.COMMAND_TIMEOUT_MS): Promise<string> {
        channel.write(`${line}\n`);
        const output = await Ssh.readUntil(channel, (text) => Junos.EDIT_PROMPT.test(text.replace(/\r/g, "")), timeout, Junos.SETTLE_MS);
        return output.replace(/\r/g, "");
    }

    private static async openConsole(device: Device) {
        const { console, user, password } = SerialConsole.of(device);
        const opened = await SerialConsole.open(console);

        const login = async () => {
            await SerialConsole.login(opened.channel, Junos.CONSOLE, user, password, console.password_only);
            const ready = Junos.openCli(opened.channel);
            opened.channel.write("\n");
            await ready;
        };

        try {
            await login();
        } catch (error) {
            void opened.close();
            throw error;
        }

        return { channel: opened.channel, login, close: opened.close };
    }

    private static async onConsole<T>(
        device: Device,
        work: (channel: ClientChannel, relogin: () => Promise<void>) => Promise<T>
    ): Promise<T> {
        const opened = await Junos.openConsole(device);

        try {
            const result = await work(opened.channel, opened.login);
            opened.channel.write(`${Junos.CONSOLE.logout}\n`);
            return result;
        } finally {
            void opened.close();
        }
    }

    private static async openCli(channel: ClientChannel): Promise<void> {
        const banner = await Ssh.readUntil(
            channel,
            (text) => Junos.PROMPT.test(text.replace(/\r/g, "")),
            Junos.PROMPT_TIMEOUT_MS,
            Junos.BANNER_SETTLE_MS
        );
        if (banner.replace(/\r/g, "").endsWith("% ")) await Junos.run(channel, "cli");

        await Junos.run(channel, "set cli screen-length 0");
        await Junos.run(channel, "set cli screen-width 0");
        await Junos.run(channel, "set cli complete-on-space off");
    }

    private static async namedDeletes(channel: ClientChannel, line: string): Promise<string[]> {
        const words = JunosPlan.wordsOf(line).slice(1);
        const at = words.indexOf("<redacted>");
        if (at === -1) return [line];

        const shown = await Junos.edit(channel, `show ${words.slice(0, at - 1).join(" ")} | display set`);
        const inList = (statement: string[]) =>
            statement[0] === "set" && words.slice(0, at).every((word, index) => statement[index + 1] === word);
        const names = new Set(
            shown
                .split("\n")
                .map(JunosPlan.wordsOf)
                .filter(inList)
                .map((statement) => statement[at + 1]!)
        );

        return [...names].map((name) => `delete ${[...words.slice(0, at), name, ...words.slice(at + 1)].join(" ")}`);
    }

    private static async configure(channel: ClientChannel, plan: Plan, guard: Guard, paced = false): Promise<void> {
        const sent = plan.steps.flatMap((step) => step.send);

        const entered = await Junos.run(channel, "configure exclusive");
        if (!/Entering configuration mode/.test(entered) || /^error: /m.test(entered)) {
            throw new Error(`Circuit cannot lock the candidate: ${entered.trim().slice(0, Junos.ANSWER_CHARS)}`);
        }

        const deletions: string[] = [];
        for (const line of sent.filter((line) => line.startsWith("delete "))) deletions.push(...(await Junos.namedDeletes(channel, line)));

        const ordered = [
            ...sent.filter((line) => line.startsWith("activate ")),
            ...deletions,
            ...sent.filter((line) => line.startsWith("set ")),
        ];

        const discard = async (reason: string) => {
            await Junos.edit(channel, "rollback 0").catch(() => undefined);
            await Junos.run(channel, "exit configuration-mode").catch(() => undefined);
            return new Error(reason);
        };

        channel.write("load set terminal\n");
        await Ssh.readUntil(
            channel,
            (text) => text.includes("[Type ^D at a new line to end input]"),
            Junos.PROMPT_TIMEOUT_MS,
            Junos.SETTLE_MS
        );

        for (const line of ordered) {
            const statement = Secrets.substitute(line);
            channel.write(`${statement}\n`);
            if (!paced) continue;

            const tail = statement.slice(-Junos.ECHO_TAIL_CHARS);
            await Ssh.readUntil(channel, (text) => text.replace(/\r/g, "").includes(tail), Junos.PROMPT_TIMEOUT_MS, Junos.ECHO_SETTLE_MS);
        }

        const loaded = await Junos.edit(channel, "\u0004", Junos.LOAD_TIMEOUT_MS);
        const refused = loaded.split("\n").filter((line) => Junos.REFUSED.test(line));
        if (refused.length)
            throw await discard(`The device rejected the plan, and Circuit applied no change:\n    ${refused.join("\n    ")}`);

        const checked = await Junos.edit(channel, "commit check", Junos.COMMIT_TIMEOUT_MS);
        if (!/configuration check succeeds/.test(checked)) {
            throw await discard(`The commit check failed, and Circuit applied no change:\n    ${Junos.excerpt(checked)}`);
        }

        const { minutes, prove } = guard;
        const committed = await Junos.edit(channel, `commit confirmed ${minutes} comment circuit`, Junos.COMMIT_TIMEOUT_MS);
        if (!/commit complete/.test(committed)) {
            throw await discard(`The commit failed, and Circuit applied no change:\n    ${Junos.excerpt(committed)}`);
        }

        console.log(
            `  The device committed the change. If Circuit does not log in again in ${minutes} minutes, the device rolls back the change.`
        );

        try {
            await prove();
        } catch (error) {
            await Junos.edit(channel, "rollback 1").catch(() => undefined);
            await Junos.edit(channel, "commit comment circuit-restore", Junos.COMMIT_TIMEOUT_MS).catch(() => undefined);
            await Junos.run(channel, "exit configuration-mode").catch(() => undefined);
            throw new Error(
                `A new login failed (${(error as Error).message}). The device restores the previous configuration in a maximum of ${minutes} minutes.`,
                { cause: error }
            );
        }

        const confirmed = await Junos.edit(channel, "commit comment circuit-confirmed", Junos.COMMIT_TIMEOUT_MS);
        if (!/commit complete/.test(confirmed)) {
            throw new Error(
                `Circuit logged in again, but the last commit failed. The device rolls back in ${minutes} minutes:\n    ${confirmed.trim().slice(0, Junos.ANSWER_CHARS)}`
            );
        }

        await Junos.run(channel, "exit configuration-mode");
        console.log("  Circuit logged in again and confirmed the commit.");
    }

    private static excerpt(answer: string): string {
        return answer
            .trim()
            .split("\n")
            .slice(1, 1 + Junos.ANSWER_LINES)
            .join("\n    ");
    }

    private static carrierMtus(device: Device, vlan: string): number[] {
        const sizes = [Junos.DEFAULT_MTU];
        const carrying: (Port | Lag | undefined)[] = [
            ...Derive.ports(device).map(([, settings]) => settings),
            ...Object.values(device.interfaces?.lag ?? {}),
        ];

        for (const settings of carrying) {
            if (!settings || !("access_vlan" in settings || "trunk_vlans" in settings)) continue;

            const members = [settings.access_vlan, settings.native_vlan, ...(settings.trunk_vlans ?? [])];
            if (members.includes(vlan)) sizes.push(settings.mtu ?? Junos.DEFAULT_MTU);
        }

        return sizes.length > 1 ? sizes.slice(1) : sizes;
    }

    private static routedGaps(where: string, settings: Pick<Routed, "addresses" | "vrrp">): string[] {
        const found: string[] = [];
        const addresses = (settings.addresses ?? []).map((entry) => (typeof entry === "string" ? entry : entry.address));

        if (settings.addresses?.some((entry) => typeof entry !== "string"))
            found.push(`${where}.addresses: Circuit does not build an address with a peer on Junos.`);

        for (const group of settings.vrrp ?? []) {
            if (Address.family(group.address) === "ipv6")
                found.push(`${where}.vrrp ${group.id}: Circuit does not build VRRP for IPv6 on Junos. Write an IPv4 address.`);
            else if (!JunosRender.vrrpAddress(addresses, group))
                found.push(
                    `${where}.vrrp ${group.id}: No network of the interface contains ${group.address}. Write an address in one of its networks.`
                );
        }

        return found;
    }

    private static switchedGaps(where: string, settings: Parameters<typeof JunosRender.stormProfile>[0], device: Device): string[] {
        const found: string[] = [];
        const storm = Object.values(settings.storm_control ?? {});

        if (storm.some((threshold) => "pps" in threshold))
            found.push(`${where}.storm_control: Junos accepts a limit in percent, not in pps. Write percent.`);
        else if (new Set(storm.map((threshold) => ("percent" in threshold ? threshold.percent : 0))).size > 1) {
            found.push(`${where}.storm_control: Junos has one limit for all types of traffic. Write the same percent for each.`);
        }

        if (typeof settings.stp === "object" && !device.switching?.stp)
            found.push(`${where}.stp: Spanning tree is off on the device. Write switching.stp, or remove stp from the port.`);

        const switched = settings.access_vlan || settings.trunk_vlans;
        const inLag = "in_lag" in settings && settings.in_lag;

        for (const field of ["mac_limit", "ethertypes", "bound_to"] as const) {
            if (settings[field] === undefined) continue;

            if (inLag) found.push(`${where}.${field}: The port is in a LAG. Write it on the LAG.`);
            else if (!switched) found.push(`${where}.${field}: The port or LAG switches no VLAN. Remove it, or write a VLAN.`);
        }

        if (settings.ethertypes && "ingress_acl" in settings && settings.ingress_acl)
            found.push(
                `${where}.ethertypes: The port also has ingress_acl, and Junos accepts one filter on a port. Write only one of them.`
            );
        if (settings.bound_to && settings.ethertypes)
            found.push(`${where}.bound_to: The port also has ethertypes, and Junos accepts one filter on a port. Write only one of them.`);
        if (settings.bound_to && "ingress_acl" in settings && settings.ingress_acl)
            found.push(`${where}.bound_to: The port also has ingress_acl, and Junos accepts one filter on a port. Write only one of them.`);

        return found;
    }
}
