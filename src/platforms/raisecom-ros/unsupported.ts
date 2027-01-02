import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, Port, RateLimit, Switched } from "../../model";
import { RaisecomRosAcls } from "./acls";
import { RaisecomRosBgp } from "./bgp";
import { RaisecomRosIsis } from "./isis";
import { RaisecomRosOspf } from "./ospf";
import { RaisecomRosQos } from "./qos";
import { RaisecomRosRender } from "./render";
import { RaisecomRosRouting } from "./routing";
import { RaisecomRosServices } from "./services";
import { RaisecomRosSwitching } from "./switching";

export class RaisecomRosUnsupported {
    private static readonly RA_GUARD =
        "ROS 6.5.2 has no RA guard. Its ND snooping checks router solicitations, not router advertisements. Remove this field.";

    private static readonly SOURCE_GUARD =
        "IP source guard on this platform is one setting for all ports of the switch. It drops IP packets without a binding on each port that is not trusted, and does not check ARP. Circuit did not test it on a switch in service. Remove bound_to.";

    static of(device: Device): string[] {
        return [
            ...RaisecomRosUnsupported.interfaces(device),
            ...RaisecomRosUnsupported.routing(device),
            ...RaisecomRosUnsupported.switching(device),
            ...RaisecomRosUnsupported.services(device),
        ];
    }

    private static interfaces(device: Device): string[] {
        const found: string[] = [];

        if (device.management?.interfaces)
            found.push("management.interfaces: Circuit builds this only on FortiOS at this time. Remove management.interfaces.");
        if (device.firewall?.malformed)
            found.push("firewall.malformed: Circuit builds this only on FortiOS at this time. Remove firewall.malformed.");
        if (device.system?.cpu_protection)
            found.push(
                "system.cpu_protection: Circuit builds this only on FortiOS, and on EOS for ARP, at this time. Remove system.cpu_protection."
            );
        if (device.system?.unsupported_transceivers)
            found.push(
                "system.unsupported_transceivers: Circuit builds this only on EOS at this time. Remove system.unsupported_transceivers."
            );
        if (device.firewall?.flood_limits?.length)
            found.push("firewall.flood_limits: Circuit builds this only on FortiOS at this time. Remove firewall.flood_limits.");
        for (const set of Derive.externalSets(device))
            found.push(
                `firewall.address_sets.${set} "external": Circuit builds this only on RouterOS and FortiOS at this time. Write the addresses of the set.`
            );

        const interfaces = Derive.interfaces(device);

        for (const { name, kind, settings } of interfaces) {
            if (kind === "bridge") found.push(`interfaces.bridge.${name}: The switch has no bridge interface. Remove it.`);
            if (kind === "vlan_interface" && "mac" in settings && settings.mac)
                found.push(`interfaces.vlan_interface.${name}.mac: Circuit sets this only on RouterOS at this time. Remove mac.`);
        }

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;

            for (const field of ["speed", "fec", "mtu", "vrrp", "hardware_offload"] as const) {
                if (port[field] !== undefined) found.push(`${where}.${field}`);
            }
            found.push(...RaisecomRosUnsupported.routedPort(where, port));

            if (port.in_lag && (port.mac_limit !== undefined || port.ethertypes))
                found.push(
                    `${where}.mac_limit and ethertypes on a LAG member: Circuit tested them only on a port that is not in a LAG. Remove them.`
                );
            if (port.mac_limit !== undefined && (port.mac_limit < 1 || port.mac_limit > RaisecomRosRender.MAC_LIMIT_MAX))
                found.push(
                    `${where}.mac_limit ${port.mac_limit}: Port security accepts 1 to ${RaisecomRosRender.MAC_LIMIT_MAX}. Write a value in this range.`
                );

            found.push(...RaisecomRosUnsupported.portStp(device, where, port));
            found.push(...RaisecomRosUnsupported.stormControl(where, port.storm_control));
            found.push(...RaisecomRosUnsupported.rateLimit(where, port.rate_limit, RaisecomRosRender.portKbps(device, name)));
        }

