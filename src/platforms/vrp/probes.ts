import { Address } from "../../core/address";
import type { Device } from "../../model";
import { LineDiff } from "../line-diff";
import type { Dialect, Group } from "../line-diff";

export class VrpProbes {
    private static readonly ADMIN = "circuit";

    private static readonly NAME = /^[A-Za-z0-9_]{1,32}$/;

    private static readonly HEADER = `nqa test-instance ${VrpProbes.ADMIN} `;

    private static readonly START = "start now";

    static lines(device: Device): string[] {
        const lines: string[] = [];

        for (const [name, probe] of Object.entries(device.monitoring?.probes ?? {})) {
            const body = ["test-type icmp", `destination-address ipv4 ${probe.target}`];
            if (probe.source_address) body.push(`source-address ipv4 ${probe.source_address}`);
            if (probe.vrf) body.push(`vpn-instance ${probe.vrf}`);
            body.push(`frequency ${probe.interval}`, VrpProbes.START);
            lines.push(`${VrpProbes.HEADER}${name}`, ...body.map((line) => ` ${line}`), "#");
        }

        return lines;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const [name, probe] of Object.entries(device.monitoring?.probes ?? {})) {
            const where = `monitoring.probes.${name}`;
            if (!VrpProbes.NAME.test(name))
                found.push(
                    `${where}: The name of a test has only letters, digits, and '_', and a maximum of 32 characters. The switch rejects a '-'. Write a different name.`
                );
            for (const [field, address] of [
                ["target", probe.target],
                ["source_address", probe.source_address],
            ] as const)
                if (address && Address.family(address) === "ipv6")
                    found.push(`${where}.${field}: IPv6 is not tested on a switch. Write an IPv4 address.`);
        }

        return found;
    }

    static order(groups: Group[], desired: string, current: string, dialect: Dialect): string[] {
        const headers = (text: string) =>
            new Set(
                LineDiff.entries(text, dialect).flatMap((entry) =>
                    !entry.path.length && entry.line.startsWith(VrpProbes.HEADER) ? [entry.line] : []
                )
            );
        const wanted = headers(desired);
        const had = headers(current);
        const top = groups.find((group) => group.path.length === 0);
        const gone = top?.remove.filter((line) => had.has(line) && !wanted.has(line)) ?? [];

        if (top) top.remove = top.remove.filter((line) => !gone.includes(line));
        for (const header of gone) groups.push({ path: [header], remove: [VrpProbes.START], add: [] });

        for (const group of groups) {
            const [header, ...deeper] = group.path;
            if (!header || deeper.length || !wanted.has(header) || !had.has(header)) continue;
            if (!group.add.length && !group.remove.length) continue;

            group.remove = [VrpProbes.START, ...group.remove.filter((line) => line !== VrpProbes.START)];
            group.add = [...group.add.filter((line) => line !== VrpProbes.START), VrpProbes.START];
        }

        return gone;
    }

    static undo(line: string, path: readonly string[]): string | undefined {
        if (!path[0]?.startsWith(VrpProbes.HEADER)) return undefined;
        if (line === VrpProbes.START) return "undo start";
        const keyword = /^(source-address|vpn-instance) /.exec(line);
        return keyword ? `undo ${keyword[1]}` : undefined;
    }
}
