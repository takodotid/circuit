import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "ssh2";
import { Utils } from "../../core/utils";
import { Address } from "../../core/address";
import type { Neighbor } from "../../core/cabling";
import type { Neighbor as BgpNeighbor, Device, Finding } from "../../model";
import { Secrets } from "../../core/secrets";
import { SerialConsole, ConsoleShell } from "../../transport/console";
import type { ConsoleDialect } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import type { Login } from "../../transport/ssh";
import { Platform } from "../platform";
import type {
    ApplyOptions,
    BgpLogLine,
    BgpSession,
    HealthCheck,
    HealthOptions,
    LearnedModel,
    OsSupport,
    Plan,
    ReadOptions,
    ReadSession,
    SwitchRules,
} from "../platform";
import { BgpHealth } from "../bgp-health";
import { BgpWait } from "../bgp-wait";
import type { WaitLimits } from "../bgp-wait";
import { RouterOsAnnouncements } from "./announcements";
import { RouterOsBridgeFilters } from "./bridge-filters";
import { RouterOsDhcp } from "./dhcp";
import { RouterOsEvpn } from "./evpn";
import { RouterOsIpsec } from "./ipsec";
import { RouterOsRemoteAccess } from "./remote-access";
import { RouterOsRsvpTe } from "./rsvp-te";
import { RouterOsVlanTranslation } from "./vlan-translation";
import { RouterOsExport } from "./export";
import { RouterOsPlan } from "./plan";
import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import { RouterOsFec } from "./fec";
import { RouterOsFirewall } from "./firewall";
import { RouterOsGuard } from "./guard";
import { RouterOsLearn } from "./learn";
import { RouterOsMonitoring } from "./monitoring";
import { RouterOsPppoe } from "./pppoe";
import { RouterOsPseudowire } from "./pseudowire";
import { RouterOsQueues } from "./queues";
import { RouterOsSchedulers } from "./schedulers";
import { RouterOsShapes } from "./shapes";
import { RouterOsReads } from "./reads";
import { RouterOsRender } from "./render";
import { RouterOsRouting } from "./routing";
import { RouterOsUsers } from "./users";
import { RouterOsSwitchChips } from "./switch-chips";
import { RouterOsSyntax } from "./syntax";
import { RouterOsVlanTags } from "./vlan-tags";

type Session = {
    run(command: string, timeout?: number): Promise<string>;
    upload?(path: string, content: string): Promise<void>;
    download?(path: string): Promise<Buffer>;
    fresh(): Promise<Session>;
    end(): void;
};

