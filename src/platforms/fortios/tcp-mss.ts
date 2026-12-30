import type { Device, TcpMssRule } from "../../model";
import { FortiOsNames } from "./names";

export class FortiOsTcpMss {
    static of(device: Device): Map<string, number> {
        const clamps = new Map<string, number>();

        for (const rule of device.firewall?.tcp_mss ?? []) {
            const name = FortiOsTcpMss.interfaceOf(rule);
            if (name !== undefined && typeof rule.mss === "number" && !clamps.has(name)) clamps.set(name, rule.mss);
        }

        return clamps;
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const interfaces = device.interfaces;
        const clamps = FortiOsTcpMss.of(device);

        (device.firewall?.tcp_mss ?? []).forEach((rule, index) => {
            const where = `firewall.tcp_mss[${index}]`;
            const name = FortiOsTcpMss.interfaceOf(rule);

            if (rule.mss === "path_mtu") found.push(`${where}.mss path_mtu: FortiOS 6.2 accepts only a number of bytes. Write the number.`);
            if (name === undefined) {
                found.push(
                    `${where}.if: FortiOS clamps each SYN that comes in on an interface, for IPv4 and IPv6. Write only if.in_interface.`
                );
                return;
            }

            const port = interfaces?.ethernet?.[name];
            const clamping = (port && !port.in_lag) || interfaces?.lag?.[name] || interfaces?.vlan_interface?.[name];
            if (!clamping)
                found.push(
                    `${where}.if.in_interface ${name}: On FortiOS, Circuit clamps only on a port, a LAG, or a VLAN interface. Write one of these.`
                );

            const first = clamps.get(name);
            if (typeof rule.mss === "number" && first !== undefined && first !== rule.mss)
                found.push(
                    `${where}.mss ${rule.mss}: A rule before this one has the MSS ${first} on ${name}, and FortiOS accepts only one MSS for an interface. Write the same MSS.`
                );
        });

        return found;
    }

    private static interfaceOf(rule: TcpMssRule): string | undefined {
        const others = Object.keys(rule.if ?? {}).filter((key) => key !== "in_interface");
        return others.length ? undefined : FortiOsNames.single(rule.if?.in_interface);
    }
}
