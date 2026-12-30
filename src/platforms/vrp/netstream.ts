import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";

export class VrpNetStream {
    private static readonly FAMILIES = ["ip", "ipv6"] as const;

    private static readonly DEFAULT_PORT = 2055;

    private static readonly MAX_COLLECTORS = 2;

    private static readonly DEFAULT_S = { active: 1800, idle: 30 };

    private static readonly ACTIVE_S = { min: 60, max: 3600 };
    private static readonly IDLE_S = { min: 5, max: 600 };

    private static readonly SECONDS_PER_MINUTE = 60;

    private static readonly SAMPLING = { min: 1, max: 65535 };

    private static readonly COLLECTOR = /^netstream export (ip|ipv6) host /;

    static lines(device: Device): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "netflow-v9") return [];

        const lines: string[] = [];
        for (const family of VrpNetStream.FAMILIES) {
            lines.push(`netstream export ${family} version 9`);
            for (const collector of flow.collectors)
                lines.push(`netstream export ${family} host ${collector.address} ${collector.port ?? VrpNetStream.DEFAULT_PORT}`);

            const { active, idle } = VrpNetStream.DEFAULT_S;
            if (flow.active_timeout !== undefined && flow.active_timeout !== active)
                lines.push(`netstream timeout ${family} active ${flow.active_timeout / VrpNetStream.SECONDS_PER_MINUTE}`);
            if (flow.idle_timeout !== undefined && flow.idle_timeout !== idle)
                lines.push(`netstream timeout ${family} inactive ${flow.idle_timeout}`);
        }

        return [...lines, "#"];
    }

    static portLines(device: Device, port: string): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "netflow-v9" || (flow.interfaces && !flow.interfaces.includes(port))) return [];

        return ["netstream inbound ip", "netstream inbound ipv6", `netstream sampler random-packets ${flow.sampling} inbound`];
    }

    static unsupported(device: Device): string[] {
        const flow = device.monitoring?.flow_export;
        if (flow?.protocol !== "netflow-v9") return [];

        const found: string[] = [];
        const where = "monitoring.flow_export";
        const { min, max } = VrpNetStream.SAMPLING;
        const sampling = flow.sampling;

        if (sampling === undefined || !VrpNetStream.inRange(sampling, VrpNetStream.SAMPLING))
            found.push(
                `${where}.sampling: The switch accepts ${min} to ${max}. It is not known if the switch counts each packet without a sampler. Write a number in that range.`
            );
        if (flow.collectors.length > VrpNetStream.MAX_COLLECTORS)
            found.push(
                `${where}.collectors: The switch accepts a maximum of ${VrpNetStream.MAX_COLLECTORS} collectors. Remove the others.`
            );
        for (const collector of flow.collectors)
            if (Address.family(collector.address) === "ipv6")
                found.push(`${where}.collectors ${collector.address}: IPv6 is not tested on a switch. Write an IPv4 address.`);

        const ports = new Set(Derive.ports(device).map(([name]) => name));
        for (const name of flow.interfaces ?? [])
            if (!ports.has(name))
                found.push(
                    `${where}.interfaces ${name}: On VRP, Circuit monitors only ports. NetStream is not tested on other interfaces. Write a port.`
                );

        const active = flow.active_timeout;
        const { min: fewest, max: most } = VrpNetStream.ACTIVE_S;
        if (
            active !== undefined &&
            (active % VrpNetStream.SECONDS_PER_MINUTE !== 0 || !VrpNetStream.inRange(active, VrpNetStream.ACTIVE_S))
        )
            found.push(
                `${where}.active_timeout: The switch accepts an integer number of minutes, from ${fewest} to ${most} seconds. Write a multiple of ${VrpNetStream.SECONDS_PER_MINUTE} in that range.`
            );
        const idle = flow.idle_timeout;
        if (idle !== undefined && !VrpNetStream.inRange(idle, VrpNetStream.IDLE_S))
            found.push(
                `${where}.idle_timeout: The switch accepts ${VrpNetStream.IDLE_S.min} to ${VrpNetStream.IDLE_S.max} seconds. Write a number in that range.`
            );

        return found;
    }

    static undo(line: string): string | undefined {
        const setting = /^(netstream (?:export \S+ version|timeout \S+ (?:active|inactive))) \d+$/.exec(line);
        if (setting) return `undo ${setting[1]}`;
        return line.startsWith("netstream sampler random-packets ") ? "undo netstream sampler inbound" : undefined;
    }

    static head(line: string): string | undefined {
        if (VrpNetStream.COLLECTOR.test(line)) return line;
        return line.startsWith("netstream sampler random-packets ") ? "netstream sampler random-packets" : undefined;
    }

    private static inRange(value: number, range: { min: number; max: number }): boolean {
        return Number.isInteger(value) && value >= range.min && value <= range.max;
    }
}
