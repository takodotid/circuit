import { Address } from "../../core/address";
import type { AclRule, Device, EvpnVxlan, FilterRule, Gre, Lag, PoolNatRule, RadiusServer, VlanInterface, Vxlan } from "../../model";
import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import { FortiOsDos } from "./dos";
import { FortiOsFirewall } from "./firewall";
import { FortiOsIpsec } from "./ipsec";
import { FortiOsNames } from "./names";
import { FortiOsMonitoring } from "./monitoring";
import { FortiOsNat64 } from "./nat64";
import { FortiOsNp6 } from "./np6";
import { FortiOsPppoe } from "./pppoe";
import { FortiOsQos } from "./qos";
import { FortiOsRemoteAccess } from "./remote-access";
import { FortiOsRender } from "./render";
import { FortiOsRouting } from "./routing";
import { FortiOsShaping } from "./shaping";
import { FortiOsTcpMss } from "./tcp-mss";
import { FortiOsVdoms } from "./vdoms";

type ListedMatch = {
    src?: unknown;
    dst?: unknown;
    in_interface?: unknown;
    out_interface?: unknown;
    in_interface_set?: string;
    out_interface_set?: string;
};

export class FortiOsUnsupported {
    private static readonly NAME_LENGTH = { interface: 15, object: 79 } as const;

    private static readonly RESERVED_INTERFACES = new Set(["any", "modem", "ssl.root"]);

    private static readonly ROUTED_PORTS = "FortiOS routes all ports, and does not switch. Remove it.";
    private static readonly POLICY_OFFLOAD =
        "FortiOS offloads traffic for each policy, and not for each interface. Remove hardware_offload.";
    private static readonly PREFIX_AND_SET = "One side has a prefix and an address set. Write only one of the two.";

