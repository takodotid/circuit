import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, Gre, Lag, VlanInterface } from "../../model";
import { VrpAaa } from "./aaa";
import { VrpAcls } from "./acls";
import { VrpBgp } from "./bgp";
import { VrpDhcp } from "./dhcp";
import { VrpDhcpv6 } from "./dhcpv6";
import { VrpEvpn } from "./evpn";
import { VrpIsis } from "./isis";
import { VrpMarking } from "./marking";
import { VrpMonitoring } from "./monitoring";
import { VrpMpls } from "./mpls";
import { VrpNetStream } from "./netstream";
import { VrpOspf } from "./ospf";
import { VrpProbes } from "./probes";
import { VrpQos } from "./qos";
import { VrpRender } from "./render";
import { VrpRoutedPorts } from "./routed-ports";
import { VrpRouterAdvertisement } from "./router-advertisement";
import { VrpRoutes } from "./routes";
import { VrpServices } from "./services";
import { VrpSwitching } from "./switching";
import { VrpUsers } from "./users";

export class VrpUnsupported {
    private static readonly NO_PSEUDOWIRE =
        "V200R005 on a CE6855 has none. `display mpls l2vc` is not a command, and a VLAN interface rejects `mpls l2vc`. Remove it.";

    private static readonly NO_VPLS =
        "V200R005 on a CE6855 has none. `display vsi` is not a command, and `l2 binding vsi` is not a command on a VLAN interface. Remove it.";

    private static readonly NO_L3VPN =
        "In the guide of Huawei, a CloudEngine switch cannot be a PE on an MPLS network. V200R005 resets each session that starts to transmit vpnv4. Thus L3VPN is not tested on a switch. Remove it.";

    private static readonly BFD_INTERVAL_MS = { min: 50, max: 1000 };
    private static readonly BFD_MULTIPLIER = { min: 3, max: 50 };

