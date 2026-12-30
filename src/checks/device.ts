import { Address } from "../core/address";
import { Utils } from "../core/utils";
import type { Device, Finding, Interface, Ipsec, NeighborSettings, Routed, StaticRoute, Switched } from "../model";
import { Catalog } from "../core/catalog";
import { Derive } from "../core/derive";
import type { ProtocolMatch } from "../core/derive";
import { Platforms } from "../platforms";
import { CredentialsChecks } from "./credentials";
import { IpsecChecks } from "./ipsec";
import { IsisChecks } from "./isis";
import { EvpnChecks } from "./evpn";
import { L3vpnChecks } from "./l3vpn";
import { RateLimitChecks } from "./rate-limit";
import { MplsChecks } from "./mpls";
import { NatChecks } from "./nat";
import { Nat64Checks } from "./nat64";
import { OspfChecks } from "./ospf";
import { PppoeClientChecks } from "./pppoe-client";
import { PseudowireChecks } from "./pseudowire";
import { RsvpTeChecks } from "./rsvp-te";
import { QosChecks } from "./qos";
import { ServicesChecks } from "./services";
import { VlanTagChecks } from "./vlan-tag";
import { VplsChecks } from "./vpls";

type Report = (message: string) => void;

type Checker = (where: string, value: string) => void;

export class DeviceChecks {
    private static readonly MAX_VLAN_ID = 4094;
    private static readonly MAX_VRRP_ID = 255;
    private static readonly MAX_EOIP_TUNNEL_ID = 65535;
    private static readonly MIN_MSS = 536;
    private static readonly MAX_MSS = 65495;
    private static readonly MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
    private static readonly MAX_ASN = 4294967295;
    private static readonly AS_FIELDS = ["as_path_contains", "first_as", "origin_as"] as const;
    private static readonly RA_INTERVAL = { min: 4, max: 1800 } as const;
    private static readonly MAX_RA_LIFETIME = 9000;
    private static readonly MAX_PREFIX_LIFETIME = 4_294_967_295;
    private static readonly SLAAC_LENGTH = 64;
    private static readonly FAMILY_NAMES = [
        ["ipv4", "IPv4"],
        ["ipv6", "IPv6"],
    ] as const;

    static run(device: Device): Finding[] {
        const findings: Finding[] = [];
        const report: Report = (message) => findings.push({ level: "error", device: device.name, message });

        DeviceChecks.check(device, report);
        findings.push(
            ...DeviceChecks.limits(device),
            ...OspfChecks.warnings(device),
            ...DeviceChecks.raWarnings(device),
            ...ServicesChecks.warnings(device),
            ...QosChecks.warnings(device),
            ...DeviceChecks.externalSets(device)
        );

        return findings;
    }

    private static externalSets(device: Device): Finding[] {
        return Derive.externalSets(device).map((name) => ({
            level: "warning",
            device: device.name,
            message: `firewall.address_sets.${name}: Circuit does not know the members of this set, thus diff and apply do not change them.`,
        }));
    }

    static addressOf(entry: NonNullable<Routed["addresses"]>[number]): string {
        return typeof entry === "string" ? entry : entry.address;
    }

    private static check(device: Device, report: Report): void {
        try {
            Catalog.ports(device.platform, device.model);
        } catch (error) {
            report((error as Error).message);
        }

        const cidr: Checker = (where, value) => {
            if (!Address.isCidr(value)) report(`${where}: '${value}' is not an address with a length.`);
        };
        const ip: Checker = (where, value) => {
            if (!Address.isValid(value)) report(`${where}: '${value}' is not an address.`);
        };

        if (!device.connection.host && !device.connection.console)
            report("connection has no host and no console, thus Circuit cannot connect to the device. Write one of them.");

        DeviceChecks.vlans(device, report);
        if (device.switching?.arp_inspection && !device.switching.dhcp_snooping)
            report("switching.arp_inspection uses the data of DHCP snooping. Write dhcp_snooping: true in switching.");
        DeviceChecks.addresses(device, report, cidr, ip);
        DeviceChecks.ports(device, report);
        DeviceChecks.interfaces(device, report, ip);
        RateLimitChecks.check(device, report);
        VlanTagChecks.check(device, report);
        DeviceChecks.routing(device, report, cidr, ip);
        OspfChecks.check(device, report);
        IsisChecks.check(device, report);
        MplsChecks.check(device, report);
        RsvpTeChecks.check(device, report);
        L3vpnChecks.check(device, report);
        EvpnChecks.check(device, report);
        PseudowireChecks.check(device, report);
        VplsChecks.check(device, report);
        NatChecks.check(device, report);
        Nat64Checks.check(device, report);
        DeviceChecks.policies(device, report, cidr);
        DeviceChecks.firewall(device, report, cidr);
        IpsecChecks.policyBased(device, report);
        IpsecChecks.remoteAccess(device, report, ip);
        QosChecks.check(device, report);
        ServicesChecks.check(device, report, cidr, ip);
        PppoeClientChecks.check(device, report);
        CredentialsChecks.certificates(device, report);
        DeviceChecks.vdoms(device, report, cidr, ip);
        CredentialsChecks.users(device, report);
        DeviceChecks.aaa(device, report, ip);
    }

    private static aaa(device: Device, report: Report, ip: Checker): void {
        const aaa = device.system?.aaa;
        if (!aaa) return;

        if (aaa.tacacs && aaa.radius) report("system.aaa has tacacs and radius. Remove one of them.");
        const kind = aaa.tacacs ? "tacacs" : "radius";
        const servers = aaa.tacacs ?? aaa.radius ?? [];
        if (!servers.length) report("system.aaa has no server. Write tacacs or radius, with a minimum of one server.");

        ServicesChecks.servers(`system.aaa.${kind}`, servers, report, ip);
    }