export class RouterOs extends Platform {
    static readonly CONSOLE: ConsoleDialect = {
        login: /Login: $/,
        password: /Password: $/,
        prompt: /\] > $/,
        logout: "/quit",
        others: [
            [/-- \[Q quit\|D dump\|(?:C-z pause\|)?down\]$/, "D"],
            [/\[Y\/n\]:? ?$/, "n"],
        ],
        user: (user) => `${user}+cwt`,
    };

    private static readonly NO_MAC_LIMIT =
        "RouterOS 7.24 has no MAC limit for a port. A bridge port accepts no limit. The max-learned-entries of the bridge counts all its ports together, and only stops new entries. Thus a host above that limit can continue to send traffic. Remove mac_limit.";

    private static readonly NO_VPNV6_OVER_IPV4 =
        "The session goes to an IPv4 address. RouterOS 7.24 cannot use the IPv6 VPN routes from it, because it does not resolve their IPv4-mapped next hop (RFC 4659). Use a session between the IPv6 transport addresses of the PEs for vpnv6.";

    private static readonly NO_VPNV4_OVER_IPV6 =
        "The session goes to an IPv6 address, and this was not tested on RouterOS. Use a session between the LSR IDs of the PEs for vpnv4.";

    private static readonly OWN_LOOPBACK = "lo";

    private static readonly SUPPORTED_MAJOR = 7;

    private static readonly EXPORT_TIMESTAMP = /^# \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} by RouterOS/m;

    private static readonly BACKUP_STAMP_CHARS = 12;

    private static readonly CHANGE_TIMEOUT_MS = 120_000;

    private static readonly RESTORE_TIMEOUT_MS = 30_000;

    private static readonly LIST_TIMEOUT_MS = 60_000;
    private static readonly ANNOUNCE_SETTLE_MS = 5000;

    private static readonly MINUTE_MS = 60_000;

    private static readonly QUOTE_CHARS = 200;

    private static readonly QUOTE_UNEXPECTED_CHARS = 120;

    private static readonly KEY_JOIN_SECONDS = 15;
    private static readonly CERTIFICATE_SETTLE_SECONDS = 3;

    private static readonly QUOTE_REFUSED_COMMAND_CHARS = 160;

    private static readonly QUOTE_REFUSED_ANSWER_CHARS = 300;

    private static readonly LIST_SSH_KEYS = [
        ":foreach k in=[/user ssh-keys find] do={",
        ':put ("add fingerprint=" . [/user ssh-keys get $k fingerprint] . " user=" . [/user ssh-keys get $k user])',
        "}",
    ].join(" ");

    private static readonly LIST_PORTS =
        ':foreach p in=[/interface ethernet find] do={ :put ("# port " . [/interface ethernet get $p default-name]) }';

    private static readonly LIST_CERTIFICATES = [
        ":foreach c in=[/certificate find] do={",
        ':local key "no";',
        ':if ([/certificate get $c private-key]) do={ :set key "yes" };',
        ':put ("add fingerprint=" . [/certificate get $c fingerprint] . " name=" . [/certificate get $c name] . " private-key=" . $key)',
        "}",
    ].join(" ");

    private static readonly LIST_BGP_SESSIONS = [
        ":foreach s in=[/routing bgp session find] do={",
        ":local g [/routing bgp session get $s];",
        ':put (($g->"name") . "|" . ($g->"remote.address") . "|" . ($g->"established") . "|" . ($g->"prefix-count") . "|" . ($g->"uptime") . "|" . ($g->"limit-exceeded") . "|" . ($g->"input.limit-process-routes") . "|" . ($g->"last-stopped"))',
        "};",
        ":foreach c in=[/routing bgp connection find disabled] do={",
        ':put ("disabled|" . [/routing bgp connection get $c name] . "|" . [/routing bgp connection get $c remote.address])',
        "}",
    ].join(" ");

    private static readonly LIST_NEIGHBORS = [
        ':foreach n in=[/ip neighbor find where discovered-by~"lldp"] do={',
        ":local g [/ip neighbor get $n];",
        ':put ([:tostr ($g->"interface")] . "|" . ($g->"identity") . "|" . ($g->"interface-name"))',
        "}",
    ].join(" ");

    private static readonly BGP_LOG = '/log print where topics~"bgp" and !(message~"^connection ")';

    private static readonly CLOCK = ':put ([/system clock get date] . " " . [/system clock get time])';

    private static readonly COUNT_INVALID_SWITCH_RULES = `${RouterOsFirewall.SWITCH_RULES} print count-only where invalid`;

    private static readonly PLAIN_OUTPUT = "+ct300w";

    override readonly name = "routeros";

    override readonly os: OsSupport = {
        name: "MikroTik RouterOS",
        versions: "7",
        testedOn: "CCR2216-1G-12XS-2XQ (RouterOS 7.23), RB5009UG+S+ (RouterOS 7.24), and CHR (RouterOS 7.24)",
        checked: true,
    };

    override readonly extension = ".rsc";

    override readonly console = RouterOs.CONSOLE;

    override checks(device: Device): Finding[] {
        return [...RouterOsRouting.findings(device), ...RouterOsFirewall.largePools(device), ...RouterOsAnnouncements.findings(device)];
    }

    override experimental(device: Device): string[] {
        const urpf = Derive.sharedUrpf(Derive.holders(device), "ipv4");
        const tables = Object.keys(device.routing?.vrfs ?? {}).length + Object.keys(device.routing?.tables ?? {}).length;
        const strict =
            urpf.mode === "strict" && tables > 0
                ? urpf.setting.map(({ where }) => `${where}.urpf.ipv4 strict with VRFs or routing tables`)
                : [];
        const lags = Derive.rateLimited(device).filter(({ kind }) => kind === "lag");
        return [
            ...strict,
            ...lags.map(({ where }) => `${where}.rate_limit`),
            ...RouterOsFirewall.switchProtocolNumbers(device),
            ...RouterOsSwitchChips.experimental(device),
        ];
    }

    override unsupported(device: Device): string[] {
        const found: string[] = [];

        if (device.firewall?.malformed)
            found.push("firewall.malformed: RouterOS has no setting for it. Discard such packets with filter rules.");
        if (device.system?.cpu_protection)
            found.push(
                "system.cpu_protection: RouterOS has no setting for it. Limit the traffic to the router with firewall.filter.input rules."
            );
        if (device.firewall?.flood_limits?.length)
            found.push("firewall.flood_limits: At this time, Circuit builds it only for FortiOS. Remove flood_limits.");

        for (const [name] of RouterOsSyntax.entries(device.interfaces?.bridge)) {
            found.push(`interfaces.bridge.${name}: At this time, Circuit builds a bridge only for FortiOS. Remove the bridge.`);
        }
        for (const { name, kind } of Derive.interfaces(device))
            if (name === RouterOs.OWN_LOOPBACK)
                found.push(
                    `interfaces.${kind}.${name}: RouterOS has a loopback interface with this name. Write a different name${kind === "loopback" ? ", such as loopback" : ""}.`
                );
        if (device.switching?.arp_inspection)
            found.push(
                "switching.arp_inspection: RouterOS 7.24 does not have it, and its bridge and ports accept no arp-inspection. MikroTik adds it in 7.25, and that version was not tested. Remove arp_inspection."
            );
        if (device.switching?.reserved_vlans)
            found.push(
                "switching.reserved_vlans: RouterOS has no setting for it. It routes a port without reserved VLANs. Remove reserved_vlans."
            );
        found.push(...RouterOsPseudowire.unsupported(device));
        found.push(...RouterOsSwitchChips.unsupported(device));
        found.push(...RouterOsFirewall.protocolGaps(device));
        for (const [name] of RouterOsSyntax.entries(device.interfaces?.ipsec))
            found.push(
                `interfaces.ipsec.${name}: RouterOS 7.24 has no interface for it. On 7.25.2, Circuit exported /ip ipsec, and then the policy of the XFRM interface got all packets, also those of the management. Write a policy-based tunnel in firewall.ipsec.`
            );
        found.push(...RouterOsIpsec.unsupported(device));
        found.push(...RouterOsRemoteAccess.unsupported(device));
        const certificates = RouterOsSyntax.entries(device.system?.certificates);
        if (certificates.some(([, certificate]) => certificate.crl_url))
            for (const [name, certificate] of certificates)
                if (!certificate.private_key && !certificate.crl_url)
                    found.push(
                        `system.certificates.${name} without crl_url: A different CA has crl_url. RouterOS then rejects a certificate that points to the list of its CA, if RouterOS does not hold that list. Write crl_url here also.`
                    );
        found.push(...RouterOsFirewall.natGaps(device));
        found.push(...RouterOsVlanTags.unsupported(device));
        found.push(...RouterOsBridgeFilters.unsupported(device));
        found.push(...RouterOsVlanTranslation.unsupported(device));
        found.push(...RouterOsFec.unsupported(device));
        for (const [name, vlan] of RouterOsSyntax.entries(device.switching?.vlans))
            if (vlan.private_vlan?.type === "community")
                found.push(
                    `switching.vlans.${name}.private_vlan community: RouterOS keeps isolated ports apart, but it has no communities. Write type: "isolated", or remove private_vlan.`
                );

        for (const [name, port] of Derive.ports(device)) {
            if (port.speed && !RouterOsRender.medium(Catalog.spell(device.platform, device.model, name), port.speed)) {
                found.push(
                    `interfaces.ethernet.${name}.speed ${port.speed}: The port has no fixed speed with that name. Write a speed that the port has.`
                );
            }

            const thresholds = Object.values(port.storm_control ?? {}).filter((threshold) => threshold !== undefined);
            const percents = new Set(thresholds.map((threshold) => ("percent" in threshold ? threshold.percent : undefined)));

            if (port.mac_limit !== undefined) found.push(`interfaces.ethernet.${name}.mac_limit: ${RouterOs.NO_MAC_LIMIT}`);

            if (thresholds.some((threshold) => "pps" in threshold)) {
                found.push(`interfaces.ethernet.${name}.storm_control in pps: RouterOS accepts only percent. Write the limit in percent.`);
            } else if (percents.size > 1) {
                found.push(
                    `interfaces.ethernet.${name}.storm_control with different percentages: RouterOS has one percentage for all types of traffic. Write the same percent for each.`
                );
            }
        }

        for (const [name, port] of Derive.ports(device))
            if (port.hardware_offload !== undefined)
                found.push(`interfaces.ethernet.${name}.hardware_offload: Write it on a VLAN interface.`);
        for (const { name, kind, settings } of Derive.interfaces(device)) {
            if (settings.hardware_offload === undefined) continue;
            if (kind !== "vlan_interface") found.push(`interfaces.${kind}.${name}.hardware_offload: Write it on a VLAN interface.`);
            else if (settings.hardware_offload && !device.system?.hardware_offload)
                found.push(
                    `interfaces.vlan_interface.${name}.hardware_offload true: The key system.hardware_offload is off. Write system.hardware_offload: true, or remove this key.`
                );
        }

        const holders = Derive.holders(device);
        for (const { where, settings } of holders) {
            if (settings.urpf?.ipv6) found.push(`${where}.urpf.ipv6: RouterOS checks only IPv4 sources. Remove urpf.ipv6.`);
            if (Derive.routerAdvertisement(settings)?.dns_search_list)
                found.push(`${where}.ipv6_ra.dns_search_list: RouterOS does not announce search domains (DNSSL). Remove dns_search_list.`);
        }

        const urpf = Derive.sharedUrpf(holders, "ipv4");
        if (urpf.setting.length && !urpf.mode) {
            const missing = urpf.missing.length ? ` (missing on ${urpf.missing.join(", ")})` : "";
            for (const { where } of urpf.setting)
                found.push(
                    `${where}.urpf.ipv4: RouterOS has one mode for the full router. Write the same mode on each interface with an IPv4 address${missing}.`
                );
        }

        for (const [name, lag] of RouterOsSyntax.entries(device.interfaces?.lag)) {
            if (lag.mac_limit !== undefined) found.push(`interfaces.lag.${name}.mac_limit: ${RouterOs.NO_MAC_LIMIT}`);
            if (lag.ethertypes !== undefined)
                found.push(`interfaces.lag.${name}.ethertypes: This key was not tested on a LAG. Remove ethertypes.`);

            for (const field of ["storm_control", "stp"] as const) {
                if (lag[field] !== undefined)
                    found.push(`interfaces.lag.${name}.${field}: Circuit does not build this key on a LAG. Remove ${field}.`);
            }
        }

        found.push(...RouterOsRouting.vrfGaps(device));
        found.push(...RouterOsEvpn.unsupported(device));
        found.push(...RouterOsRsvpTe.unsupported(device));
        found.push(...RouterOsRouting.isisGaps(device), ...RouterOsRouting.ldpGaps(device), ...RouterOsRouting.ospfGaps(device));

        const bgp = device.routing?.bgp;

        if (bgp?.aggregates) found.push("routing.bgp.aggregates: RouterOS 7 has no BGP aggregate routes. Remove aggregates.");
        if (bgp?.confederation)
            found.push(
                "routing.bgp.confederation: To neighbors in the confederation, RouterOS 7.24 shows the identifier, not the member AS. RFC 5065 does not permit this. Remove confederation."
            );

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const settings = { ...group, ...neighbor };
            if (Derive.unicastFamilies(settings, neighbor.address).length > 1)
                found.push(`routing.bgp.neighbors.${name}.address_families: Write one of ipv4 and ipv6 for each session.`);
            const vpn = Derive.vpnFamilies(settings);
            const overIpv6 = Address.isValid(neighbor.address) && Address.family(neighbor.address) === "ipv6";
            if (vpn.includes("vpnv6") && !overIpv6)
                found.push(`routing.bgp.neighbors.${name}.address_families vpnv6: ${RouterOs.NO_VPNV6_OVER_IPV4}`);
            if (vpn.includes("vpnv4") && overIpv6)
                found.push(`routing.bgp.neighbors.${name}.address_families vpnv4: ${RouterOs.NO_VPNV4_OVER_IPV6}`);
            if (vpn.length && settings.max_prefixes !== undefined)
                found.push(
                    `routing.bgp.neighbors.${name}.max_prefixes with VPN routes: The limit of RouterOS counts only ipv4 and ipv6 routes. Remove max_prefixes.`
                );

            const internal = (neighbor.remote_as ?? group?.remote_as) === bgp?.asn;
            if ((neighbor.ttl_security ?? group?.ttl_security) && internal)
                found.push(
                    `routing.bgp.neighbors.${name}.ttl_security on an iBGP session: RouterOS checks the TTL only of eBGP sessions. Remove ttl_security.`
                );

            const limit = Derive.prefixLimit({ ...group, ...neighbor });
            if (limit?.restart_after !== undefined)
                found.push(
                    `routing.bgp.neighbors.${name}.max_prefixes.restart_after: RouterOS keeps the session closed until you clear it manually. Remove restart_after.`
                );
            if (limit?.warn_only)
                found.push(
                    `routing.bgp.neighbors.${name}.max_prefixes.warn_only: RouterOS always closes the session at its limit. Remove warn_only.`
                );
            if (neighbor.graceful_restart ?? group?.graceful_restart)
                found.push(
                    `routing.bgp.neighbors.${name}.graceful_restart: RouterOS 7.24 has it on each session with a restart time of 0, and no setting changes that. Thus, when the router restarts, its neighbors immediately remove its routes. Remove graceful_restart.`
                );
        }

        found.push(...RouterOsDhcp.poolGaps(device));
        found.push(...RouterOsPppoe.unsupported(device));
        found.push(...RouterOsDhcp.unsupported(device));

        const management = device.management;

        if (management?.console) found.push("management.console: The console uses the users of the device. Remove management.console.");
        if (device.connection.console && !Catalog.serialConsole(device.platform, device.model))
            found.push(`connection.console: The ${device.model} has no serial console. Remove connection.console.`);
        if (management?.interfaces)
            found.push("management.interfaces: At this time, Circuit builds it only for FortiOS. Remove management.interfaces.");
        if (management?.privilege_password)
            found.push("management.privilege_password: RouterOS has no privileged mode. Remove privilege_password.");
        if (management?.ftp?.vrf) found.push("management.ftp.vrf: RouterOS has FTP only in the main routing table. Remove vrf.");

        if (management?.ssh?.auth_timeout || management?.ssh?.auth_retries) {
            found.push("management.ssh.auth_timeout and auth_retries: Circuit does not write them on RouterOS. Remove them.");
        }

        const aaa = device.system?.aaa;
        if (aaa?.tacacs) found.push("system.aaa.tacacs: The logins of RouterOS use only RADIUS. Remove tacacs.");
        if (aaa?.accounting_events?.includes("command"))
            found.push(
                "system.aaa.accounting_events command: RouterOS sends only its logins to a server. Remove command from accounting_events."
            );

        found.push(...RouterOsMonitoring.unsupported(device));

        for (const route of device.routing?.static_routes ?? []) {
            if (route.bfd)
                found.push(
                    `routing.static_routes ${route.prefix} bfd: On 7.23, the check-gateway of a static route accepts only arp, none, or ping. Remove bfd.`
                );
        }

        const routes = new Map<string, number>();
        (device.routing?.static_routes ?? []).forEach((route, index) => {
            const nextHop = route.next_hop && Address.canonical(Address.host(route.next_hop));
            const gateway = [nextHop, route.interface].filter(Boolean).join("%");
            const key = [Address.canonical(route.prefix), route.vrf ?? route.routing_table ?? "main", gateway].join(" ");
            const first = routes.get(key);
            if (first === undefined) {
                routes.set(key, index);
                return;
            }

            found.push(
                `routing.static_routes[${index}] ${route.prefix}: It has the same table and gateway as routing.static_routes[${first}]. RouterOS identifies each route to one prefix only by its gateway. Remove one route, or give it a different next_hop.`
            );
        });

        found.push(...RouterOsShapes.unsupported(device));
        found.push(...RouterOsQueues.unsupported(device));
        found.push(...RouterOsSchedulers.unsupported(device));
        found.push(...RouterOsFirewall.markingGaps(device));
        found.push(
            ...Derive.unbuilt(device, [
                "eoip",
                "round-robin-lag",
                "link-check",
                "shaping",
                "port-shaping",
                "tcp-mss",
                "proxy-arp",
                "dhcp-client",
                "lag-mac",
                "wireguard-table",
                "upnp",
                "nat-state",
                "urpf",
                "vrf-imports",
                "rate-limit",
                "rate-limit-per-prefix",
                "marking",
                "marking-class",
                "queues",
                "qos-trust",
                "ospf-ranges",
                "ospf-priority",
                "ospf-unicast-links",
                "ospf-range-cost",
                "ospf-virtual-links",
                "ospf-traffic-engineering",
            ])
        );

        found.push(
            ...Derive.untested(device, [
                "bfd-timers",
                "multihop-bfd",
                "static-route-bfd",
                "mac-limit",
                "ethertype-filter",
                "port-binding",
                "routing-tables",
            ])
        );

        return found;
    }

    override render(device: Device): string {
        return RouterOsRender.of(device);
    }

    override switchRules(device: Device): SwitchRules {
        const rules = RouterOsFirewall.switchRules(device);
        const ranges = new Set(rules.flatMap(({ srcPort, dstPort }) => [srcPort, dstPort]).filter((port) => port?.includes("-")));
        const filters = RouterOsFirewall.ethertypeFilters(device).reduce((count, { ethertypes }) => count + ethertypes.length + 1, 0);

        return { count: rules.length + filters, ranges: ranges.size };
    }

    override async read(device: Device, _network: readonly Device[] = [], options: ReadOptions = {}): Promise<string> {
        const session = await RouterOs.open(device, options);

        try {
            await RouterOs.checkVersion(session, device);

            const config = await RouterOsExport.read(session, device);
            const users = await session.run("/user export");
            const certificates = (await session.run(RouterOs.LIST_CERTIFICATES)).trim();
            const keys = (await session.run(RouterOs.LIST_SSH_KEYS)).trim();

            const listed = certificates.split("\n").every((line) => line.trim().startsWith("add fingerprint="));
            if (certificates && !listed) {
                throw new Error(
                    `${device.name}: Circuit could not read the certificate list: ${certificates.slice(0, RouterOs.QUOTE_UNEXPECTED_CHARS)}`
                );
            }

            const userMenu = RouterOsUsers.notExported(users.slice(users.indexOf("\n/")).trim(), config);
            const certificateMenu = certificates ? `/certificate\n${certificates}` : "";
            const keyLines = keys.split("\n").filter((line) => line.trim().startsWith("add fingerprint="));
            const keyMenu = keyLines.length ? `/user ssh-keys\n${keyLines.join("\n")}` : "";
            const ports = Catalog.virtual(device.platform, device.model) ? await RouterOs.ports(session) : "";
            const text = [config.trim(), userMenu, keyMenu, certificateMenu, ports].filter(Boolean).join("\n");
            return `${RouterOs.withoutTimestamp(text)}\n`;
        } finally {
            session.end();
        }
    }

    override plan(desired: string, current: string, options: ApplyOptions): Plan {
        return RouterOsPlan.of(desired, current, options);
    }

    override async apply(device: Device, _network: readonly Device[], changes: Plan, options: ApplyOptions): Promise<void> {
        const session = await RouterOs.open(device, options);
        await RouterOs.checkVersion(session, device);

        const commands = changes.steps.flatMap((step) => step.send.map((command) => ({ title: step.title, command })));

        for (const { title, command } of commands) {
            if (command.startsWith(RouterOsPlan.INSTALL_CERTIFICATE)) continue;

            const reason = await RouterOsGuard.refusal(session, Secrets.substitute(command));
            if (reason) {
                session.end();
                throw new Error(`${title}: The device cannot parse ${command.slice(0, RouterOs.QUOTE_CHARS)}\n    ${reason}`);
            }
        }

        const unknown = await RouterOsGuard.unknownSwitchRuleProtocol(session, commands);
        if (unknown) {
            session.end();
            throw new Error(`${unknown}. Circuit sent no commands.`);
        }

        const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, RouterOs.BACKUP_STAMP_CHARS);
        const backup = `pre-apply-${stamp}`;

        const armRollback = [
            `/system scheduler add name="${RouterOsGuard.ROLLBACK_SCHEDULER}"`,
            `interval=${options.rollback}m`,
            `on-event="/system backup load name=${backup} password=\\"\\""`,
            "policy=read,write,policy,test,reboot,ftp",
        ].join(" ");

        try {
            console.log(`  Circuit saves ${backup} and arms a rollback of ${options.rollback} minutes`);

            await session.run(`/system backup save name=${backup} dont-encrypt=yes`, RouterOs.CHANGE_TIMEOUT_MS);
            await session.run(`/system scheduler remove [find name="${RouterOsGuard.ROLLBACK_SCHEDULER}"]`);
            await session.run(armRollback);

            for (const { title, command } of commands) {
                if (command.startsWith(RouterOsPlan.INSTALL_CERTIFICATE)) {
                    const certificateName = command.slice(RouterOsPlan.INSTALL_CERTIFICATE.length).trim();
                    await RouterOs.installCertificate(session, device, certificateName);
                    continue;
                }

                const answer = (await session.run(Secrets.substitute(command), RouterOs.CHANGE_TIMEOUT_MS)).trim();
                if (answer) {
                    const quoted = command.slice(0, RouterOs.QUOTE_REFUSED_COMMAND_CHARS);
                    throw new Error(
                        `${title}: ${quoted}\n    The device answered: ${answer.slice(0, RouterOs.QUOTE_REFUSED_ANSWER_CHARS)}`
                    );
                }
            }
        } catch (error) {
            console.log(`  ERROR: ${(error as Error).message}`);
            console.log(`  Circuit immediately loads ${backup}. If this command does not get to the device, the rollback loads it`);

            const loaded = Date.now();
            await session.run(`/system backup load name=${backup} password=""`, RouterOs.RESTORE_TIMEOUT_MS).catch(() => undefined);
            session.end();

            console.log(`  Circuit waits until ${device.name} runs ${backup}`);
            const removed = await RouterOsGuard.removeRestored(() => RouterOs.open(device, options), backup, loaded, options.rollback);
            throw new Error(`The apply stopped, and the device loaded ${backup}. ${removed}`, { cause: error });
        }

        const proof = await session.fresh().catch(() => undefined);
        if (!proof)
            throw new Error(`Circuit could not log in again. The device restores ${backup} in ${options.rollback} minutes or less.`);

        await proof.run(`/system scheduler remove [find name="${RouterOsGuard.ROLLBACK_SCHEDULER}"]`);
        await proof.run(RouterOsGuard.REMOVE_BACKUPS);
        proof.end();
        console.log("  Circuit logged in again and disarmed the rollback");
    }

    override readOnly(command: string): boolean {
        return RouterOsReads.only(command);
    }

    override async session(device: Device, options: ReadOptions = {}): Promise<ReadSession> {
        const session = options.console
            ? await RouterOs.consoleSession(device, ConsoleShell.SETTLE)
            : RouterOs.sshSession(await RouterOs.login(device, RouterOs.PLAIN_OUTPUT), device);

        return { run: (command, timeout) => session.run(command, timeout), close: () => session.end() };
    }

    override learn(login: Login): Promise<LearnedModel> {
        return RouterOsLearn.from({ ...login, user: `${login.user}${RouterOs.PLAIN_OUTPUT}` });
    }

    override async bgpSessions(device: Device, session: ReadSession): Promise<BgpSession[]> {
        const output = await session.run(RouterOs.LIST_BGP_SESSIONS, RouterOs.LIST_TIMEOUT_MS);
        const lines = output
            .split(/\r?\n/)
            .filter((line) => line.includes("|"))
            .map((line) => line.trim().split("|"));
        const live = lines.filter(([first]) => first !== "disabled");
        const disabled = lines
            .filter(([first]) => first === "disabled")
            .map(([, name, address]) => ({ name, address: address?.split("/")[0] }));

        return Object.entries(device.routing?.bgp?.neighbors ?? {}).map(([name, neighbor]): BgpSession => {
            const found =
                live.find(([, remote]) => remote === RouterOs.sessionAddress(device, neighbor)) ??
                live.find(([sessionName]) => sessionName === name || sessionName?.replace(/-\d+$/, "") === name);

            if (!found) {
                const off = disabled.some((connection) => connection.address === neighbor.address || connection.name === name);
                return {
                    neighbor: name,
                    remote: "-",
                    established: false,
                    prefixes: "-",
                    uptime: "no session",
                    ...(off ? { reason: "admin down" } : {}),
                };
            }

            const [, remote, established, prefixes, uptime, limitExceeded, max, stopped] = found;
            const up = established === "true";
            const limited = limitExceeded === "true";

            return {
                neighbor: name,
                remote: remote || "-",
                established: up,
                prefixes: prefixes || "-",
                uptime: uptime || "-",
                ...(up ? {} : { reason: limited ? "limit exceeded" : "connecting" }),
                ...(limited
                    ? {
                          limit: {
                              ...(max && /^\d+$/.test(max) ? { max: Number(max) } : {}),
                              ...(stopped ? { stopped, stoppedAt: RouterOs.logTime(stopped) } : {}),
                          },
                      }
                    : {}),
            };
        });
    }

    private static sessionAddress(device: Device, neighbor: BgpNeighbor): string {
        const group = neighbor.neighbor_group ? device.routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
        const vrf = neighbor.vrf ?? group?.vrf;
        return vrf ? `${neighbor.address}@${vrf}` : neighbor.address;
    }

    override async bgpClearLimit(session: ReadSession, sessions: readonly BgpSession[]): Promise<void> {
        for (const bgp of sessions) {
            const answer = (await session.run(RouterOs.clearLimit(bgp.remote))).trim();
            if (answer) throw new Error(`Circuit could not clear ${bgp.neighbor}: ${answer.slice(0, RouterOs.QUOTE_CHARS)}`);
        }
    }

    private static clearLimit(address: string): string {
        return `/routing bgp session clear [find remote.address=${address} and limit-exceeded] flag=limit-exceeded`;
    }

    override async bgpLog(session: ReadSession, minutes: number): Promise<BgpLogLine[]> {
        const now = (await session.run(RouterOs.CLOCK)).trim();
        const nowTime = RouterOs.logTime(now);
        if (Number.isNaN(nowTime))
            throw new Error(`Circuit could not read the clock of the device: ${now.slice(0, RouterOs.QUOTE_UNEXPECTED_CHARS)}`);

        const since = nowTime - minutes * RouterOs.MINUTE_MS;
        const log = await session.run(RouterOs.BGP_LOG, RouterOs.LIST_TIMEOUT_MS);

        return log
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .flatMap((line) => {
                const [date, time, ...rest] = line.split(" ");
                const at = `${date} ${time}`;
                return RouterOs.logTime(at) >= since ? [{ at, message: rest.join(" ") }] : [];
            });
    }

    override async health(device: Device, plan: Plan, options: HealthOptions = {}): Promise<HealthCheck> {
        const switchRules = plan.steps.some((step) => step.send.some((command) => command.startsWith(RouterOsFirewall.SWITCH_RULES)));
        const limits = options.bgp ?? BgpWait.AFTER_APPLY;

        const establishedBefore = await BgpHealth.established(this, device, options);
        const announcedBefore = establishedBefore.length ? await this.announcedNow(device, options) : [];

        return {
            run: async () => {
                if (!switchRules && !establishedBefore.length) {
                    console.log(
                        "  Circuit has no check to run. The plan changed no switch rule, and no BGP session was established before it"
                    );
                    return [];
                }

                const session = await this.session(device, options);

                try {
                    const switchProblems = switchRules ? await RouterOs.invalidSwitchRules(session, device) : [];
                    const bgpProblems = await BgpHealth.back(this, device, session, establishedBefore, limits);
                    const announceProblems = await RouterOs.announcedBack(device, session, announcedBefore, limits);
                    return [...switchProblems, ...bgpProblems, ...announceProblems];
                } finally {
                    session.close();
                }
            },
        };
    }

    override async neighbors(device: Device, network: readonly Device[], options: ReadOptions = {}): Promise<Neighbor[]> {
        const session = await this.session(device, options);

        try {
            const output = await session.run(RouterOs.LIST_NEIGHBORS, RouterOs.LIST_TIMEOUT_MS);

            return output
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line.includes("|"))
                .map((line) => RouterOs.neighbor(device, network, line));
        } finally {
            session.close();
        }
    }

    private static neighbor(device: Device, network: readonly Device[], line: string): Neighbor {
        const [interfaces = "", system = "", ...rest] = line.split("|");
        const reported = rest.join("|");
        const own = interfaces.split(";")[0] ?? "";
        const port = Catalog.devicePorts(device).find((name) => Catalog.spell(device.platform, device.model, name) === own);

        return { port: port ?? own, system, remote_port: RouterOs.farPort(network, system, reported) };
    }

    private static farPort(network: readonly Device[], system: string, reported: string): string {
        const far = network.find((candidate) => system === candidate.name || system.startsWith(`${candidate.name}.`));
        const described = (far ? Derive.ports(far) : []).filter(([, port]) => port.description === reported).map(([name]) => name);

        return described.length === 1 ? described[0]! : reported;
    }

    private async announcedNow(device: Device, options: ReadOptions): Promise<string[]> {
        if (!Derive.announcements(device).length) return [];

        const session = await this.session(device, options);

        try {
            return await RouterOs.announced(device, session);
        } finally {
            session.close();
        }
    }

    private static async announced(device: Device, session: ReadSession): Promise<string[]> {
        const bgp = device.routing?.bgp;
        const announcements = Derive.announcements(device);
        if (!announcements.length) return [];
        const wanted = announcements.map(({ neighbor, prefix }) => `${neighbor} ${prefix}`);

        const sessions = (await session.run(RouterOs.LIST_BGP_SESSIONS, RouterOs.LIST_TIMEOUT_MS))
            .split(/\r?\n/)
            .map((line) => line.trim().split("|"))
            .filter((fields) => fields.length > 1 && fields[0] !== "disabled");
        const neighbors = Object.entries(bgp?.neighbors ?? {});
        const neighborOf = (sessionName: string) => {
            const remote = sessions.find(([name]) => name === sessionName)?.[1];
            const byAddress = neighbors.find(([, neighbor]) => RouterOs.sessionAddress(device, neighbor) === remote);
            const byName = neighbors.find(([name]) => name === sessionName.replace(/-\d+$/, ""));
            return (byAddress ?? byName)?.[0];
        };

        const prefixes = [...new Set(announcements.map(({ prefix }) => prefix))];
        const output = await session.run(RouterOs.listAdvertisements(prefixes), RouterOs.LIST_TIMEOUT_MS);
        return output
            .split(/\r?\n/)
            .map((line) => line.trim().split("|"))
            .flatMap(([marker, peer, prefix]) => {
                const neighbor = marker === "ADV" && peer ? neighborOf(peer) : undefined;
                const pair = neighbor && prefix ? `${neighbor} ${Address.canonical(prefix)}` : undefined;
                return pair && wanted.includes(pair) ? [pair] : [];
            })
            .sort();
    }

    private static listAdvertisements(prefixes: readonly string[]): string {
        const where = prefixes.map((prefix) => `dst=${prefix}`).join(" or ");
        return `:foreach a in=[/routing bgp advertisements print as-value where ${where}] do={ :put ("ADV|" . ($a->"peer") . "|" . ($a->"dst")) }`;
    }

    private static async announcedBack(
        device: Device,
        session: ReadSession,
        before: readonly string[],
        limits: WaitLimits
    ): Promise<string[]> {
        if (!before.length) return [];

        await sleep(Math.min(RouterOs.ANNOUNCE_SETTLE_MS, limits.every * BgpWait.SECOND_MS));
        const missing = (now: string[]) => before.filter((pair) => !now.includes(pair));
        const after = await BgpWait.until(
            () => RouterOs.announced(device, session),
            (now) => !missing(now).length,
            limits,
            (now) => console.log(`  BGP: ${missing(now).length} announcement(s) did not come back. The next check is in ${limits.every} s`)
        );

        const gone = missing(after);
        if (!gone.length) {
            console.log("  BGP: each session makes the announcements of its config again");
            return [];
        }

        return gone.map((pair) => {
            const [neighbor, prefix] = pair.split(" ");
            return `BGP session ${neighbor} announced ${prefix} before the apply, but not ${limits.seconds} s after it. The config tells the session to announce the prefix. A RouterOS session announces only the routes of its routing table. Thus that table must have a route for ${prefix}, and a session with a new table must restart. To see the announcements, run: circuit exec ${device.name} '/routing bgp advertisements print'`;
        });
    }

    private static async invalidSwitchRules(session: ReadSession, device: Device): Promise<string[]> {
        const answer = (await session.run(RouterOs.COUNT_INVALID_SWITCH_RULES)).trim();
        if (!/^\d+$/.test(answer)) return [`Circuit could not count the invalid switch rules: ${answer.slice(0, RouterOs.QUOTE_CHARS)}`];

        const invalid = Number(answer);
        if (!invalid) {
            console.log("  Switch rules: all are valid");
            return [];
        }

        return [
            `${invalid} switch rule(s) are invalid, because the switch chip cannot hold them. All rules after the first invalid rule are also invalid, and they have no effect. Use fewer different port ranges in the ACLs of this device. Then apply again. To see the invalid rules, run: circuit exec ${device.name} '${RouterOsFirewall.SWITCH_RULES} print where invalid'`,
        ];
    }

    private static async login(device: Device, flags = ""): Promise<Client> {
        const { port, user, password, keys } = Secrets.loginOf(device);

        return Ssh.connect({
            host: Ssh.hostOf(device),
            port,
            user: `${user}${flags}`,
            password,
            keys,
        });
    }

    private static sshSession(client: Client, device: Device): Session {
        return {
            run: (command, timeout) => Ssh.exec(client, command, timeout),
            upload: (path, content) => Ssh.upload(client, path, content),
            download: (path) => Ssh.download(client, path),
            fresh: async () => {
                client.end();
                return RouterOs.sshSession(await Ssh.retrying(() => RouterOs.login(device)), device);
            },
            end: () => client.end(),
        };
    }

    private static async consoleSession(device: Device, settle = 0): Promise<Session> {
        const { console, user, password } = SerialConsole.of(device);
        const opened = await SerialConsole.open(console);

        try {
            await SerialConsole.login(opened.channel, RouterOs.CONSOLE, user, password, console.password_only);
        } catch (error) {
            void opened.close();
            throw error;
        }

        const shell = new ConsoleShell(opened.channel, RouterOs.CONSOLE, settle);

        const session: Session = {
            run: (command, timeout) => shell.run(command, timeout),
            fresh: async () => {
                await SerialConsole.login(opened.channel, RouterOs.CONSOLE, user, password, console.password_only);
                return session;
            },
            end: () => {
                shell.logout();
                void opened.close();
            },
        };

        return session;
    }

    private static async open(device: Device, options: ReadOptions = {}): Promise<Session> {
        return options.console ? RouterOs.consoleSession(device) : RouterOs.sshSession(await RouterOs.login(device), device);
    }

    private static async ports(session: Session): Promise<string> {
        const listed = await session.run(RouterOs.LIST_PORTS, RouterOs.LIST_TIMEOUT_MS);
        return listed
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("# port "))
            .join("\n");
    }

    private static async checkVersion(session: Session, device: Device): Promise<void> {
        const version = (await session.run(":put [/system resource get version]")).trim();
        const major = Number(version.split(".")[0]);

        if (major !== RouterOs.SUPPORTED_MAJOR) {
            throw new Error(`${device.name} runs RouterOS ${version}. This adapter renders for version ${RouterOs.SUPPORTED_MAJOR}.`);
        }
    }

    private static logTime(stamp: string): number {
        return Date.parse(stamp.replace(" ", "T"));
    }

    private static withoutTimestamp(text: string): string {
        return text.replace(/\r/g, "").replace(RouterOs.EXPORT_TIMESTAMP, "# by RouterOS");
    }

    private static async installCertificate(session: Session, device: Device, name: string): Promise<void> {
        const certificate = device.system?.certificates?.[name];
        if (!certificate) throw new Error(`Certificate ${name} is not in system.certificates. Add it.`);
        if (!session.upload)
            throw new Error(
                `Circuit installs certificate ${name} from a file, and only SSH can write a file. To install it, apply without --console.`
            );

        await session.upload(`${name}.crt`, Utils.projectFile(certificate.certificate_file));
        await session.run(`/certificate import file-name=${name}.crt name=${name} passphrase=""`);

        if (certificate.private_key) {
            const value = Secrets.reveal(certificate.private_key);
            const privateKey = value.includes("-----BEGIN") ? `${value}\n` : Buffer.from(value, "base64").toString("utf8");

            await session.upload(`${name}.key`, privateKey);
            await session.run(`/certificate import file-name=${name}.key name=${name} passphrase=""`);
            await session.run(
                `:local waited 0; :while (![/certificate get [find name="${name}"] private-key] && $waited < ${RouterOs.KEY_JOIN_SECONDS}) do={ :delay 1s; :set waited ($waited + 1) }; :delay ${RouterOs.CERTIFICATE_SETTLE_SECONDS}s`
            );
        }

        await session.run(`/file remove [find name="${name}.crt" or name="${name}.key"]`);
    }
}