    static of(device: Device): string[] {
        const found: string[] = [];

        if (device.management?.interfaces)
            found.push("management.interfaces: Only FortiOS has this function in Circuit at this time. Remove interfaces.");
        if (device.system?.cpu_protection)
            found.push(
                "system.cpu_protection: Only FortiOS, and EOS for ARP, have this function in Circuit at this time. Remove cpu_protection."
            );
        if (device.system?.unsupported_transceivers)
            found.push(
                "system.unsupported_transceivers: Only EOS has this function in Circuit at this time. Remove unsupported_transceivers."
            );
        for (const set of Derive.externalSets(device))
            found.push(
                `firewall.address_sets.${set} "external": Only RouterOS and FortiOS have this function in Circuit at this time. Write the prefixes.`
            );

        const interfaces = Derive.interfaces(device);

        for (const { name, kind, settings } of interfaces) {
            if (kind === "bridge")
                found.push(
                    `interfaces.bridge.${name}, a bridge: A bridge domain on a CloudEngine binds one VLAN without a VLAN interface. Remove the bridge.`
                );
            if (kind === "vlan_interface" && (settings as VlanInterface).mac)
                found.push(`interfaces.vlan_interface.${name}.mac: Only RouterOS has this function in Circuit at this time. Remove mac.`);
        }

        for (const [name, port] of Derive.ports(device)) {
            for (const field of ["speed", "fec", "mtu", "hardware_offload"] as const) {
                if (port[field] !== undefined)
                    found.push(
                        `interfaces.ethernet.${name}.${field}: Circuit cannot set this on a VRP port at this time. Remove ${field}.`
                    );
            }

            for (const field of ["mac_limit", "ethertypes"] as const) {
                if (port[field] !== undefined && port.in_lag)
                    found.push(
                        `interfaces.ethernet.${name}.${field} on a LAG member: A port joins an Eth-Trunk only while it has no other setting. Remove ${field}.`
                    );
            }

            if (port.lldp === true && !device.switching?.lldp)
                found.push(`interfaces.ethernet.${name}.lldp true: LLDP is off on the device. Write switching.lldp, or remove lldp.`);
            const storm = Object.values(port.storm_control ?? {});
            if (storm.some((threshold) => "pps" in threshold))
                found.push(
                    `interfaces.ethernet.${name}.storm_control in pps: Circuit writes storm control on VRP only in percent. Write percent.`
                );
        }

        for (const { name, kind, settings } of interfaces) {
            const where = `interfaces.${kind}.${name}`;
            if (kind === "ipsec")
                found.push(`${where}, IPsec: A CloudEngine switch does not encrypt the traffic that it forwards. Remove it.`);
            else if (kind === "pseudowire") found.push(`${where}, a pseudowire: ${VrpUnsupported.NO_PSEUDOWIRE}`);
            else if (kind === "pppoe_client")
                found.push(`${where}, a PPPoE client: VRP runs one on AR routers, and a CloudEngine switch has none. Remove it.`);
            else if (kind === "vxlan" && !("evpn" in settings && settings.evpn))
                found.push(`${where}, a VXLAN without EVPN: Circuit cannot do this on VRP at this time. Write evpn, or remove it.`);
            else if (!["vlan_interface", "lag", "vxlan", "loopback", "gre"].includes(kind))
                found.push(`${where}, a ${kind}: Circuit cannot do this on VRP at this time. Remove it.`);
            if (settings.vrrp?.length && kind !== "vlan_interface" && kind !== "lag")
                found.push(`${where}.vrrp: On VRP, Circuit writes VRRP only on VLAN interfaces and routed ports. Remove vrrp.`);
            if (kind === "lag" && settings.addresses?.length)
                found.push(`${where}.addresses: Circuit does not write addresses on a LAG on VRP. Write them on a VLAN interface.`);
            if (kind === "lag" && (settings as Lag).mac_limit !== undefined)
                found.push(`${where}.mac_limit on a LAG: This is not tested on a switch. Remove mac_limit.`);
            if (kind === "lag" && (settings as Lag).ethertypes)
                found.push(`${where}.ethertypes on a LAG: This is not tested on a switch. Remove ethertypes.`);
            if (settings.mtu !== undefined) found.push(`${where}.mtu: Circuit does not write the MTU on VRP at this time. Remove mtu.`);
            const ends = kind === "gre" ? [(settings as Gre).local_address, (settings as Gre).remote_address] : [];
            if (ends.some((end) => Address.family(Address.host(end)) === "ipv6"))
                found.push(`${where}, GRE between IPv6 addresses: Circuit cannot do this on VRP at this time. Write IPv4 addresses.`);
            if (kind === "gre" && settings.vrf) found.push(`${where}.vrf: A GRE tunnel in a VRF is not tested on a switch. Remove vrf.`);
            if (settings.hardware_offload !== undefined)
                found.push(`${where}.hardware_offload: The chip of the switch forwards all traffic. Remove hardware_offload.`);
            for (const group of settings.vrrp ?? [])
                if (Address.family(group.address) === "ipv6")
                    found.push(`${where}.vrrp for IPv6: Circuit builds VRRP on VRP only for IPv4. Remove this group.`);
        }

        found.push(...VrpRouterAdvertisement.unsupported(device), ...VrpRoutedPorts.unsupported(device));
        const routing = device.routing;

        for (const [name, vrf] of Object.entries(routing?.vrfs ?? {})) {
            if (vrf?.description) found.push(`routing.vrfs.${name}.description`);
        }

        found.push(...VrpIsis.unsupported(device));
        found.push(...VrpMpls.unsupported(device));
        for (const where of Derive.l3vpn(device)) found.push(`${where}, L3VPN: ${VrpUnsupported.NO_L3VPN}`);
        found.push(...VrpEvpn.unsupported(device));
        for (const where of Derive.vpls(device)) found.push(`${where}, a VPLS: ${VrpUnsupported.NO_VPLS}`);
        if (routing?.rpki) found.push("routing.rpki: V200R005 has no route origin validation. Remove rpki.");
        found.push(...VrpOspf.unsupported(device));
        if (routing?.router_id && !routing.ospf && !routing.bgp)
            found.push(
                "routing.router_id without routing.ospf or routing.bgp: On VRP, Circuit writes the router ID only for OSPF and BGP. Remove router_id."
            );

        const bfd = routing?.bfd;
        const interval = VrpUnsupported.BFD_INTERVAL_MS;
        const multiplier = VrpUnsupported.BFD_MULTIPLIER;
        if (bfd && !VrpUnsupported.inRange(bfd.interval, interval))
            found.push(`routing.bfd.interval: The switch accepts ${interval.min} to ${interval.max} ms. Write a number in that range.`);
        if (bfd && !VrpUnsupported.inRange(bfd.multiplier, multiplier))
            found.push(`routing.bfd.multiplier: The switch accepts ${multiplier.min} to ${multiplier.max}. Write a number in that range.`);

        found.push(...VrpRoutes.unsupported(device));
        found.push(...VrpUnsupported.firewallGaps(device), ...VrpAcls.unsupported(device), ...VrpDhcp.unsupported(device));
        found.push(...VrpDhcpv6.unsupported(device));
        for (const where of Derive.radiusLeases(device))
            found.push(`${where}, a lease that a RADIUS server controls: Circuit cannot do this on VRP at this time. Remove it.`);

        if (device.system?.hardware_offload !== undefined) found.push("system.hardware_offload");
        found.push(...VrpServices.unsupported(device));

        if (device.system?.users?.admin) found.push("system.users.admin: The switch rejects this name for a user. Write a different name.");
        found.push(...VrpAaa.unsupported(device));
        found.push(...VrpBgp.unsupported(device));

        const lldp = device.switching?.lldp;
        if (lldp && lldp !== true) found.push("switching.lldp.interfaces: The switch sets LLDP on each port. Write lldp on the ports.");

        found.push(...VrpSwitching.unsupported(device));

        const system = device.system ?? {};

        if (system.release_channel || system.banner) found.push("system.release_channel and banner");

        found.push(...VrpMonitoring.unsupported(device), ...VrpNetStream.unsupported(device), ...VrpProbes.unsupported(device));

        const explained = (key: string) => found.some((message) => message.startsWith(`${key}: `));
        found.push(...Derive.switchUnsupported(device, ["snmp"], true).filter((key) => !explained(key)));
        found.push(...VrpUsers.unsupported(device));
        found.push(
            ...Derive.untested(device, [
                "alarm-severity",
                "bfd-timers",
                "static-route-bfd",
                "mac-limit",
                "ethertype-filter",
                "port-binding",
            ])
        );
        found.push(
            ...Derive.unbuilt(device, [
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
                "ospf-traffic-engineering",
            ]),
            ...VrpMarking.unsupported(device),
            ...VrpQos.unsupported(device)
        );

        for (const { where, kind, rateLimit } of Derive.rateLimited(device)) {
            if (kind === "vlan_interface")
                found.push(`${where}.rate_limit on a VLAN interface: Circuit cannot do this on VRP at this time. Remove rate_limit.`);
            for (const direction of ["input", "output"] as const) {
                const limit = Derive.oneRate(rateLimit[direction]);
                const bits = limit && Derive.bitsPerSecond(Derive.limit(limit).rate);
                if (bits && !Number.isInteger(bits / VrpRender.BITS_PER_KBIT))
                    found.push(
                        `${where}.rate_limit.${direction}: The switch accepts only an integer number of kbit/s. Write a different rate.`
                    );
            }
        }

        for (const { where, kind, settings } of Derive.holders(device)) {
            if (!settings.urpf) continue;
            if (kind !== "vlan_interface" && kind !== "ethernet")
                found.push(`${where}.urpf: On VRP, Circuit writes uRPF only on a VLAN interface or a routed port. Remove urpf.`);
            else if (settings.urpf.ipv4 === "strict")
                found.push(`${where}.urpf.ipv4 strict: The CE6855 has only the loose mode. Write loose.`);
            if (settings.urpf.ipv6) found.push(`${where}.urpf.ipv6: Circuit cannot do this on VRP at this time. Remove ipv6.`);
        }

        return found;
    }