        for (const [name, lag] of Object.entries(device.interfaces?.lag ?? {})) {
            if (!lag) continue;
            const where = `interfaces.lag.${name}`;

            for (const field of [
                "addresses",
                "vrrp",
                "vrf",
                "urpf",
                "mtu",
                "storm_control",
                "stp",
                "ipv6_ra",
                "hardware_offload",
            ] as const) {
                if (lag[field] !== undefined) found.push(`${where}.${field}: A LAG on this platform only switches. Remove ${field}.`);
            }
            for (const field of ["mac_limit", "ethertypes", "qinq_vlan"] as const) {
                if (lag[field] !== undefined) found.push(`${where}.${field}: Circuit tested this only on a port. Remove ${field}.`);
            }
            if (RaisecomRosRender.bpduGuard(device) && RaisecomRosRender.switches(lag))
                found.push(
                    `${where} with BPDU guard: BPDU guard on this platform is for the full switch, and it disables each LAG that the switch finds to be an edge port. Circuit does not set edge on a LAG on Raisecom ROS at this time. Remove bpdu_guard from all ports.`
                );
            found.push(...RaisecomRosUnsupported.rateLimit(where, lag.rate_limit));
        }

        for (const [name, iface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
            if (!iface) continue;
            const where = `interfaces.vlan_interface.${name}`;

            for (const field of ["description", "mtu", "hardware_offload"] as const) {
                if (iface[field] !== undefined) found.push(`${where}.${field}`);
            }
            if (iface.rate_limit)
                found.push(`${where}.rate_limit: A rate limit on this platform is only for ports and LAGs. Remove rate_limit.`);

            found.push(...RaisecomRosUnsupported.ipv6Addresses(where, iface), ...RaisecomRosUnsupported.urpf(where, iface));

            for (const group of iface.vrrp ?? []) {
                if (Address.family(group.address) === "ipv6")
                    found.push(`${where}.vrrp for IPv6: Circuit builds VRRP only for IPv4 on Raisecom ROS. Remove this group.`);
            }
        }

        found.push(...RaisecomRosUnsupported.loopbacks(device));

        for (const { where, kind, settings } of Derive.holders(device))
            if ((kind === "ethernet" || kind === "vlan_interface" || kind === "loopback") && settings.ipv6_ra !== undefined)
                found.push(`${where}.ipv6_ra: ROS 6.5.2 has no setting that enables or disables router advertisements. Remove ipv6_ra.`);

        for (const { name, kind } of interfaces) {
            if (kind === "ipsec")
                found.push(`interfaces.ipsec.${name}: The switch does not encrypt the traffic that it forwards. Remove it.`);
            else if (kind === "pseudowire")
                found.push(`interfaces.pseudowire.${name}: Circuit does not build a pseudowire on Raisecom ROS at this time. Remove it.`);
            else if (kind === "pppoe_client")
                found.push(
                    `interfaces.pppoe_client.${name}: Raisecom ROS has no PPPoE client. It only adds PPPoE+ tags to the frames that it switches. Remove it.`
                );
            else if (!["lag", "vlan_interface", "loopback", "bridge"].includes(kind)) found.push(`interfaces.${kind}.${name}`);
        }

        return found;
    }

    private static routedPort(where: string, port: Port): string[] {
        if (!RaisecomRosRouting.routes(port))
            return port.urpf
                ? [
                      `${where}.urpf on a port that does not route: uRPF is only for an interface that routes. Write addresses, or remove urpf.`,
                  ]
                : [];

        const found = [...RaisecomRosUnsupported.ipv6Addresses(where, port), ...RaisecomRosUnsupported.urpf(where, port)];
        for (const field of ["stp", "storm_control", "mac_limit", "ethertypes", "rate_limit", "dhcp_trusted"] as const)
            if (port[field] !== undefined)
                found.push(`${where}.${field} on a routed port: Circuit tested this only on switched ports. Remove ${field}.`);
        return found;
    }

    private static urpf(where: string, settings: Pick<Port, "urpf">): string[] {
        return settings.urpf?.ipv6 ? [`${where}.urpf.ipv6: This platform checks only IPv4. Remove ipv6.`] : [];
    }

    private static loopbacks(device: Device): string[] {
        const found: string[] = [];
        const ids = RaisecomRosRouting.loopbackIds(device);

        for (const [name, loopback] of Object.entries(device.interfaces?.loopback ?? {})) {
            if (!loopback) continue;
            const where = `interfaces.loopback.${name}`;

            for (const field of ["description", "mtu", "vrrp"] as const)
                if (loopback[field] !== undefined)
                    found.push(`${where}.${field}: A loopback on this platform does not have this. Remove ${field}.`);
            found.push(...RaisecomRosUnsupported.ipv6Addresses(where, loopback));
            if (ids.get(name)! > RaisecomRosRouting.LOOPBACK.max)
                found.push(`${where}: The switch accepts a maximum of ${RaisecomRosRouting.LOOPBACK.max} loopbacks. Remove this loopback.`);
        }

        return found;
    }