    private static vdoms(device: Device, report: Report, cidr: Checker, ip: Checker): void {
        const management = device.system?.vdoms?.management;
        if (!management) return;

        if (device.platform !== "fortios") report("system.vdoms is only for FortiOS. Remove it.");
        if (management.name === "root")
            report("system.vdoms.management.name is root, which is the VDOM of all other settings. Write a different name.");

        for (const name of management.interfaces) {
            const lag = device.interfaces?.ethernet?.[name]?.in_lag;
            if (lag) report(`system.vdoms.management.interfaces has ${name}, which is in LAG ${lag}. Write the LAG, not the port.`);
        }

        for (const route of management.static_routes ?? []) {
            const where = `system.vdoms.management.static_routes ${route.prefix}`;
            cidr(where, route.prefix);
            DeviceChecks.nextHop(where, route, report, ip);
            if (route.interface && !management.interfaces.includes(route.interface))
                report(
                    `${where} uses ${route.interface}, which is not in the VDOM. Add it to system.vdoms.management.interfaces, or use a different interface.`
                );
        }
    }

    private static limits(device: Device): Finding[] {
        const limits = Catalog.limits(device.platform, device.model);
        const findings: Finding[] = [];
        const report = (level: Finding["level"], message: string) => findings.push({ level, device: device.name, message });

        if (limits.lag_members !== undefined) {
            for (const name of Object.keys(device.interfaces?.lag ?? {})) {
                const members = Derive.ports(device).filter(([, port]) => port.in_lag === name).length;
                if (members > limits.lag_members) {
                    report(
                        "error",
                        `interfaces.lag.${name} has ${members} members, but the maximum on ${device.model} is ${limits.lag_members}. Remove some members.`
                    );
                }
            }
        }

        if (limits.switch_rules === undefined && limits.switch_port_ranges === undefined) return findings;

        const rules = Platforms.find(device.platform)?.switchRules?.(device);
        if (!rules) return findings;

        const after = "If the switch chip cannot hold a rule, this rule and all the rules after it are invalid. Remove some rules.";

        if (limits.switch_rules !== undefined && rules.count > limits.switch_rules) {
            report(
                "warning",
                `switching.acls make ${rules.count} switch rules, but ${device.model} can hold approximately ${limits.switch_rules}. ${after}`
            );
        }

        if (limits.switch_port_ranges !== undefined && rules.ranges > limits.switch_port_ranges) {
            report(
                "warning",
                `switching.acls use ${rules.ranges} different port ranges, but ${device.model} can hold ${limits.switch_port_ranges}. ${after}`
            );
        }

        return findings;
    }