    static experimental(device: Device): string[] {
        const found = Derive.holders(device)
            .filter(({ kind, settings }) => ["vlan_interface", "ethernet"].includes(kind) && settings.urpf?.ipv4 === "loose")
            .map(({ where }) => `${where}.urpf.ipv4`);

        if (device.monitoring?.snmp?.vrf) found.push("monitoring.snmp.vrf");
        if (device.monitoring?.flow_export?.protocol === "netflow-v9") found.push("monitoring.flow_export");
        for (const name of Object.keys(device.services?.dhcp_server ?? {})) found.push(`services.dhcp_server.${name}`);
        found.push(
            ...VrpRoutedPorts.experimental(device),
            ...VrpBgp.experimental(device),
            ...VrpMarking.experimental(device),
            ...VrpQos.experimental(device),
            ...Derive.evpn(device),
            ...VrpMpls.experimental(device)
        );
        for (const { where, kind } of Derive.rateLimited(device)) if (kind !== "vlan_interface") found.push(`${where}.rate_limit`);
        found.push(...VrpSwitching.experimental(device));

        found.push(...VrpOspf.experimental(device));
        return found;
    }

    private static firewallGaps(device: Device): string[] {
        const { filter, tcp_mss: _tcpMss, ipsec, ...rest } = device.firewall ?? {};
        const found = Object.keys(rest).map((key) => `firewall.${key}`);
        if (ipsec) found.push("firewall.ipsec: A CloudEngine switch does not encrypt the traffic that it forwards. Remove ipsec.");

        if (filter?.input)
            found.push(
                "firewall.filter.input: V200R005 filters traffic to the switch only with a blacklist, which drops the traffic in its list. To control access to SSH and SNMP, use management.allow."
            );
        if (filter?.forward)
            found.push(
                "firewall.filter.forward: The traffic filter of the switch also applies to the traffic that it switches. Use switching.acls on the ports."
            );
        if (filter?.output) found.push("firewall.filter.output: The switch does not filter the traffic that it sends. Remove output.");

        return found;
    }

    private static inRange(value: number, range: { min: number; max: number }): boolean {
        return Number.isInteger(value) && value >= range.min && value <= range.max;
    }
}