    private static ipv6Addresses(where: string, settings: Pick<Port, "addresses">): string[] {
        return (settings.addresses ?? []).flatMap((entry) => {
            const address = typeof entry === "string" ? entry : entry.address;
            return Address.family(address) === "ipv6"
                ? [`${where}.addresses ${address}: Circuit writes only IPv4 addresses on Raisecom ROS. Remove this address.`]
                : [];
        });
    }

    private static portStp(device: Device, where: string, port: Port): string[] {
        const found: string[] = [];
        const stp = typeof port.stp === "object" ? port.stp : undefined;
        const guarded = stp?.bpdu_guard || stp?.guard;

        if ((port.stp === true || stp) && !guarded && !device.switching?.stp)
            found.push(
                `${where}.stp without switching.stp: A port on this platform runs spanning tree only with switching.stp. Write switching.stp, or remove stp.`
            );
        if (stp?.cost !== undefined)
            found.push(`${where}.stp.cost: The platform has one path cost in the MST region and a different one outside it. Remove cost.`);

        if (!RaisecomRosRender.bpduGuard(device) || port.in_lag || port.stp === false || !RaisecomRosRender.switches(port)) return found;
        if (stp?.edge === undefined)
            found.push(
                `${where}.stp with BPDU guard: BPDU guard disables each port that the switch finds to be an edge port. Write edge: true or edge: false.`
            );
        else if (stp.edge && !stp.bpdu_guard)
            found.push(
                `${where}.stp without bpdu_guard: The platform guards all edge ports or none of them. Write bpdu_guard on each edge port.`
            );

        return found;
    }

    private static stormControl(where: string, storm: Switched["storm_control"]): string[] {
        if (!storm) return [];

        const found: string[] = [];
        if (storm.multicast)
            found.push(
                `${where}.storm_control.multicast: It is not known if the platform limits all multicast or only unknown groups. Remove multicast.`
            );

        for (const kind of ["broadcast", "unknown_unicast"] as const) {
            const threshold = storm[kind];
            if (!threshold) continue;
            if (!("pps" in threshold)) found.push(`${where}.storm_control.${kind}.percent: The platform accepts only pps. Write pps.`);
            else if (!RaisecomRosUnsupported.inRange(threshold.pps, RaisecomRosRender.STORM_PPS))
                found.push(
                    `${where}.storm_control.${kind} ${threshold.pps} pps: The platform accepts 1 to ${RaisecomRosRender.STORM_PPS.max}. Write a value in this range.`
                );
        }

        return found;
    }

    private static rateLimit(where: string, rateLimit: RateLimit | undefined, speedKbps?: number): string[] {
        const found: string[] = [];

        for (const direction of ["input", "output"] as const) {
            const limit = Derive.oneRate(rateLimit?.[direction]);
            if (!limit) continue;

            const { rate, burst } = Derive.limit(limit);
            const kbps = Derive.bitsPerSecond(rate) / RaisecomRosRender.BITS_PER_KBIT;
            const max = speedKbps ?? RaisecomRosRender.RATE_KBPS_MAX;
            if (!Number.isInteger(kbps))
                found.push(`${where}.rate_limit.${direction}: The rate must be an integer in kbit/s. Write a different rate.`);
            else if (kbps > max)
                found.push(
                    `${where}.rate_limit.${direction} ${rate}: The platform rejects a rate above the speed of the port. Write a lower rate.`
                );

            if (burst === undefined) continue;
            const kilobytes = burst / RaisecomRosRender.BYTES_PER_KB;
            if (!Number.isInteger(kilobytes) || !RaisecomRosUnsupported.inRange(kilobytes, RaisecomRosRender.BURST_KB))
                found.push(
                    `${where}.rate_limit.${direction}.bc ${burst}: The burst must be in steps of 1000 bytes, from 1000 to ${RaisecomRosRender.BURST_KB.max * RaisecomRosRender.BYTES_PER_KB}. Write a value in this range.`
                );
        }

        return found;
    }