    private static vlans(device: Device, report: Report): void {
        const ids = new Map<number, string>();

        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {})) {
            if (!vlan) continue;

            if (!Number.isInteger(vlan.id) || vlan.id < 1 || vlan.id > DeviceChecks.MAX_VLAN_ID)
                report(`switching.vlans.${name}.id ${vlan.id} is not an integer from 1 to ${DeviceChecks.MAX_VLAN_ID}.`);
            if (ids.has(vlan.id))
                report(`switching.vlans.${name}.id ${vlan.id} is also the ID of ${ids.get(vlan.id)}. Give each VLAN a different ID.`);
            ids.set(vlan.id, name);
        }

        DeviceChecks.reservedVlans(device, ids, report);
        DeviceChecks.privateVlans(device, report);

        const qinq = new Set(Derive.switchedHolders(device).flatMap(({ settings }) => (settings.qinq_vlan ? [settings.qinq_vlan] : [])));
        for (const [iface, settings] of Object.entries(device.interfaces?.vlan_interface ?? {}))
            if (settings && qinq.has(settings.vlan) && settings.inner_vlan_id === undefined)
                report(
                    `interfaces.vlan_interface.${iface} is on ${settings.vlan}, which is a QinQ VLAN for the frames of customers. Use a different VLAN, or write inner_vlan_id to use one VLAN in it.`
                );
    }

    private static reservedVlans(device: Device, ids: ReadonlyMap<number, string>, report: Report): void {
        const range = device.switching?.reserved_vlans;
        if (!range) return;

        const where = "switching.reserved_vlans";
        for (const field of ["min", "max"] as const)
            if (!Number.isInteger(range[field]) || range[field] < 1 || range[field] > DeviceChecks.MAX_VLAN_ID)
                report(`${where}.${field} ${range[field]} is not an integer from 1 to ${DeviceChecks.MAX_VLAN_ID}.`);
        if (range.min > range.max) report(`${where}.min ${range.min} is more than max ${range.max}. Write the lower VLAN ID as min.`);

        for (const [id, name] of ids)
            if (id >= range.min && id <= range.max)
                report(
                    `switching.vlans.${name}.id ${id} is in ${where} (${range.min} to ${range.max}). The device uses these IDs internally. Give the VLAN an ID that is not in the range, or change the range.`
                );
    }

    private static privateVlans(device: Device, report: Report): void {
        const vlans = device.switching?.vlans ?? {};
        const isolated = new Map<string, string>();

        for (const [name, vlan] of Object.entries(vlans)) {
            const secondary = vlan?.private_vlan;
            if (!secondary) continue;

            const where = `switching.vlans.${name}.private_vlan`;
            const primary = vlans[secondary.primary];
            if (!primary)
                report(`${where}.primary ${secondary.primary} is not in switching.vlans. Add the VLAN there, or correct the name.`);
            else if (primary.private_vlan)
                report(`${where}.primary ${secondary.primary} is also a secondary VLAN. Write its primary VLAN.`);

            if (secondary.type === "isolated" && isolated.has(secondary.primary))
                report(
                    `${where}: ${isolated.get(secondary.primary)} is also an isolated VLAN of ${secondary.primary}. A primary VLAN can have only one. Remove one of them.`
                );
            if (secondary.type === "isolated") isolated.set(secondary.primary, name);

            for (const { where: holder, settings } of Derive.switchedHolders(device)) {
                if (settings.trunk_vlans?.includes(name) || settings.native_vlan === name)
                    report(`${holder} is a trunk with ${name}, which is a secondary VLAN. Write its primary VLAN ${secondary.primary}.`);
            }
            for (const [iface, settings] of Object.entries(device.interfaces?.vlan_interface ?? {}))
                if (settings?.vlan === name)
                    report(
                        `interfaces.vlan_interface.${iface} is on ${name}, which is a secondary VLAN. Write its primary VLAN ${secondary.primary}.`
                    );
        }
    }

    private static addresses(device: Device, report: Report, cidr: Checker, ip: Checker): void {
        const holderOf = new Map<string, string>();

        for (const { where, settings } of Derive.holders(device)) {
            for (const [family, name] of DeviceChecks.FAMILY_NAMES) {
                if (settings.urpf?.[family] && !Derive.hasFamily(settings, family))
                    report(`${where} has urpf.${family} but no ${name} address. Write urpf on the interface that has the address.`);
            }

            for (const entry of settings.addresses ?? []) {
                const address = DeviceChecks.addressOf(entry);
                cidr(where, address);
                if (typeof entry !== "string") ip(where, entry.peer_address);

                const bare = address.split("/")[0]!;
                const key = `${settings.vrf ?? ""} ${bare}`;
                if (holderOf.has(key))
                    report(`${bare} is on ${holderOf.get(key)} and on ${where}. Give each interface a different address.`);
                holderOf.set(key, where);
            }

            for (const group of settings.vrrp ?? []) {
                ip(`${where} VRRP ${group.id}`, group.address);
                if (group.id < 1 || group.id > DeviceChecks.MAX_VRRP_ID)
                    report(`${where} VRRP id ${group.id} is not a number from 1 to ${DeviceChecks.MAX_VRRP_ID}.`);
            }

            DeviceChecks.routerAdvertisement(`${where}.ipv6_ra`, settings, report, ip);
        }
    }

    private static routerAdvertisement(where: string, settings: Routed, report: Report, ip: Checker): void {
        const ra = Derive.routerAdvertisement(settings);
        if (!ra) return;

        const { interval, lifetime } = ra;
        const whole = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
        const { min, max } = DeviceChecks.RA_INTERVAL;
        if (interval !== undefined && !whole(interval, min, max))
            report(`${where}.interval ${interval} is not an integer from ${min} to ${max}.`);
        if (lifetime !== undefined && !whole(lifetime, 0, DeviceChecks.MAX_RA_LIFETIME))
            report(`${where}.lifetime ${lifetime} is not an integer from 0 to ${DeviceChecks.MAX_RA_LIFETIME}.`);
        if (interval !== undefined && lifetime && lifetime < interval)
            report(
                `${where}.lifetime ${lifetime} is less than interval ${interval}, thus hosts remove the router between two advertisements. Write a lifetime of ${interval} or more.`
            );

        (ra.prefixes ?? []).forEach((advertised, index) => {
            const at = `${where}.prefixes[${index}]`;
            if (!Address.isCidr(advertised.prefix) || Address.family(advertised.prefix) !== "ipv6") {
                report(`${at}.prefix '${advertised.prefix}' is not an IPv6 prefix, such as 2001:db8:100:1::/64.`);
                return;
            }
            if (Address.prefixOf(advertised.prefix) !== Address.canonical(advertised.prefix))
                report(`${at}.prefix ${advertised.prefix} has bits after its length. Write ${Address.prefixOf(advertised.prefix)}.`);

            const { valid_lifetime: valid, preferred_lifetime: preferred } = advertised;
            for (const [key, value] of [
                ["valid_lifetime", valid],
                ["preferred_lifetime", preferred],
            ] as const) {
                if (value !== undefined && !whole(value, 0, DeviceChecks.MAX_PREFIX_LIFETIME))
                    report(`${at}.${key} ${value} is not an integer from 0 to ${DeviceChecks.MAX_PREFIX_LIFETIME}.`);
            }
            if (valid !== undefined && preferred !== undefined && preferred > valid)
                report(
                    `${at}.preferred_lifetime ${preferred} is more than valid_lifetime ${valid}, thus hosts ignore the prefix. Write ${valid} or less.`
                );
        });

        for (const server of ra.dns_servers ?? []) {
            ip(`${where}.dns_servers`, server);
            if (Address.isValid(server) && Address.family(server) !== "ipv6")
                report(`${where}.dns_servers ${server} is not an IPv6 address.`);
        }
    }

    private static ports(device: Device, report: Report): void {
        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            const switched = Boolean(port.access_vlan || port.trunk_vlans || port.qinq_vlan);

            if (port.access_vlan && port.trunk_vlans) report(`${where} has access_vlan and trunk_vlans. Remove one of them.`);
            if (port.native_vlan && !port.trunk_vlans)
                report(`${where} has native_vlan, but it is not a trunk. Add trunk_vlans, or remove native_vlan.`);
            if (switched && port.addresses?.length) report(`${where} has VLANs and addresses. Remove the VLANs, or remove the addresses.`);

            if (port.in_lag && (switched || port.addresses)) {
                report(`${where}.in_lag is ${port.in_lag}, but the port also has VLANs or addresses. Write them on the LAG.`);
            }

            DeviceChecks.frames(where, port, report);
            DeviceChecks.guards(where, port, device, report);
        }
    }

    private static guards(where: string, settings: Switched & { in_lag?: string }, device: Device, report: Report): void {
        const stp = typeof settings.stp === "object" ? settings.stp : undefined;
        const guarded = stp?.bpdu_guard || stp?.guard;
        const switching = device.switching;

        if (stp?.bpdu_guard && !stp.edge)
            report(`${where}.stp.bpdu_guard is only for a port that connects to hosts. Write edge: true in stp.`);
        if (guarded && !switching?.stp) report(`${where}.stp has a guard, but the device does not run spanning tree. Write switching.stp.`);
        if (settings.dhcp_trusted && !switching?.dhcp_snooping)
            report(`${where}.dhcp_trusted has no effect without DHCP snooping. Write dhcp_snooping: true in switching.`);
        if (settings.ra_trusted && !switching?.ra_guard)
            report(`${where}.ra_trusted has no effect without RA guard. Write ra_guard: true in switching.`);

        const fields = [...(guarded ? ["stp"] : []), ...(["dhcp_trusted", "ra_trusted"] as const).filter((field) => settings[field])];
        for (const field of fields) {
            if (settings.in_lag) report(`${where}.${field} is on a member of ${settings.in_lag}. Write it on the LAG.`);
            else if (!settings.access_vlan && !settings.trunk_vlans && !settings.qinq_vlan)
                report(`${where}.${field} is on a port that has no VLAN. Remove it, or add the VLAN of the port.`);
        }
    }

    private static frames(where: string, settings: Switched, report: Report): void {
        const limit = settings.mac_limit;
        if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1))
            report(`${where}.mac_limit ${limit} is not an integer of 1 or more.`);

        const kinds = settings.ethertypes;
        if (kinds && !kinds.length)
            report(
                `${where}.ethertypes is empty, thus the port discards all frames. Write the ethertypes that the port accepts, or remove it.`
            );
        if (kinds && new Set(kinds).size !== kinds.length)
            report(`${where}.ethertypes has the same ethertype two times. Remove one of them.`);

        if (settings.bound_to) DeviceChecks.bound(where, settings, report);
    }

    private static bound(where: string, settings: Switched, report: Report): void {
        const hosts = settings.bound_to ?? [];
        if (!hosts.length)
            report(`${where}.bound_to is empty, thus the port discards all frames. Write the hosts of the port, or remove it.`);
        if (!settings.access_vlan)
            report(`${where}.bound_to is on a port that is not an access port. Write access_vlan, or remove bound_to.`);

        const macs = new Set<string>();
        const addresses = new Set<string>();

        hosts.forEach((host, index) => {
            const at = `${where}.bound_to[${index}]`;
            const mac = host.mac.toLowerCase();

            if (!DeviceChecks.MAC.test(mac)) report(`${at}.mac '${host.mac}' is not a MAC address, such as 02:00:00:00:00:01.`);
            else if (parseInt(mac.slice(0, 2), 16) & 1)
                report(`${at}.mac ${host.mac} is a multicast address, and a host cannot send from it. Write the MAC address of the host.`);
            if (macs.has(mac)) report(`${at}.mac ${host.mac} is in the list two times. Remove one of them.`);
            macs.add(mac);

            for (const address of host.addresses) {
                const prefix = address.includes("/");
                if (prefix ? !Address.isCidr(address) : !Address.isValid(address)) {
                    report(`${at}.addresses: '${address}' is not an address or a prefix.`);
                    continue;
                }

                const canonical = Address.canonical(address);
                if (prefix && Address.prefixOf(address) !== canonical)
                    report(`${at}.addresses ${address} has bits after its length. Write ${Address.prefixOf(address)}.`);
                if (Address.contains("fe80::/10", address.split("/")[0]!))
                    report(`${at}.addresses ${address} is a link-local address, and the port always accepts these. Remove it.`);
                if (addresses.has(canonical)) report(`${at}.addresses ${address} is on the port two times. Remove one of them.`);
                addresses.add(canonical);
            }
        });
    }

    private static interfaces(device: Device, report: Report, ip: Checker): void {
        const bridges = Object.entries(device.interfaces?.bridge ?? {});

        for (const { name, kind, settings } of Derive.interfaces(device)) {
            const where = `interfaces.${kind}.${name}`;
            if (Catalog.isPort(device.platform, device.model, name)) report(`${where} has the name of a port. Write a different name.`);

            if (kind === "gre" || kind === "vxlan" || kind === "ipsec" || kind === "eoip") {
                const tunnel = settings as Extract<Interface, { local_address: string }>;
                ip(where, tunnel.local_address);
                if (tunnel.remote_address !== undefined) ip(where, tunnel.remote_address);
            }

            if (kind === "ipsec") IpsecChecks.check(where, settings as Ipsec, device.system?.certificates ?? {}, report);

            if (kind === "eoip") {
                const id = (settings as Extract<Interface, { tunnel_id: number }>).tunnel_id;
                if (!(Number.isInteger(id) && id >= 0 && id <= DeviceChecks.MAX_EOIP_TUNNEL_ID))
                    report(`${where}.tunnel_id ${id} is not an integer from 0 to ${DeviceChecks.MAX_EOIP_TUNNEL_ID}.`);

                const same = Object.entries(device.interfaces?.eoip ?? {}).find(
                    ([other, tunnel]) => other !== name && tunnel?.tunnel_id === id
                );
                if (same && same[0] > name)
                    report(`${where}.tunnel_id ${id} is also the ID of interfaces.eoip.${same[0]}. Give each tunnel a different ID.`);
            }

            if (settings.shaping && !(settings.shaping.mbps > 0))
                report(`${where}.shaping.mbps ${settings.shaping.mbps} is not more than 0.`);

            if (kind === "vlan_interface") {
                const subnets = (settings.addresses ?? []).map((entry) => DeviceChecks.addressOf(entry));

                for (const address of (settings as Extract<Interface, { vlan: string }>).proxy_arp ?? []) {
                    ip(`${where}.proxy_arp`, address);
                    if (!subnets.some((subnet) => Address.isCidr(subnet) && Address.contains(subnet, address)))
                        report(
                            `${where}.proxy_arp ${address} is not in a subnet of this interface, thus no host sends an ARP request for it. Write an address of one of its subnets.`
                        );
                }
            }

            if (kind === "lag") {
                const lag = settings as Extract<Interface, { mode?: string }> & {
                    link_check?: { arp_targets: readonly string[]; interval_ms: number };
                };
                DeviceChecks.frames(where, settings as Switched, report);
                DeviceChecks.guards(where, settings as Switched, device, report);

                const ports = Derive.ports(device).filter(([, port]) => port.in_lag === name);
                const tunnels = Object.entries(device.interfaces?.eoip ?? {}).filter(([, tunnel]) => tunnel?.in_lag === name);
                if (!ports.length && !tunnels.length)
                    report(`${where} has no members. Write in_lag: "${name}" on the ports of the LAG, or remove it.`);
                if (tunnels.length && lag.mode !== "round_robin")
                    report(`${where} has EoIP members, but its mode is not round_robin. Write mode: "round_robin".`);

                const check = lag.link_check;
                if (check) {
                    if (!check.arp_targets.length) report(`${where}.link_check.arp_targets is empty. Write a minimum of one address.`);
                    for (const target of check.arp_targets) ip(`${where}.link_check.arp_targets`, target);
                    if (!(Number.isInteger(check.interval_ms) && check.interval_ms > 0))
                        report(`${where}.link_check.interval_ms ${check.interval_ms} is not an integer of 1 or more.`);
                }
            }

            if (kind === "bridge") {
                const members = (settings as Extract<Interface, { member_interfaces: unknown }>).member_interfaces;
                if (members.length < 2) report(`${where} has less than two member_interfaces. Write two or more.`);

                for (const member of members) {
                    if (device.interfaces?.vlan_interface?.[member]?.addresses?.length)
                        report(`${where}: member ${member} has an address. Remove the address, or remove the member.`);

                    const other = bridges.find(([otherName, bridge]) => otherName !== name && bridge?.member_interfaces.includes(member));
                    if (other)
                        report(`${where}: member ${member} is also in interfaces.bridge.${other[0]}. Remove it from one of the two.`);
                }
            }

            if (kind === "wireguard") {
                for (const peer of (settings as Extract<Interface, { listen_port: number }>).peers ?? []) {
                    const wrong = peer.allowed_addresses.filter((address) => !Address.isCidr(address));
                    for (const address of wrong) report(`${where} peer ${peer.name}: '${address}' is not an address with a length.`);
                }
            }
        }
    }

    private static nextHop(where: string, route: StaticRoute, report: Report, ip: Checker): void {
        const [address, scope] = route.next_hop?.split("%") ?? [];
        if (scope !== undefined)
            report(
                `${where} next_hop ${route.next_hop} has an interface after the %. Write next_hop: "${address}", and write interface: "${scope}".`
            );
        else if (route.next_hop) ip(where, route.next_hop);
        if (!route.next_hop && !route.interface && !route.blackhole)
            report(`${where} has no next_hop, interface, or blackhole. Write one of them.`);

        const forwards = [route.next_hop && "next_hop", route.interface && "interface"].filter(Boolean).join(" and ");
        if (route.blackhole && forwards)
            report(`${where} has blackhole and ${forwards}. To discard the traffic, remove ${forwards}. To forward it, remove blackhole.`);
    }

    private static routing(device: Device, report: Report, cidr: Checker, ip: Checker): void {
        const routing = device.routing;

        for (const route of routing?.static_routes ?? []) {
            const where = `routing.static_routes ${route.prefix}`;
            cidr("routing.static_routes", route.prefix);
            DeviceChecks.nextHop(where, route, report, ip);
            if (route.bfd && !route.next_hop)
                report(`${where} has bfd, but no next_hop for BFD to monitor. Write next_hop, or remove bfd.`);
            if (route.vrf && Utils.otherTable(route.routing_table))
                report(`${where} has vrf and routing_table. A route is in only one of them. Remove one.`);
        }

        DeviceChecks.tables(device, report, cidr);

        const pairs = new Map<string, number>();
        (routing?.vrf_imports ?? []).forEach(({ from, to }, index) => {
            const where = `routing.vrf_imports[${index}]`;
            if (from === to) report(`${where} imports routes from ${from} into the same table. Write a different table in to.`);

            const pair = `${from} ${to}`;
            const first = pairs.get(pair);
            if (first === undefined) pairs.set(pair, index);
            else
                report(
                    `${where} imports routes from ${from} into ${to}, and routing.vrf_imports[${first}] does the same. Write one import, and put the rules of the two policies in its policy.`
                );
        });

        const bgp = routing?.bgp;

        for (const prefix of bgp?.originated_prefixes ?? []) cidr("routing.bgp.originated_prefixes", prefix);

        if (bgp?.cluster_id !== undefined && (!Address.isValid(bgp.cluster_id) || Address.family(bgp.cluster_id) !== "ipv4"))
            report(`routing.bgp.cluster_id: '${bgp.cluster_id}' is not an IPv4 address, such as 192.0.2.1.`);

        DeviceChecks.aggregates(device, report, cidr);
        DeviceChecks.confederation(device, report);

        const ttlWithMultihop = (where: string) =>
            report(
                `${where} has ttl_security and multihop, but a packet that comes through a router does not have TTL 255. Remove ttl_security. If the neighbor is directly connected, remove multihop.`
            );

        const bothLimits = (where: string, settings: NeighborSettings | undefined) => {
            const limit = Derive.prefixLimit(settings ?? {});
            if (limit?.warn_only && limit.restart_after !== undefined)
                report(
                    `${where}.max_prefixes has warn_only and restart_after. To keep the session open, keep only warn_only. To close the session and open it again, keep only restart_after.`
                );
        };

        const external = (remoteAs: number | undefined) => remoteAs !== undefined && remoteAs !== bgp?.asn;
        const reflectedToExternal = (where: string, remoteAs: number | undefined) =>
            report(
                `${where} has route_reflector_client, but AS${remoteAs} is not the AS of this network, AS${bgp?.asn}. A route reflector has only iBGP clients (RFC 4456). Remove route_reflector_client.`
            );

        const twoTables = (where: string) => report(`${where} has vrf and routing_table. A session is in only one of them. Remove one.`);

        for (const [name, group] of Object.entries(bgp?.neighbor_groups ?? {})) {
            const where = `routing.bgp.neighbor_groups.${name}`;
            if (group?.vrf && Utils.otherTable(group.routing_table)) twoTables(where);
            if (group?.ttl_security && group.multihop) ttlWithMultihop(where);
            if (group?.route_reflector_client && external(group.remote_as)) reflectedToExternal(where, group.remote_as);
            bothLimits(where, group);
        }

        for (const [name, neighbor] of Object.entries(bgp?.neighbors ?? {})) {
            const where = `routing.bgp.neighbors.${name}`;
            ip(where, neighbor.address);

            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            if (!(neighbor.remote_as ?? group?.remote_as))
                report(`${where} has no remote_as. Write the AS of the neighbor, there or in its neighbor group.`);

            const local = neighbor.local_address ?? group?.local_address;
            if (local && Address.family(local) !== Address.family(neighbor.address))
                report(
                    `${where} has a local_address and an address of different families. Write two IPv4 addresses or two IPv6 addresses.`
                );

            const ownTable = neighbor.vrf !== undefined || neighbor.routing_table !== undefined;
            if ((neighbor.vrf ?? group?.vrf) && Utils.otherTable(neighbor.routing_table ?? group?.routing_table) && ownTable)
                twoTables(where);

            const ownChoice = neighbor.ttl_security !== undefined || neighbor.multihop !== undefined;
            if ((neighbor.ttl_security ?? group?.ttl_security) && (neighbor.multihop ?? group?.multihop) && ownChoice)
                ttlWithMultihop(where);
            bothLimits(where, neighbor);

            const remoteAs = neighbor.remote_as ?? group?.remote_as;
            const client = neighbor.route_reflector_client ?? group?.route_reflector_client;
            const ownReflection = neighbor.route_reflector_client !== undefined || neighbor.remote_as !== undefined;
            if (client && external(remoteAs) && ownReflection) reflectedToExternal(where, remoteAs);

            const vrf = neighbor.vrf ?? group?.vrf;
            const outside = external(remoteAs) && !bgp?.confederation?.member_as.includes(remoteAs!);
            if (outside && !(neighbor.multihop ?? group?.multihop) && Derive.sharesNetwork(device, neighbor.address, vrf) === false)
                report(
                    `${where}: ${neighbor.address} is not in a network of this device${vrf ? ` in VRF ${vrf}` : ""}, thus the eBGP session does not start. ${(neighbor.ttl_security ?? group?.ttl_security) ? "Correct the address, because ttl_security is only for a directly connected neighbor." : `Correct the address. If there is a router between this device and AS${remoteAs}, write multihop: true.`}`
                );

            const role = neighbor.role ?? group?.role;
            if (remoteAs !== undefined && !external(remoteAs) && role)
                report(
                    `${where} has role, but AS${remoteAs} is the AS of this network. A role is only for eBGP neighbors (RFC 9234). Remove role.`
                );
            if (remoteAs !== undefined && bgp?.confederation?.member_as.includes(remoteAs) && role)
                report(
                    `${where} has role, but AS${remoteAs} is in the same confederation. RFC 9234 does not recommend roles in a confederation. Remove role.`
                );
            if (remoteAs !== undefined && remoteAs === bgp?.confederation?.identifier)
                report(
                    `${where} has remote_as ${remoteAs}, but this is the identifier of the confederation, and only external neighbors use it. Write the member AS of the neighbor, which is ${bgp.asn} or one of member_as.`
                );
        }
    }

    private static raWarnings(device: Device): Finding[] {
        return Derive.holders(device).flatMap(({ where, settings }) =>
            Derive.advertisedPrefixes(settings)
                .filter((advertised) => !advertised.disable_autoconfiguration && Address.isCidr(advertised.prefix))
                .filter((advertised) => Address.split(advertised.prefix).len !== DeviceChecks.SLAAC_LENGTH)
                .map((advertised): Finding => ({
                    level: "warning",
                    device: device.name,
                    message: `${where}.ipv6_ra announces ${advertised.prefix}, but hosts can make their addresses only in a /64. Announce a /64, or write disable_autoconfiguration: true for the prefix.`,
                }))
        );
    }

    private static aggregates(device: Device, report: Report, cidr: Checker): void {
        const bgp = device.routing?.bgp;
        const sessions = Object.values(bgp?.neighbors ?? {}).map((neighbor) => {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const settings = { ...group, ...neighbor };
            return { ...settings, families: Derive.unicastFamilies(settings, neighbor.address) };
        });

        for (const { prefix } of bgp?.aggregates ?? []) {
            if (!Address.isCidr(prefix)) {
                cidr("routing.bgp.aggregates", prefix);
                continue;
            }

            const where = `routing.bgp.aggregates ${prefix}`;
            const { len, family } = Address.split(prefix);
            const carrying = sessions.filter((session) => session.families.includes(family));

            const inside = (bgp?.originated_prefixes ?? []).some(
                (originated) => Address.isCidr(originated) && Address.split(originated).len > len && Address.contains(prefix, originated)
            );
            if (!inside && !carrying.some((session) => session.import_policy))
                report(
                    `${where} has no route that is part of it. It contains no prefix of originated_prefixes, and no ${family} neighbor has an import_policy. Add the prefixes that it contains to originated_prefixes.`
                );

            const announced = carrying.some(
                (session) =>
                    session.export_policy && (Derive.exportOf(device, session.export_policy, prefix, "aggregate") ?? "reject") !== "reject"
            );
            if (!announced)
                report(
                    `${where}: no export_policy accepts it, thus BGP does not announce it. In the export_policy of each neighbor that must get it, add { if: { prefix: "${prefix}" }, then: "accept" }. Put the rule above each rule that rejects the prefix.`
                );
        }
    }

    private static confederation(device: Device, report: Report): void {
        const bgp = device.routing?.bgp;
        const confederation = bgp?.confederation;
        if (!confederation) return;

        const where = "routing.bgp.confederation";
        if (confederation.identifier === bgp.asn)
            report(
                `routing.bgp.asn is AS${bgp.asn}, but this is the identifier of the confederation. Write the member AS of this router in routing.bgp.asn, such as 65001.`
            );

        for (const asn of confederation.member_as) {
            if (asn === bgp.asn)
                report(
                    `${where}.member_as has AS${asn}, which is the member AS of this router (routing.bgp.asn). Write only the other member ASes.`
                );
            if (asn === confederation.identifier)
                report(`${where}.member_as has AS${asn}, which is the identifier. Write only the member ASes.`);
        }
    }

    private static tables(device: Device, report: Report, cidr: Checker): void {
        const routing = device.routing;
        const bgp = routing?.bgp;

        const installed = new Set<string>();
        for (const route of routing?.static_routes ?? []) {
            const table = Utils.otherTable(route.routing_table);
            if (table) installed.add(table);
        }
        for (const neighbor of Object.values(bgp?.neighbors ?? {})) {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const table = Utils.otherTable(neighbor.routing_table ?? group?.routing_table);
            if (table) installed.add(table);
        }
        for (const port of Object.values(device.interfaces?.ethernet ?? {})) {
            for (const route of port?.dhcp_client?.default_routes ?? []) {
                const table = Utils.otherTable(route.routing_table);
                if (table) installed.add(table);
            }
        }

        for (const name of Object.keys(routing?.tables ?? {})) {
            if (name === "main") report("routing.tables has main, but each device has this table. Give your table a different name.");
            if (name in (routing?.vrfs ?? {})) report(`routing.tables ${name} has the name of a VRF. Give the table a different name.`);
            if (name !== "main" && !installed.has(name))
                report(
                    `routing.tables ${name}: the table gets no routes. Write routing_table: "${name}" on a static route or a BGP neighbor, or remove the table.`
                );
        }

        const rules = routing?.policy_routing ?? [];
        rules.forEach((rule, index) => {
            const where = `routing.policy_routing[${index}]${rule.description ? ` (${rule.description})` : ""}`;
            const match = rule.match ?? {};

            if (match.src) cidr(where, match.src);
            if (match.dst) cidr(where, match.dst);

            if (match.src && match.dst && Address.isCidr(match.src) && Address.isCidr(match.dst)) {
                if (Address.family(Address.host(match.src)) !== Address.family(Address.host(match.dst)))
                    report(
                        `${where}: src and dst are of different families, thus no packet can match the rule. Write two IPv4 prefixes or two IPv6 prefixes.`
                    );
            }

            if (rule.routing_table === "main" && rule.fallback)
                report(`${where} has routing_table: "main" and fallback, but fallback is only for a different table. Remove fallback.`);

            const matchesAll = !match.src && !match.dst && !match.in_interface;
            if (matchesAll && index < rules.length - 1)
                report(`${where} matches all packets, thus the rules after it have no effect. Write match in it, or move it to the end.`);
        });
    }

    private static policies(device: Device, report: Report, cidr: Checker): void {
        const policies = device.routing?.policies ?? {};

        for (const [name, rules] of Object.entries(policies)) {
            (rules ?? []).forEach((rule, index) => {
                const match = "if" in rule ? rule.if : undefined;
                if (match?.prefix) cidr(`routing.policies.${name}[${index}]`, match.prefix);

                for (const field of DeviceChecks.AS_FIELDS) {
                    const numbers = match?.[field];
                    if (numbers === undefined) continue;

                    for (const { min, max } of Derive.asRanges(numbers)) {
                        const where = `routing.policies.${name}[${index}].if.${field}`;
                        const wrong = [min, max].find((asn) => !Number.isInteger(asn) || asn < 0 || asn > DeviceChecks.MAX_ASN);
                        if (wrong !== undefined)
                            report(`${where}: ${wrong} is not an AS number. Write a number from 0 to ${DeviceChecks.MAX_ASN}.`);
                        else if (min > max) report(`${where}: min is more than max. Write { min: ${max}, max: ${min} }.`);
                    }
                }
            });
        }

        const visit = (policy: string, path: string[]): void => {
            if (path.includes(policy))
                return report(
                    `routing.policies: ${[...path, policy].join(" -> ")} is a loop, because the policy calls itself. Remove one of the calls.`
                );

            for (const rule of policies[policy] ?? []) if ("call" in rule && rule.call) visit(rule.call, [...path, policy]);
        };
        for (const policy of Object.keys(policies)) visit(policy, []);
    }

    private static firewall(device: Device, report: Report, cidr: Checker): void {
        const firewall = device.firewall;

        for (const [name, members] of Object.entries(firewall?.address_sets ?? {})) {
            if (members === "external") continue;
            for (const member of members ?? []) {
                if (!Address.isValid(member)) cidr(`firewall.address_sets.${name}`, member);
            }
        }

        const chains = [
            ...Object.entries(firewall?.filter ?? {}).map(([chain, settings]) => ({
                where: `firewall.filter.${chain}.rules`,
                rules: settings?.rules ?? [],
            })),
            { where: "firewall.nat.source", rules: firewall?.nat?.source ?? [] },
            { where: "firewall.nat.destination", rules: firewall?.nat?.destination ?? [] },
            { where: "firewall.tcp_mss", rules: firewall?.tcp_mss ?? [] },
            { where: "firewall.flood_limits", rules: firewall?.flood_limits ?? [] },
            { where: "qos.marking", rules: device.qos?.marking ?? [] },
        ];

        (firewall?.flood_limits ?? []).forEach((rule, index) => {
            const where = `firewall.flood_limits[${index}]`;
            const limits = Object.entries(rule.limits ?? {});
            if (!limits.length) report(`${where}.limits is empty. Write a limit, or remove the rule.`);

            for (const [name, limit] of limits) {
                if (!limit) continue;
                const value = "pps" in limit ? limit.pps : "per_second" in limit ? limit.per_second : limit.max;
                if (!Number.isInteger(value) || value < 1) report(`${where}.limits.${name}: ${value} is not an integer of 1 or more.`);

                const minutes = "block_source_minutes" in limit ? limit.block_source_minutes : undefined;
                if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1))
                    report(`${where}.limits.${name}.block_source_minutes ${minutes} is not an integer of 1 or more.`);
            }
        });

        (firewall?.tcp_mss ?? []).forEach((rule, index) => {
            const mss = rule.mss;
            if (mss !== "path_mtu" && !(Number.isInteger(mss) && mss >= DeviceChecks.MIN_MSS && mss <= DeviceChecks.MAX_MSS))
                report(
                    `firewall.tcp_mss[${index}].mss ${mss} is not "path_mtu" or an integer from ${DeviceChecks.MIN_MSS} to ${DeviceChecks.MAX_MSS}.`
                );
        });

        for (const { where, rules } of chains) {
            for (const rule of rules) {
                for (const address of [rule.if?.src, rule.if?.dst].flat()) {
                    if (address) cidr(where, address);
                }

                const { src, dst } = rule.if ?? {};
                if (typeof src === "string" && typeof dst === "string" && Address.family(src) !== Address.family(dst))
                    report(
                        `${where}${rule.description ? ` (${rule.description})` : ""}: src and dst are of different families, thus no packet can match the rule. Write two IPv4 prefixes or two IPv6 prefixes.`
                    );
            }
        }

        for (const { where, match } of Derive.protocolMatches(device)) DeviceChecks.protocol(where, match, report);

        for (const [name, rules] of Object.entries(device.switching?.acls ?? {})) {
            for (const rule of rules ?? []) {
                const { src, dst } = rule.if ?? {};
                if (typeof src === "string" && typeof dst === "string" && Address.family(src) !== Address.family(dst))
                    report(
                        `switching.acls.${name}${rule.description ? ` (${rule.description})` : ""}: src and dst are of different families, thus no packet can match the rule. Write two IPv4 prefixes or two IPv6 prefixes.`
                    );
            }
        }
    }

    private static protocol(where: string, match: ProtocolMatch, report: Report): void {
        const protocol = match.protocol;
        if (typeof protocol !== "number") return;

        if (!Number.isInteger(protocol) || protocol < 0 || protocol > Derive.LAST_PROTOCOL) {
            report(`${where}.if.protocol ${protocol} is not an integer from 0 to ${Derive.LAST_PROTOCOL}.`);
            return;
        }

        const named = Object.entries(Derive.PROTOCOL_NUMBERS).find(([, number]) => number === protocol)?.[0];
        if (named) report(`${where}.if.protocol ${protocol} is ${named}. Write protocol: "${named}".`);
        if (protocol === Derive.ICMPV6)
            report(`${where}.if.protocol ${protocol} is ICMPv6. Write protocol: "icmp", which is ICMPv6 in an IPv6 rule.`);
        if (match.src_port !== undefined || match.dst_port !== undefined)
            report(
                `${where}.if.protocol ${protocol} is set with a port, but only "tcp" and "udp" have ports. Remove the port, or change the protocol.`
            );
    }
}