    static of(device: Device): string[] {
        const found: string[] = [];

        found.push(...FortiOsUnsupported.systemGaps(device));
        found.push(...FortiOsUnsupported.managementGaps(device));
        found.push(...FortiOsUnsupported.interfaceGaps(device));
        const { tpid, innerVlans } = Derive.stackedTags(device);
        for (const where of [...tpid, ...innerVlans]) found.push(`${where}: Circuit builds this only on RouterOS at this time. Remove it.`);
        found.push(...FortiOsIpsec.gaps(device));
        found.push(...FortiOsPppoe.gaps(device));
        found.push(...FortiOsRemoteAccess.gaps(device));
        found.push(...FortiOsRender.sourceCheck(device).gaps);
        found.push(...FortiOsUnsupported.staticGaps(device));
        found.push(...FortiOsRouting.gaps(device));
        found.push(...FortiOsUnsupported.firewallGaps(device));
        for (const { where, match } of Derive.protocolMatches(device)) {
            if (match.protocol === 0) found.push(`${where}.if.protocol 0: A FortiOS service reads 0 as all protocols. Remove protocol.`);
            if (match.protocol === Derive.LAST_PROTOCOL)
                found.push(`${where}.if.protocol ${Derive.LAST_PROTOCOL}: A FortiOS service accepts only 0 to 254. Remove protocol.`);
        }
        found.push(...FortiOsTcpMss.gaps(device));
        found.push(...FortiOsNat64.gaps(device));
        found.push(...FortiOsNp6.gaps(device));
        found.push(...FortiOsDos.gaps(device));
        found.push(...FortiOsUnsupported.serviceGaps(device));

        for (const field of ["stp", "dhcp_snooping", "arp_inspection", "ra_guard"] as const)
            if (device.switching?.[field]) found.push(`switching.${field}: ${FortiOsUnsupported.ROUTED_PORTS}`);
        if (device.switching?.reserved_vlans)
            found.push("switching.reserved_vlans: FortiOS has no reserved VLANs for its routed ports. Remove it.");
        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {}))
            if (vlan?.private_vlan) found.push(`switching.vlans.${name}.private_vlan: ${FortiOsUnsupported.ROUTED_PORTS}`);
        found.push(...FortiOsUnsupported.transparentGaps(device));
        found.push(...FortiOsVdoms.gaps(device));

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            if (iface?.mac)
                found.push(`interfaces.vlan_interface.${name}.mac: Circuit sets this only on RouterOS at this time. Remove mac.`);
        }
        const vrfs = device.routing?.vrfs ?? {};
        if (Object.keys(vrfs).length > FortiOsRender.VRFS)
            found.push(`routing.vrfs: FortiOS accepts a maximum of ${FortiOsRender.VRFS} VRFs. Remove the others.`);

        for (const [name, vrf] of Object.entries(vrfs)) {
            if (vrf?.description)
                found.push(
                    `routing.vrfs.${name}.description: On FortiOS, a VRF has only a number, and no description. Remove description.`
                );
        }
        if (device.routing?.mpls) found.push("routing.mpls: FortiOS has no MPLS. Remove mpls.");
        for (const where of Derive.l3vpn(device)) found.push(`${where}, L3VPN: FortiOS has no MPLS. Remove it.`);
        for (const where of Derive.evpn(device))
            found.push(`${where}, EVPN: FortiOS 6.2 has no EVPN. FortiOS 7.4 adds EVPN with VXLAN. Remove it.`);
        for (const where of Derive.vpls(device)) found.push(`${where}, a VPLS: FortiOS has no MPLS. Remove it.`);
        for (const { where } of Derive.serviceVrfs(device))
            if (!/^(management|monitoring\.snmp)\./.test(where))
                found.push(`${where}: FortiOS 6.2 has no VRF setting for this. FortiOS 7.6.1 adds vrf-select. Remove vrf.`);
        if (device.monitoring?.snmp?.vrf && device.monitoring.snmp.traps)
            found.push(
                "monitoring.snmp.traps with monitoring.snmp.vrf: FortiOS 6.2 has a source address for traps, but no VRF setting. Remove one of the two."
            );

        found.push(...Derive.untested(device, ["bfd-timers", "static-route-bfd", "multihop-bfd", "management-vdom", "routing-tables"]));
        found.push(
            ...Derive.unbuilt(device, [
                "tcp-mss",
                "vrf-imports",
                "proxy-arp",
                "urpf",
                "rate-limit",
                "rate-limit-per-prefix",
                "marking",
                "marking-class",
                "queues",
                "qos-trust",
                "ospf-ranges",
                "ospf-range-cost",
                "ospf-priority",
                "ospf-unicast-links",
                "ospf-virtual-links",
            ])
        );
        found.push(...FortiOsShaping.gaps(device));
        found.push(...FortiOsQos.gaps(device));
        (device.qos?.marking ?? []).forEach((rule, index) => {
            const where = `qos.marking[${index}]`;
            found.push(...FortiOsUnsupported.listGaps(where, rule.if));
            if ((rule.if?.src && rule.if.src_address_set) || (rule.if?.dst && rule.if.dst_address_set))
                found.push(`${where}.if: ${FortiOsUnsupported.PREFIX_AND_SET}`);
        });

        return found;
    }

    private static transparentGaps(device: Device): string[] {
        if (!FortiOsNames.isTransparent(device)) return [];

        const found: string[] = [];
        const where = "in transparent mode, which a bridge must have";
        const management = FortiOsNames.transparentManagement(device);

        if (device.connection.host && device.connection.host !== (management && Address.host(management.address)))
            found.push(
                `connection.host, ${where}: The device replies only on its management address, one IPv4 address that is not on a bridge. Write that address.`
            );

        const holders = [
            ...Derive.ports(device).map(([name, port]) => [`interfaces.ethernet.${name}`, name, port.addresses] as const),
            ...FortiOsNames.interfacesOf(device).map(
                ({ name, kind, settings }) => [`interfaces.${kind}.${name}`, name, settings.addresses] as const
            ),
        ];

        for (const [path, name, addresses] of holders) {
            const extra = (addresses ?? []).filter(
                (entry) => !(typeof entry === "string" && name === management?.name && entry === management.address)
            );
            if (extra.length)
                found.push(
                    `${path}.addresses, ${where}: The device has only one address, an IPv4 management address that is not on a bridge. Remove the other addresses.`
                );
        }

        const routing = device.routing;
        if (routing?.bgp || routing?.ospf) found.push(`routing, ${where}: The device has only static routes. Remove bgp and ospf.`);
        if (routing?.bfd) found.push(`routing.bfd, ${where}: We tested BFD only in NAT mode. Remove bfd.`);

        for (const [index, route] of (routing?.static_routes ?? []).entries()) {
            const at = `routing.static_routes[${index}]`;
            if (!management)
                found.push(
                    `${at}, ${where}: A route must have a management address on the device. Write an IPv4 address on an interface that is not in a bridge.`
                );
            if (!route.next_hop || Address.family(route.next_hop) !== "ipv4" || route.interface || route.blackhole || route.vrf)
                found.push(
                    `${at}, ${where}: A route can have only an IPv4 next hop, for the management address. Write only prefix and next_hop.`
                );
            if (route.bfd) found.push(`${at}.bfd, ${where}: We tested BFD only in NAT mode. Remove bfd.`);
        }

        if (device.firewall?.nat) found.push(`firewall.nat, ${where}: Circuit does not build this at this time. Remove nat.`);
        for (const group of ["dhcp_server", "dhcpv6_server"] as const)
            if (Object.keys(device.services?.[group] ?? {}).length)
                found.push(`services.${group}, ${where}: Circuit does not build this at this time. Remove it.`);

        if (!management) {
            const noAddress =
                "The device has no management address, and cannot reply. Write an IPv4 address on an interface that is not in a bridge.";
            const services = device.management ?? {};
            for (const service of ["ssh", "telnet", "http", "https", "api", "api_tls"] as const) {
                if (services[service]) found.push(`management.${service}, ${where}: ${noAddress}`);
            }
            if (device.monitoring?.snmp) found.push(`monitoring.snmp, ${where}: ${noAddress}`);
            if (services.native_protocol) found.push(`management.native_protocol, ${where}: ${noAddress}`);
        }

        return found;
    }

    private static systemGaps(device: Device): string[] {
        const found: string[] = [];
        const system = device.system ?? {};

        if (system.timezone && !FortiOsRender.zoneOf(system.timezone))
            found.push(
                `system.timezone ${system.timezone}: Circuit has no FortiOS zone number for this timezone. Write a different timezone.`
            );
        if (system.unsupported_transceivers)
            found.push("system.unsupported_transceivers: At this time, Circuit builds this only on EOS. Remove it.");
        if (system.release_channel) found.push("system.release_channel: FortiOS has no release channel. Remove it.");
        if (device.monitoring?.transceivers !== undefined)
            found.push("monitoring.transceivers: FortiOS always monitors its transceivers, and has no setting for this. Remove it.");
        if (system.ip_stack?.syn_cookies)
            found.push(
                "system.ip_stack.syn_cookies: FortiOS has no SYN cookies. It has a SYN proxy in each DoS policy. Use firewall.flood_limits."
            );

        const local = system.logging?.local;
        if (local?.files !== undefined || local?.lines_per_file !== undefined) {
            found.push(
                "system.logging.local.files and lines_per_file: The device keeps its logs in memory, and not in files. Remove the two keys."
            );
        }

        if ((device.monitoring?.syslog?.length ?? 0) > FortiOsMonitoring.COLLECTORS)
            found.push(`monitoring.syslog: FortiOS accepts a maximum of ${FortiOsMonitoring.COLLECTORS} collectors. Remove the others.`);

        const servers = system.dns?.servers ?? [];
        for (const family of ["ipv4", "ipv6"] as const) {
            if (servers.filter((server) => Address.family(server) === family).length > FortiOsRender.RESOLVERS.device) {
                found.push(
                    `system.dns.servers: FortiOS accepts a maximum of ${FortiOsRender.RESOLVERS.device} servers of each address family. Remove the others.`
                );
            }
        }

        return found;
    }

    private static managementGaps(device: Device): string[] {
        const found: string[] = [];
        const management = device.management ?? {};

        if (management.api || management.api_tls)
            found.push("management.api and api_tls: The API of FortiOS uses the port of management.https. Write management.https.");
        if (management.ftp) found.push("management.ftp: FortiOS has no FTP service. Remove ftp.");
        if (management.console) found.push("management.console: The console of FortiOS uses the users of the device. Remove console.");
        if (management.privilege_password) found.push("management.privilege_password: FortiOS has no privileged mode. Remove it.");
        if (management.native_protocol?.interfaces?.length)
            found.push(
                "management.native_protocol.interfaces: The access for FortiManager uses only IP. Use allow to set a limit on the sources."
            );
        if (management.native_protocol?.port)
            found.push("management.native_protocol.port: The access for FortiManager always uses port 541. Remove port.");
        if (management.ssh?.auth_retries)
            found.push(
                "management.ssh.auth_retries: FortiOS counts incorrect logins for each source, and not for each connection. Remove auth_retries."
            );

        for (const [name, user] of Object.entries(device.monitoring?.snmp?.users ?? {})) {
            if (user.auth === "sha256")
                found.push(`monitoring.snmp.users.${name}.auth sha256: FortiOS 6.2 has only SHA1 and MD5 for SNMP. Write one of these.`);
        }

        const ports = new Map<string, number | undefined>();
        (device.monitoring?.snmp?.traps ?? []).forEach((target, index) => {
            const sender = target.user ?? (target.community && Secrets.referenceOf(target.community));
            if (!sender) return;

            if (ports.has(sender) && ports.get(sender) !== target.port)
                found.push(
                    `monitoring.snmp.traps[${index}].port: On FortiOS, a community or a user has only one trap port, and a different receiver has a different port. Write the same port.`
                );
            ports.set(sender, target.port);
        });

        for (const [name, user] of Object.entries(device.system?.users ?? {})) {
            if ((user?.ssh_keys?.length ?? 0) > FortiOsRender.SSH_KEYS)
                found.push(
                    `system.users.${name}.ssh_keys: FortiOS accepts a maximum of ${FortiOsRender.SSH_KEYS} keys for a user. Remove the others.`
                );
        }

        found.push(...FortiOsUnsupported.aaaGaps(device));
        return found;
    }

    private static aaaGaps(device: Device): string[] {
        const found: string[] = [];
        const aaa = device.system?.aaa;
        if (!aaa) return found;

        const remote = FortiOsRender.AAA.remote;
        if (device.system?.users?.[remote])
            found.push(
                `system.users.${remote}, with system.aaa: Circuit uses this name for the users that a server accepts. Write a different name.`
            );

        const noAccounting = "FortiOS 6.2 sends no accounting for administrators. Remove it.";
        if (aaa.accounting_events) found.push(`system.aaa.accounting_events: ${noAccounting}`);

        const kind = aaa.tacacs ? "tacacs" : "radius";
        const servers: readonly RadiusServer[] = aaa.tacacs ?? aaa.radius ?? [];
        if (servers.length > FortiOsRender.AAA_SERVERS)
            found.push(`system.aaa.${kind}: FortiOS accepts a maximum of ${FortiOsRender.AAA_SERVERS} servers. Remove the others.`);

        const differ = (field: "source_address" | "auth_port") => new Set(servers.map((server) => server[field])).size > 1;
        if (differ("source_address"))
            found.push(
                `system.aaa.${kind} source_address: FortiOS sends to all servers from one address. Write the same address on each server.`
            );
        if (differ("auth_port"))
            found.push(`system.aaa.${kind} auth_port: FortiOS sends to all servers on one port. Write the same port on each server.`);

        servers.forEach((server, index) => {
            if (server.acct_port !== undefined) found.push(`system.aaa.${kind}[${index}].acct_port: ${noAccounting}`);
        });

        return found;
    }

    private static portNames(device: Device): Set<string> {
        return new Set(Catalog.ports(device.platform, device.model).map((port) => Catalog.spell(device.platform, device.model, port)));
    }

    private static interfaceGaps(device: Device): string[] {
        const found: string[] = [];
        const vlanInterfaces = new Set(
            Object.values(device.interfaces?.vlan_interface ?? {}).flatMap((iface) => (iface ? [iface.vlan] : []))
        );

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const speeds = Object.keys(FortiOsRender.speeds(device, name));
            if (port.speed && !speeds.length) found.push(`${where}.speed ${port.speed}: ${Catalog.UNKNOWN_SPEED}`);
            if (port.speed && speeds.length && !speeds.includes(port.speed))
                found.push(`${where}.speed ${port.speed}: This port does not have this speed. Write ${speeds.join(" or ")}.`);
            if (port.fec) found.push(`${where}.fec: Circuit does not build this on FortiOS at this time. Remove fec.`);

            for (const field of [
                "access_vlan",
                "native_vlan",
                "qinq_vlan",
                "vlan_translation",
                "stp",
                "storm_control",
                "dhcp_trusted",
                "ra_trusted",
            ] as const) {
                if (port[field] !== undefined) found.push(`${where}.${field}: ${FortiOsUnsupported.ROUTED_PORTS}`);
            }

            if (port.hardware_offload !== undefined) found.push(`${where}.hardware_offload: ${FortiOsUnsupported.POLICY_OFFLOAD}`);

            if (port.in_lag) {
                for (const field of ["addresses", "mtu", "vrrp", "vrf", "lldp", "trunk_vlans", "ipv6_ra", "ingress_acl"] as const) {
                    if (port[field] !== undefined)
                        found.push(`${where}.${field}: A port in a LAG uses the settings of the LAG. Write ${field} on the LAG.`);
                }
            }

            const acl = port.ingress_acl ? device.switching?.acls?.[port.ingress_acl] : undefined;
            if (acl) found.push(...FortiOsUnsupported.aclGaps(`switching.acls.${port.ingress_acl}`, acl));

            found.push(...FortiOsUnsupported.trunkGaps(where, name, port.trunk_vlans, vlanInterfaces, device));
            found.push(...FortiOsUnsupported.routedGaps(where, port, false));
        }

        const ports = FortiOsUnsupported.portNames(device);

        for (const { name, kind, settings: iface } of FortiOsNames.interfacesOf(device)) {
            const where = `interfaces.${kind}.${name}`;

            if (kind === "wireguard") {
                found.push(`${where}, a wireguard: FortiOS has no WireGuard. Use interfaces.ipsec.`);
                continue;
            }
            if (kind === "pseudowire") {
                found.push(`${where}, a pseudowire: FortiOS has no MPLS. Remove it.`);
                continue;
            }

            if (name.length > FortiOsUnsupported.NAME_LENGTH.interface)
                found.push(
                    `${where}: The name of an interface has a maximum of ${FortiOsUnsupported.NAME_LENGTH.interface} characters on FortiOS. Write a shorter name.`
                );
            if (ports.has(name) || FortiOsUnsupported.RESERVED_INTERFACES.has(name))
                found.push(`${where}: FortiOS uses this name for one of its interfaces. Write a different name.`);
            if (kind === "pppoe_client") continue;
            if (iface.hardware_offload !== undefined) found.push(`${where}.hardware_offload: ${FortiOsUnsupported.POLICY_OFFLOAD}`);

            if (kind === "lag") {
                const lag = iface as Lag;
                if (lag.id !== undefined)
                    found.push(`${where}.id: On FortiOS, the key of a LAG is its name, and a LAG has no number. Remove id.`);
                for (const field of [
                    "access_vlan",
                    "native_vlan",
                    "qinq_vlan",
                    "vlan_translation",
                    "stp",
                    "storm_control",
                    "dhcp_trusted",
                    "ra_trusted",
                ] as const) {
                    if (lag[field] !== undefined)
                        found.push(`${where}.${field}: FortiOS routes all LAGs, and does not switch. Remove ${field}.`);
                }

                found.push(...FortiOsUnsupported.trunkGaps(where, name, lag.trunk_vlans, vlanInterfaces, device));
            }

            if (kind === "vlan_interface") {
                const vlan = (iface as VlanInterface).vlan;
                if (!FortiOsRender.vlanParent(device, vlan))
                    found.push(
                        `${where}: Exactly one port or LAG must have VLAN ${vlan} in its trunk_vlans. Write the VLAN on only that port or LAG.`
                    );
            }

            if (kind === "loopback") {
                if (iface.mtu !== undefined) found.push(`${where}.mtu: A loopback on FortiOS has no MTU setting. Remove mtu.`);
                if (iface.vrrp?.length) found.push(`${where}.vrrp: A loopback on FortiOS has no VRRP. Remove vrrp.`);
            }

            if ((kind === "gre" || kind === "vxlan") && !(kind === "vxlan" && (iface as Vxlan | EvpnVxlan).evpn)) {
                const tunnel = iface as Gre | Vxlan;
                if (!FortiOsNames.holderOf(device, tunnel.local_address))
                    found.push(
                        `${where}.local_address: No interface has the address ${tunnel.local_address}. Write the address of an interface.`
                    );
                if (Address.family(tunnel.local_address) !== Address.family(tunnel.remote_address))
                    found.push(`${where}: The two ends of the tunnel must be of the same address family. Write addresses of one family.`);
                if (tunnel.vrrp?.length) found.push(`${where}.vrrp: A tunnel cannot have VRRP. Remove vrrp.`);
                if (tunnel.ipv6_ra) found.push(`${where}.ipv6_ra: Circuit does not build this on a tunnel. Remove ipv6_ra.`);
            }

            if (kind === "gre") {
                for (const entry of iface.addresses ?? []) {
                    if (typeof entry !== "string" && Address.family(Address.host(entry.address)) === "ipv6")
                        found.push(`${where}.addresses: FortiOS has no peer for an IPv6 address. Write only the address.`);
                }

                const ipv4 = (iface.addresses ?? []).filter(
                    (entry) => Address.family(Address.host(typeof entry === "string" ? entry : entry.address)) === "ipv4"
                );
                if (ipv4.some((entry) => typeof entry === "string"))
                    found.push(`${where}.addresses: An IPv4 address on a tunnel must have a peer. Write address and peer_address.`);
                if (ipv4.length > 1)
                    found.push(`${where}.addresses: FortiOS accepts only one IPv4 address on a tunnel. Remove the others.`);
            }

            found.push(...FortiOsUnsupported.routedGaps(where, iface, kind === "gre" || kind === "ipsec"));
        }

        const lldp = device.switching?.lldp;
        if (lldp && typeof lldp === "object") {
            for (const name of lldp.interfaces) {
                const kind = FortiOsNames.interfacesOf(device).find((entry) => entry.name === name)?.kind;
                if (kind && kind !== "lag")
                    found.push(`switching.lldp.interfaces ${name}, a ${kind}: On FortiOS, only a port or a LAG has LLDP. Remove it.`);
            }
        }

        return found;
    }

    private static trunkGaps(
        where: string,
        name: string,
        vlans: readonly string[] | undefined,
        withInterface: Set<string>,
        device: Device
    ): string[] {
        const found: string[] = [];

        for (const vlan of vlans ?? []) {
            if (!withInterface.has(vlan)) {
                found.push(
                    `${where}.trunk_vlans ${vlan}: This VLAN has no VLAN interface on this device, and FortiOS does not switch. Add the interface, or remove the VLAN.`
                );
            } else if (FortiOsRender.vlanParent(device, vlan) !== name) {
                found.push(`${where}.trunk_vlans ${vlan}: A different port or LAG also has this VLAN. Keep it on only one of them.`);
            }
        }

        return found;
    }

    private static routedGaps(
        where: string,
        settings: {
            addresses?: readonly (string | { address: string; peer_address: string })[];
            vrrp?: readonly { id: number; address: string }[];
        },
        tunnel: boolean
    ): string[] {
        const found: string[] = [];

        if (!tunnel && settings.addresses?.some((entry) => typeof entry !== "string"))
            found.push(`${where}.addresses with a peer: Only a tunnel can have a peer. Write only the address.`);

        for (const group of settings.vrrp ?? []) {
            if (Address.family(group.address) === "ipv6")
                found.push(`${where}.vrrp ${group.id}, IPv6: Circuit builds VRRP on FortiOS only for IPv4. Remove this group.`);
        }

        return found;
    }

    private static aclGaps(where: string, rules: readonly AclRule[]): string[] {
        const found: string[] = [];

        if (FortiOsFirewall.acceptsBeforeDrop(rules))
            found.push(`${where}, an accept before a drop: An ACL on FortiOS can only drop. Remove the accept, or use firewall.filter.`);

        rules.forEach((rule, index) => {
            if (rule.rate) found.push(`${where}[${index}].rate: An ACL on FortiOS has no rate limit. Remove rate.`);
            if (rule.if?.vlan) found.push(`${where}[${index}].if.vlan: The ACL of a port cannot match a VLAN on FortiOS. Remove vlan.`);
            found.push(...FortiOsUnsupported.listGaps(`${where}[${index}]`, rule.if));
        });

        return found;
    }

    private static listGaps(where: string, match: ListedMatch | undefined): string[] {
        const found: string[] = [];

        for (const field of ["src", "dst", "in_interface", "out_interface"] as const) {
            const value = match?.[field];
            if (Array.isArray(value) && value.length > 1)
                found.push(`${where}.if.${field}, a list: FortiOS accepts only one value here. Write a rule for each value.`);
        }
        for (const field of ["in_interface_set", "out_interface_set"] as const) {
            if (match?.[field] !== undefined)
                found.push(`${where}.if.${field}: Circuit must replace this set with its interfaces before the FortiOS adapter reads it.`);
        }

        return found;
    }

    private static staticGaps(device: Device): string[] {
        const found: string[] = [];
        const seen = new Set<string>();

        for (const route of device.routing?.static_routes ?? []) {
            const where = `routing.static_routes ${route.prefix}`;

            if (route.vrf && route.blackhole)
                found.push(
                    `${where}, a blackhole in a VRF: On FortiOS, the VRF of a route is the VRF of its interface, and a blackhole has no interface. Remove vrf.`
                );
            if (route.vrf && route.interface && FortiOsNames.settingsOf(device, route.interface)?.vrf !== route.vrf) {
                found.push(`${where}.interface: This interface is not in VRF ${route.vrf}. Write an interface of that VRF.`);
            }

            if (route.next_hop && !route.interface && !route.blackhole && !FortiOsNames.interfaceFor(device, route.next_hop, route.vrf)) {
                found.push(
                    `${where} next_hop ${route.next_hop}: No interface in the routing table of this route has a network that contains the next hop. Write a next hop on a network of an interface.`
                );
            }

            const key = [
                Address.split(route.prefix).addr,
                Address.split(route.prefix).len,
                route.next_hop,
                route.interface,
                route.blackhole,
                route.distance,
                route.vrf,
            ].join(" ");
            if (seen.has(key)) found.push(`${where}: The config has this route two times, and FortiOS rejects the second one. Remove one.`);
            seen.add(key);
        }

        return found;
    }

    private static poolGaps(where: string, rule: PoolNatRule): string[] {
        if (rule.port_allocation !== "dynamic")
            return [
                `${where}.port_allocation ${rule.port_allocation}: FortiOS 6.2 divides the ports 5117 to 65532 equally between the subscribers of a pool address. It does not use port_set_size, and it can give a subscriber a port of a different subscriber. Write dynamic, and the device logs each block.`,
            ];

        const { size, perSubscriber, timeout } = FortiOsFirewall.BLOCK_POOL;
        const found: string[] = [];
        const within = (value: number, range: { min: number; max: number }) => value >= range.min && value <= range.max;

        if (!within(rule.port_set_size, size))
            found.push(
                `${where}.port_set_size ${rule.port_set_size}: FortiOS accepts ${size.min} to ${size.max} ports in a block. Write a number in that range.`
            );
        if (!within(rule.port_sets_per_subscriber, perSubscriber))
            found.push(
                `${where}.port_sets_per_subscriber ${rule.port_sets_per_subscriber}: FortiOS accepts ${perSubscriber.min} to ${perSubscriber.max} blocks for a subscriber. Write a number in that range.`
            );
        if (rule.port_set_timeout !== undefined && !within(rule.port_set_timeout, timeout))
            found.push(
                `${where}.port_set_timeout ${rule.port_set_timeout}: FortiOS accepts ${timeout.min} to ${timeout.max} seconds. Write a number in that range.`
            );
        if (rule.if?.src_port !== undefined)
            found.push(`${where}.if.src_port with a pool: A pool translates all source ports. Remove src_port.`);
        return found;
    }

    private static firewallGaps(device: Device): string[] {
        const found: string[] = [];
        const fw = device.firewall;
        if (!fw) return found;

        if (fw.filter?.output)
            found.push("firewall.filter.output: FortiOS does not filter the traffic that the device sends. Remove output.");
        if (fw.untracked) found.push("firewall.untracked: FortiOS tracks all sessions. Remove untracked.");
        if (fw.interface_sets)
            found.push("firewall.interface_sets: Circuit must replace each set with its interfaces before the FortiOS adapter reads it.");

        for (const helper of fw.conntrack_helpers ?? []) {
            if (!FortiOsRender.HELPERS[helper])
                found.push(`firewall.conntrack_helpers ${helper}: FortiOS has no helper for this protocol. Remove it.`);
        }

        for (const chain of ["forward", "input"] as const) {
            (fw.filter?.[chain]?.rules ?? []).forEach((rule, index) =>
                found.push(...FortiOsUnsupported.ruleGaps(`firewall.filter.${chain}.rules[${index}]`, rule, chain, device))
            );
        }

        (fw.nat?.source ?? []).forEach((rule, index) => {
            const where = `firewall.nat.source[${index}]`;
            const match = rule.if;
            found.push(...FortiOsUnsupported.listGaps(where, match));

            const nat64 = rule.then === "nat64";
            const ipv6 =
                FortiOsFirewall.familiesOf(device, match).includes("ipv6") && (match?.family === "ipv6" || match?.src || match?.dst);
            if (ipv6 && !nat64) found.push(`${where}, IPv6: Central NAT on FortiOS translates only IPv4. Match only IPv4.`);

            if (rule.then === "dnat") found.push(`${where}.then dnat, in source NAT: Write this rule in firewall.nat.destination.`);
            if ("to_pool" in rule) {
                found.push(...FortiOsUnsupported.poolGaps(where, rule));
            } else if (rule.then === "snat") {
                if (Address.family(rule.to_address) === "ipv6")
                    found.push(`${where}.to_address, IPv6: Central NAT on FortiOS translates only IPv4. Write an IPv4 address.`);
                if (rule.to_port !== undefined && match?.src_port === undefined)
                    found.push(
                        `${where}.to_port without if.src_port: FortiOS changes a port only for a rule that matches a source port. Write if.src_port.`
                    );
            }
            if (match?.dst_port !== undefined && !nat64)
                found.push(`${where}.if.dst_port: Central NAT on FortiOS matches only the source port. Remove dst_port.`);
            if (Array.isArray(match?.src_port))
                found.push(`${where}.if.src_port: FortiOS accepts only one port or one range here. Write a rule for each.`);
            if ((match?.src && match.src_address_set) || (match?.dst && match.dst_address_set))
                found.push(`${where}.if: ${FortiOsUnsupported.PREFIX_AND_SET}`);
            if (match?.connection_state || match?.tcp_flags)
                found.push(`${where}.if.connection_state and tcp_flags: Central NAT on FortiOS cannot match these. Remove them.`);
        });

        (fw.nat?.destination ?? []).forEach((rule, index) => {
            const where = `firewall.nat.destination[${index}]`;
            const match = rule.if;
            found.push(...FortiOsUnsupported.listGaps(where, match));

            if (rule.then !== "dnat") {
                found.push(`${where}.then ${rule.then}, in destination NAT: Circuit builds only dnat here on FortiOS. Write dnat.`);
                return;
            }

            const dst = FortiOsNames.single(match?.dst);
            if (!dst || Address.split(dst.includes("/") ? dst : `${dst}/32`).len !== 32) {
                found.push(`${where}.if.dst: A virtual IP on FortiOS must have one IPv4 address. Write that address.`);
            }

            const src = FortiOsNames.single(match?.src);
            const sources = src ? [src] : match?.src_address_set ? Derive.addressSet(device, match.src_address_set) : [];
            if (Derive.isExternal(device, match?.src_address_set))
                found.push(
                    `${where}.if.src_address_set: Circuit does not have the addresses of this set, and a virtual IP accepts only addresses. Write the addresses.`
                );
            if (Address.family(rule.to_address) === "ipv6" || sources.some((source) => Address.family(Address.host(source)) === "ipv6"))
                found.push(`${where}, IPv6: Circuit builds a virtual IP on FortiOS only for IPv4. Write IPv4 addresses.`);
            if (match?.dst_port !== undefined && Array.isArray(match.dst_port))
                found.push(`${where}.if.dst_port: FortiOS accepts only one port or one range here. Write a rule for each.`);
            if (match?.dst_port !== undefined && match.protocol !== "tcp" && match.protocol !== "udp") {
                found.push(`${where}.if.protocol: A rule with a port must have the protocol tcp or udp. Write one of these.`);
            }

            if (match?.dst_port === undefined && (match?.protocol || rule.to_port)) {
                found.push(`${where}.if.dst_port: A virtual IP with a protocol or a to_port must have a destination port. Write dst_port.`);
            }

            if (match?.src && match.src_address_set) found.push(`${where}.if: ${FortiOsUnsupported.PREFIX_AND_SET}`);

            for (const field of ["dst_address_set", "src_port", "out_interface", "connection_state", "tcp_flags", "family"] as const) {
                if (match?.[field] !== undefined)
                    found.push(`${where}.if.${field}: Circuit does not write this in a virtual IP of FortiOS. Remove ${field}.`);
            }
        });

        for (const name of Object.keys(fw.address_sets ?? {})) {
            if (name.length > FortiOsUnsupported.NAME_LENGTH.object)
                found.push(
                    `firewall.address_sets.${name}: The name of a set has a maximum of ${FortiOsUnsupported.NAME_LENGTH.object} characters on FortiOS. Write a shorter name.`
                );
            if (name.startsWith("circuit-"))
                found.push(
                    `firewall.address_sets.${name}: Circuit gives names that start with circuit- to its sets for management. Write a different name.`
                );
        }

        return found;
    }

    private static ruleGaps(where: string, rule: FilterRule, chain: "forward" | "input", device: Device): string[] {
        const found: string[] = [];
        const match = rule.if;
        const state = match?.connection_state ?? [];

        if (state.some((one) => one === "invalid" || one === "untracked"))
            found.push(
                `${where}.if.connection_state ${state.join(", ")}: A rule on FortiOS matches only the first packet of a session. Remove connection_state.`
            );
        else if (state.length && rule.then !== "accept")
            found.push(
                `${where}.if.connection_state on a rule that does not accept: FortiOS always accepts the replies of a session. Remove connection_state.`
            );

        if (match?.tcp_flags) found.push(`${where}.if.tcp_flags: A policy on FortiOS cannot match TCP flags. Remove tcp_flags.`);
        if ((match?.src && match.src_address_set) || (match?.dst && match.dst_address_set))
            found.push(`${where}.if: ${FortiOsUnsupported.PREFIX_AND_SET}`);
        found.push(...FortiOsUnsupported.listGaps(where, match));
        if (FortiOsFirewall.isImplied(rule)) return found;

        const families = FortiOsFirewall.familiesOf(device, match);
        if (!families.length)
            found.push(`${where}: Its source and its destination do not have the same address family. Write addresses of one family.`);

        const src = FortiOsNames.single(match?.src);
        const dst = FortiOsNames.single(match?.dst);
        if (src && dst && Address.family(Address.host(src)) !== Address.family(Address.host(dst))) {
            found.push(`${where}: The source and the destination must be of the same address family. Write addresses of one family.`);
        }

        const longest = FortiOsUnsupported.NAME_LENGTH.object;
        if (families.some((family) => FortiOsFirewall.serviceOf(match, family).name.length > longest))
            found.push(`${where}.if: This rule has too many ports for one service of FortiOS. Divide it into more rules.`);

        if (chain === "input") {
            if (match?.out_interface)
                found.push(
                    `${where}.if.out_interface: The traffic of this rule goes to the device, and has no output interface. Remove out_interface.`
                );
            if (rule.then === "reject")
                found.push(`${where}.then reject: When FortiOS rejects traffic to the device, it sends no reply. Write drop.`);
            if (rule.fast_path)
                found.push(
                    `${where}.fast_path: The traffic of this rule goes to the device, and FortiOS cannot offload it. Remove fast_path.`
                );
        }

        return found;
    }

    private static serviceGaps(device: Device): string[] {
        const found: string[] = [];
        if (device.services?.pppoe_server) found.push("services.pppoe_server: FortiOS has only a PPPoE client, and no server. Remove it.");
        for (const where of Derive.radiusLeases(device))
            found.push(
                `${where}, a lease with RADIUS: The DHCP and DHCPv6 servers of FortiOS have no RADIUS setting, up to FortiOS 7.6. Remove it.`
            );

        for (const [name, server] of Object.entries(device.services?.dhcp_server ?? {})) {
            if ((server.dns?.length ?? 0) > FortiOsRender.RESOLVERS.dhcp)
                found.push(
                    `services.dhcp_server.${name}.dns: FortiOS accepts a maximum of ${FortiOsRender.RESOLVERS.dhcp} DNS servers. Remove the others.`
                );
            if (server.relay !== undefined && !Address.contains(server.network, server.relay))
                found.push(
                    `services.dhcp_server.${name}.relay ${server.relay}: This address is not in the network ${server.network}. FortiOS uses the DHCP server whose network contains the address of the relay. Write the network of the relay.`
                );
        }

        const relays = Object.entries(device.services?.dhcp_relay ?? {});
        for (const [name, relay] of relays) {
            if (device.interfaces?.loopback?.[relay.interface])
                found.push(
                    `services.dhcp_relay.${name}.interface ${relay.interface}, a loopback: A loopback on FortiOS has no DHCP relay. Write the interface of the clients.`
                );
            const other = relays.find(
                ([, each]) =>
                    each.interface === relay.interface && Boolean(each.relay_agent_information) !== Boolean(relay.relay_agent_information)
            );
            if (other && relay.relay_agent_information)
                found.push(
                    `services.dhcp_relay.${name}.relay_agent_information: FortiOS has only one relay on ${relay.interface}, and services.dhcp_relay.${other[0]} adds no Option 82. Write the same value in the two.`
                );
        }

        for (const [name, server] of Object.entries(device.services?.dhcpv6_server ?? {})) {
            const where = `services.dhcpv6_server.${name}`;
            const { min, max } = FortiOsRender.DHCPV6_LEASE_TIME;
            if (!server.pool)
                found.push(
                    `${where} without pool: A DHCPv6 server on FortiOS 6.2 always gives addresses. Write pool, or announce the DNS servers in ipv6_ra.dns_servers.`
                );
            if ((server.dns?.length ?? 0) > FortiOsRender.RESOLVERS.dhcp)
                found.push(`${where}.dns: FortiOS accepts a maximum of ${FortiOsRender.RESOLVERS.dhcp} DNS servers. Remove the others.`);
            if (server.lease_time !== undefined && (server.lease_time < min || server.lease_time > max))
                found.push(
                    `${where}.lease_time ${server.lease_time}: FortiOS accepts ${min} to ${max} seconds. Write a number in that range.`
                );
        }

        const flow = device.monitoring?.flow_export;
        if (flow?.protocol === "ipfix")
            found.push("monitoring.flow_export.protocol ipfix: FortiOS exports only sFlow and NetFlow 9. Write sflow or netflow-v9.");
        if (flow && flow.collectors.length > 1)
            found.push("monitoring.flow_export.collectors: FortiOS 6.2 accepts only one collector. Remove the others.");
        for (const name of flow?.interfaces ?? []) {
            if (FortiOsNames.isTunnel(device, name))
                found.push(
                    `monitoring.flow_export.interfaces ${name}, a tunnel: FortiOS cannot sample a tunnel. Write the interface through which the tunnel goes.`
                );
        }
        if (flow?.protocol === "netflow-v9" && flow.sampling !== undefined)
            found.push("monitoring.flow_export.sampling with netflow-v9: NetFlow on FortiOS exports all flows. Remove sampling.");

        const { active, inactive } = FortiOsMonitoring.FLOW_TIMEOUTS;
        const minutes = flow?.active_timeout;
        if (minutes !== undefined && (minutes % active.min !== 0 || minutes < active.min || minutes > active.max))
            found.push(
                `monitoring.flow_export.active_timeout: FortiOS keeps this value in minutes. Write ${active.min} to ${active.max} seconds, as a multiple of ${active.min}.`
            );
        const idle = flow?.idle_timeout;
        if (idle !== undefined && (idle < inactive.min || idle > inactive.max))
            found.push(
                `monitoring.flow_export.idle_timeout: FortiOS accepts ${inactive.min} to ${inactive.max} seconds. Write a number in that range.`
            );
        if (flow?.protocol === "sflow" && (flow.sampling === undefined || flow.sampling < 10 || flow.sampling > 99999)) {
            found.push("monitoring.flow_export.sampling: On FortiOS, sFlow must have a sample rate from 10 to 99999. Write sampling.");
        }
        found.push(...FortiOsMonitoring.probeGaps(device));

        return found;
    }
}