    private static routing(device: Device): string[] {
        const found: string[] = [];
        const routing = device.routing;

        if (routing?.rpki) found.push("routing.rpki");
        if (routing?.mpls) found.push("routing.mpls: Circuit does not build this on Raisecom ROS at this time. Remove routing.mpls.");
        for (const where of Derive.l3vpn(device))
            found.push(`${where}: Circuit does not build L3VPN on Raisecom ROS at this time. Remove it.`);
        for (const where of Derive.vpls(device))
            found.push(`${where}: Circuit does not build a VPLS with BGP on Raisecom ROS at this time. Remove it.`);
        found.push(
            ...RaisecomRosBgp.unsupported(device),
            ...RaisecomRosIsis.unsupported(device, (name) => RaisecomRosUnsupported.routesHere(device, name))
        );

        const ospf = routing?.ospf;
        if (routing?.router_id && !ospf && !routing.bgp)
            found.push(
                "routing.router_id without routing.ospf or routing.bgp: Only OSPF and BGP use the router ID on this platform. Remove router_id."
            );
        if (ospf?.address_families?.includes("ipv6"))
            found.push("routing.ospf.address_families ipv6: OSPF runs only for IPv4 on this platform. Remove ipv6.");
        if (ospf?.vrf)
            found.push(
                "routing.ospf.vrf: Circuit does not build OSPF in a VRF on Raisecom ROS. A RAX721 restarted some minutes after the removal of one, and the cause is not known. Remove vrf."
            );

        for (const [areaId, area] of Object.entries(ospf?.areas ?? {})) {
            const where = `routing.ospf.areas.${areaId}`;
            (area.ranges ?? []).forEach((range, index) => {
                if (Address.family(range.prefix) === "ipv6")
                    found.push(`${where}.ranges[${index}]: OSPF runs only for IPv4 on this platform. Remove this range.`);
                if (range.cost !== undefined)
                    found.push(`${where}.ranges[${index}].cost: The switch has no cost for a range. Remove cost.`);
            });
            if (area.virtual_links) found.push(`${where}.virtual_links: ROS 6.5.2 has no virtual link. Remove virtual_links.`);

            for (const [name, settings] of Object.entries(area.interfaces)) {
                if (!settings) continue;
                const at = `${where}.interfaces.${name}`;

                if (!RaisecomRosUnsupported.routesHere(device, name))
                    found.push(
                        `${at}: OSPF runs only on routed ports, loopbacks, and VLAN interfaces on this platform. Remove this interface.`
                    );
                if (device.interfaces?.loopback?.[name] && Object.keys(settings).length)
                    found.push(`${at}: A loopback makes no adjacency and accepts no OSPF setting on this platform. Write {}.`);
                if (settings.network === "point-to-multipoint")
                    found.push(`${at}.network point-to-multipoint: The switch does not have this network type. Write a different type.`);

                const auth = settings.authentication;
                if (auth && auth.algorithm !== "md5")
                    found.push(
                        `${at}.authentication.algorithm ${auth.algorithm}: The switch signs OSPF only with MD5. Write algorithm md5.`
                    );
                if (auth && (auth.key_id < RaisecomRosOspf.KEY_ID.min || auth.key_id > RaisecomRosOspf.KEY_ID.max))
                    found.push(
                        `${at}.authentication.key_id ${auth.key_id}: The switch accepts ${RaisecomRosOspf.KEY_ID.min} to ${RaisecomRosOspf.KEY_ID.max}. Write a value in this range.`
                    );
            }
        }

        for (const [name, vrf] of Object.entries(routing?.vrfs ?? {}))
            if (vrf?.description)
                found.push(`routing.vrfs.${name}.description: The switch has no description for a VRF. Remove description.`);

        for (const route of routing?.static_routes ?? []) {
            const where = `routing.static_routes ${route.prefix}`;

            if ((!route.next_hop && !route.blackhole) || Address.family(route.prefix) === "ipv6") {
                found.push(
                    `${where}: A static route on this platform has only an IPv4 next_hop or blackhole. Write one of them, or remove this route.`
                );
            }
            if (route.blackhole && (route.next_hop || route.interface || route.bfd))
                found.push(
                    `${where} blackhole with next_hop, interface, or bfd: A blackhole route drops all its packets. Remove blackhole or the other fields.`
                );

            if (route.next_hop && route.interface && !RaisecomRosUnsupported.routesThrough(device, route.interface))
                found.push(
                    `${where} interface ${route.interface}: A route on this platform goes through a routed port or a VLAN interface. Write one of them.`
                );

            if (route.description || route.distance)
                found.push(`${where} description and distance: Circuit does not build them on Raisecom ROS at this time. Remove them.`);

            if (route.bfd && route.vrf) found.push(`${where} bfd in a VRF: Circuit tested BFD only in the main routing table. Remove bfd.`);
            else if (route.bfd && route.next_hop && !RaisecomRosRouting.bfdSessions(device).has(route.next_hop)) {
                found.push(
                    `${where} bfd: The next hop must be on the network of a VLAN interface. Write a different next hop, or remove bfd.`
                );
            }
        }

        return found;
    }

