import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device, Port } from "../../model";
import { LineDiff } from "../line-diff";
import type { Dialect, Group } from "../line-diff";
import type { Step } from "../platform";

export class VrpRoutedPorts {
    static readonly RESERVED = "vlan reserved for main-interface ";

    private static readonly ACCEPTED_VLANS = { min: 2, max: 4063 };

    private static readonly ROUTED_FIELDS = ["urpf", "vrrp", "vrf", "ipv6_ra"] as const;

    private static readonly SWITCHED_FIELDS = [
        "stp",
        "storm_control",
        "mac_limit",
        "ethertypes",
        "bound_to",
        "dhcp_trusted",
        "ra_trusted",
        "tpid",
        "vlan_translation",
    ] as const;

    static routes(port: Port): boolean {
        return Boolean(port.addresses?.length);
    }

    static port(device: Device, name: string): Port | undefined {
        const port = device.interfaces?.ethernet?.[name];
        return port && VrpRoutedPorts.routes(port) ? port : undefined;
    }

    static lines(device: Device): string[] {
        const range = device.switching?.reserved_vlans;
        return range ? [`${VrpRoutedPorts.RESERVED}${range.min} to ${range.max}`] : [];
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const range = device.switching?.reserved_vlans;
        const { min, max } = VrpRoutedPorts.ACCEPTED_VLANS;
        if (range && (range.min < min || range.max > max))
            found.push(
                `switching.reserved_vlans: The switch accepts ${min} to ${max}. VLAN 1 is the default VLAN of the switch, and the services of the switch use 4064 to 4094. Write VLANs in that range.`
            );
        if (range && range.min === range.max)
            found.push(
                "switching.reserved_vlans: The range has one VLAN, and the minimum on the switch is two VLANs. Make the range larger."
            );

        const routed = Derive.ports(device).filter(([, port]) => VrpRoutedPorts.routes(port));
        const size = range ? range.max - range.min + 1 : 0;
        if (range && routed.length > size)
            found.push(
                `switching.reserved_vlans, ${size} VLANs for ${routed.length} routed ports: The switch uses one VLAN of the range for each routed port. Make the range larger.`
            );

        for (const [name, port] of Derive.ports(device)) {
            const where = `interfaces.ethernet.${name}`;
            if (!VrpRoutedPorts.routes(port)) {
                for (const field of VrpRoutedPorts.ROUTED_FIELDS)
                    if (port[field] !== undefined)
                        found.push(
                            `${where}.${field} on a port without addresses: A port routes only when it has addresses. Write addresses, or remove ${field}.`
                        );
                continue;
            }

            if (!range)
                found.push(
                    `${where}.addresses, a routed port: The switch must have a range of VLANs that only routed ports use. The range must not contain a VLAN of the switch. Write switching.reserved_vlans, such as { min: 4000, max: 4063 }.`
                );
            for (const field of VrpRoutedPorts.SWITCHED_FIELDS)
                if (port[field] !== undefined)
                    found.push(`${where}.${field} on a routed port: A routed port does not switch frames. Remove ${field}.`);
            for (const group of port.vrrp ?? [])
                if (Address.family(group.address) === "ipv6")
                    found.push(`${where}.vrrp for IPv6: Circuit builds VRRP on VRP only for IPv4. Remove this group.`);
        }

        return found;
    }

    static experimental(device: Device): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "sflow") return [];

        return Derive.ports(device)
            .filter(([name, port]) => VrpRoutedPorts.routes(port) && (!flow.interfaces || flow.interfaces.includes(name)))
            .map(([name]) => `monitoring.flow_export on the routed port ${name}`);
    }

    static order(groups: Group[], desired: string, current: string, dialect: Dialect): { last: Step[]; problems: string[] } {
        const top = groups.find((group) => group.path.length === 0);
        if (!top) return { last: [], problems: [] };

        const vrfs = VrpRoutedPorts.taken(top, "VRFs no longer used", (line) => /^ip vpn-instance \S+$/.test(line));
        const gone = top.remove.filter((line) => line.startsWith(VrpRoutedPorts.RESERVED));
        const routedNow = VrpRoutedPorts.routedIn(current, dialect);
        if (!gone.length || !routedNow.length) return { last: vrfs, problems: [] };

        const added = top.add.filter((line) => line.startsWith(VrpRoutedPorts.RESERVED));
        const overlaps = gone.some((old) => added.some((fresh) => VrpRoutedPorts.overlap(old, fresh)));
        if (overlaps || VrpRoutedPorts.routedIn(desired, dialect).length)
            return {
                last: [],
                problems: [
                    `switching.reserved_vlans changes while ${routedNow.join(", ")} uses a VLAN of the previous range. The switch keeps that range until no routed port is on it. First, apply the config without routed ports. Then apply the config with the new range and the routed ports.`,
                ],
            };

        const ranges = VrpRoutedPorts.taken(top, "Reserved VLANs no longer used", (line) => line.startsWith(VrpRoutedPorts.RESERVED));
        return { last: [...vrfs, ...ranges], problems: [] };
    }

    private static taken(top: Group, title: string, which: (line: string) => boolean): Step[] {
        const gone = top.remove.filter(which);
        top.remove = top.remove.filter((line) => !which(line));
        return gone.length ? [{ title, show: gone.map((line) => `- ${line}`), send: gone.map((line) => `undo ${line}`) }] : [];
    }

    private static routedIn(text: string, dialect: Dialect): string[] {
        return LineDiff.entries(text, dialect)
            .filter((entry) => entry.line === "undo portswitch" && entry.path.length === 1)
            .map((entry) => entry.path[0]!.replace(/^interface /, ""));
    }

    private static overlap(one: string, other: string): boolean {
        const [first = 0, last = 0] = VrpRoutedPorts.bounds(one);
        const [otherFirst = 0, otherLast = 0] = VrpRoutedPorts.bounds(other);
        return first <= otherLast && otherFirst <= last;
    }

    private static bounds(line: string): number[] {
        return line.slice(VrpRoutedPorts.RESERVED.length).split(" to ").map(Number);
    }
}