    static routesHere(device: Device, name: string): boolean {
        const port = device.interfaces?.ethernet?.[name];
        return port
            ? RaisecomRosRouting.routes(port)
            : Boolean(device.interfaces?.loopback?.[name] || device.interfaces?.vlan_interface?.[name]);
    }

    private static routesThrough(device: Device, name: string): boolean {
        const port = device.interfaces?.ethernet?.[name];
        if (port) return RaisecomRosRouting.routes(port);
        return RaisecomRosRouting.routeInterface(device, name) !== undefined;
    }

    private static switching(device: Device): string[] {
        const found: string[] = [];
        const switching = device.switching;

        for (const [name, vlan] of Object.entries(switching?.vlans ?? {})) {
            if (vlan?.description) found.push(`switching.vlans.${name}.description`);
        }

        const lldp = switching?.lldp;
        if (lldp && lldp !== true) {
            const ports = new Set([...Object.keys(device.interfaces?.ethernet ?? {}), ...Object.keys(device.interfaces?.lag ?? {})]);
            for (const name of lldp.interfaces)
                if (!ports.has(name))
                    found.push(
                        `switching.lldp.interfaces ${name}: LLDP runs only on ports and LAGs on this platform. Remove this interface.`
                    );
        }

        if (switching?.stp?.mode && switching.stp.mode !== "mstp")
            found.push(`switching.stp.mode ${switching.stp.mode}: Circuit builds only mstp on Raisecom ROS. Write mode: "mstp".`);
        if (switching?.ra_guard) found.push(`switching.ra_guard: ${RaisecomRosUnsupported.RA_GUARD}`);
        if (switching?.reserved_vlans)
            found.push(
                "switching.reserved_vlans: Raisecom ROS has no setting for them. It routes a port without reserved VLANs. Remove reserved_vlans."
            );
        for (const { where, settings } of Derive.switchedHolders(device)) {
            if (settings.ra_trusted) found.push(`${where}.ra_trusted: ${RaisecomRosUnsupported.RA_GUARD}`);
            if (settings.bound_to) found.push(`${where}.bound_to: ${RaisecomRosUnsupported.SOURCE_GUARD}`);
        }

        return [...found, ...RaisecomRosSwitching.unsupported(device), ...RaisecomRosAcls.unsupported(device)];
    }

    private static services(device: Device): string[] {
        const found: string[] = [];

        const { address_sets: _addressSets, ...firewall } = device.firewall ?? {};

        const refusedGroups: [string, unknown][] = [
            ["firewall", Object.keys(firewall).length ? firewall : undefined],
            ["system.hardware_offload", device.system?.hardware_offload],
        ];

        for (const [path, value] of refusedGroups) {
            if (value !== undefined) found.push(path);
        }
        if (device.services?.pppoe_server)
            found.push(
                "services.pppoe_server: Raisecom ROS has no PPPoE server. It only adds PPPoE+ tags as an intermediate agent. Remove services.pppoe_server."
            );
        if (device.firewall?.ipsec)
            found.push("firewall.ipsec: The switch does not encrypt the traffic that it forwards. Remove firewall.ipsec.");
        if (device.services?.ipsec_remote_access)
            found.push(
                "services.ipsec_remote_access: The switch does not encrypt the traffic that it forwards. Remove services.ipsec_remote_access."
            );

        if (device.system?.certificates) found.push("system.certificates: ROS 6.5.2 has no certificate store. Remove system.certificates.");
        if (device.monitoring?.flow_export)
            found.push("monitoring.flow_export: ROS 6.5.2 has no sFlow, NetFlow, or IPFIX. Remove monitoring.flow_export.");
        found.push(...RaisecomRosServices.unsupported(device));

        const management = device.management ?? {};

        for (const field of ["http", "https"] as const)
            if (management[field]) found.push(`management.${field}: ROS 6.5.2 has no web interface. Remove management.${field}.`);
        for (const field of ["api", "api_tls"] as const)
            if (management[field])
                found.push(
                    `management.${field}: The API of the switch is NETCONF through SSH, and it is always on port 830. ROS 6.5.2 has no command that changes it. Remove management.${field}.`
                );
        for (const field of ["ftp", "native_protocol", "console"] as const) {
            if (management[field]) found.push(`management.${field}`);
        }
        for (const { where } of Derive.serviceVrfs(device)) found.push(where);

        const snmp = device.monitoring?.snmp;
        const allowed = { "management.allow": management.allow, "monitoring.snmp.allow": snmp?.allow };
        for (const [where, sources] of Object.entries(allowed)) {
            for (const source of Array.isArray(sources) ? sources : [])
                if (Address.family(source) === "ipv6")
                    found.push(`${where} ${source}: Circuit writes only IPv4 rules in this list on Raisecom ROS. Remove this prefix.`);
        }

        for (const [name, user] of Object.entries(snmp?.users ?? {})) {
            if (!RaisecomRosRender.SNMP_AUTH[user.auth])
                found.push(
                    `monitoring.snmp.users.${name}.auth ${user.auth}: Circuit writes only SHA1 on Raisecom ROS. Write auth: "sha1".`
                );
        }

        if (snmp?.contact || snmp?.location) found.push("monitoring.snmp.contact and location");
        if (management.ssh?.weak_crypto) found.push("management.ssh.weak_crypto");

        for (const [name, user] of Object.entries(device.system?.users ?? {})) {
            if (user && user.role !== "admin")
                found.push(
                    `system.users.${name}.role ${user.role}: Circuit builds only the role admin on Raisecom ROS. Write role: "admin".`
                );
            if (user?.ssh_keys?.length)
                found.push(
                    `system.users.${name}.ssh_keys: A key on this platform belongs to no user, and one setting disables password logins for all users. Remove ssh_keys.`
                );
        }
        if (device.system?.aaa)
            found.push(
                "system.aaa: The platform has no setting for the role of a user that a server accepts. It has one login setting for all types of access, and Circuit did not test it on a switch in service. Remove system.aaa."
            );

        const system = device.system ?? {};
        const services = device.services ?? {};

        if (system.dns || system.logging?.local || system.release_channel || system.banner || services.dns_server) {
            found.push(
                "system.dns, system.logging.local, system.release_channel, system.banner, and services.dns_server: Circuit does not build them on Raisecom ROS at this time. Remove them."
            );
        }
        if (services.dns64)
            found.push(
                "services.dns64: DNS64 needs services.dns_server, which Circuit does not build on Raisecom ROS at this time. Remove services.dns64."
            );
        if (services.ntp_server && !system.ntp?.servers.length)
            found.push(
                "services.ntp_server without system.ntp: The switch replies to time queries only while it gets the time from servers. Write system.ntp.servers."
            );

        found.push(...Derive.switchUnsupported(device, ["snmp"], true));
        found.push(...Derive.untested(device, ["mac-limit", "ethertype-filter", "static-route-bfd", "port-binding"]));
        const ospf = ["ospf-ranges", "ospf-range-cost", "ospf-priority", "ospf-unicast-links", "ospf-virtual-links"] as const;
        const qos = ["queues", "qos-trust", "marking", "marking-class"] as const;
        found.push(...Derive.unbuilt(device, ["rate-limit", "urpf", ...ospf, ...qos]), ...RaisecomRosQos.unsupported(device));
        found.push(...Derive.unbuiltMonitoring(device).filter((message) => !message.startsWith("monitoring.snmp.traps")));
        for (const name of Object.keys(device.monitoring?.probes ?? {}))
            found.push(
                `monitoring.probes.${name}: ROS 6.5.2 has no ICMP probe. Its SLA operations measure Ethernet (Y.1731), MPLS, and TWAMP. Remove this probe.`
            );

        return found;
    }

    private static inRange(value: number, range: { min: number; max: number }): boolean {
        return Number.isInteger(value) && value >= range.min && value <= range.max;
    }
}
