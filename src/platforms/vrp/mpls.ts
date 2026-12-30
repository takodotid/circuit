import { Address } from "../../core/address";
import type { Device, RouteMatch } from "../../model";
import type { Group } from "../line-diff";
import { VrpPolicies } from "./policies";
import { VrpRoutedPorts } from "./routed-ports";

type Range = { address: string; length: number; from: number; to: number };

export class VrpMpls {
    private static readonly LABEL_ALL_ROUTES = "lsp-trigger all";

    private static readonly LIST_PREFIX = "circuit-ldp-";

    private static readonly STEP = 10;

    private static readonly GLOBAL = /^(mpls ldp remote-peer \S+|mpls ldp|mpls|mpls lsr-id \S+)$/;

    private static readonly ANY: Range = { address: "0.0.0.0", length: 0, from: 0, to: Address.bits("ipv4") };

    static lines(device: Device): string[] {
        const ldp = device.routing?.mpls?.ldp;
        if (!ldp) return [];

        const neighbors = Object.entries(ldp.neighbors ?? {}).flatMap(([lsrId, neighbor]) =>
            neighbor?.export_policy ? [{ peer: lsrId, policy: neighbor.export_policy }] : []
        );
        const outbound = [...neighbors, ...(ldp.export_policy ? [{ peer: "all", policy: ldp.export_policy }] : [])];
        const policies = [...new Set(outbound.map(({ policy }) => policy))];

        return [
            ...policies.flatMap((policy) => VrpMpls.listLines(device, policy)),
            ...(policies.length ? ["#"] : []),
            `mpls lsr-id ${ldp.lsr_id}`,
            "#",
            "mpls",
            ` ${VrpMpls.LABEL_ALL_ROUTES}`,
            "#",
            "mpls ldp",
            " ipv4-family",
            ...outbound.map(({ peer, policy }) => `  outbound peer ${peer} fec ip-prefix ${VrpMpls.listName(policy)}`),
            "#",
            ...(ldp.targets ?? []).flatMap((target) => [`mpls ldp remote-peer ${target}`, ` remote-ip ${target}`, "#"]),
        ];
    }

    static interfaceLines(device: Device, name: string): string[] {
        return device.routing?.mpls?.ldp.interfaces.includes(name) ? ["mpls", "mpls ldp"] : [];
    }

    static head(line: string): string | undefined {
        return /^mpls( ldp( remote-peer \S+)?)?$/.test(line) ? line : undefined;
    }

    static undo(line: string): string | undefined {
        if (line.startsWith("mpls lsr-id ")) return "undo mpls lsr-id";
        const outbound = /^outbound peer \S+ fec(?= )/.exec(line);
        return outbound ? `undo ${outbound[0]}` : undefined;
    }

    static removed(top: Group | undefined): string[] {
        const gone = top?.remove.filter((line) => VrpMpls.GLOBAL.test(line)) ?? [];
        if (top) top.remove = top.remove.filter((line) => !gone.includes(line));
        const rank = (line: string) =>
            ["mpls ldp remote-peer", "mpls ldp", "mpls", "mpls lsr-id"].findIndex(
                (start) => line === start || line.startsWith(`${start} `)
            );
        return [...gone].sort((a, b) => rank(a) - rank(b));
    }

    static experimental(device: Device): string[] {
        return device.routing?.mpls ? ["routing.mpls"] : [];
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const mpls = device.routing?.mpls;
        const ldp = mpls?.ldp;

        if (mpls?.rsvp_te)
            found.push(
                "routing.mpls.rsvp_te: V200R005 on a CE6855 has no RSVP-TE. `mpls te` and `mpls rsvp-te` are not commands in its `mpls` view, and `explicit-path` is not a command. Remove rsvp_te."
            );
        for (const [areaId, area] of Object.entries(device.routing?.ospf?.areas ?? {}))
            if (area.traffic_engineering)
                found.push(
                    `routing.ospf.areas.${areaId}.traffic_engineering: V200R005 on a CE6855 has no traffic engineering. \`mpls-te enable\` is not a command in an OSPF area. Remove traffic_engineering.`
                );
        if (!ldp) return found;

        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {}))
            if (vlan?.private_vlan)
                found.push(
                    `switching.vlans.${name}.private_vlan with routing.mpls: On VRP, a private VLAN is a MUX VLAN. In the CloudEngine MPLS guide of Huawei, MPLS and a MUX VLAN cannot run together. Remove one of the two.`
                );

        for (const name of ldp.interfaces)
            if (!device.interfaces?.vlan_interface?.[name] && !VrpRoutedPorts.port(device, name))
                found.push(
                    `routing.mpls.ldp.interfaces ${name}: On VRP, Circuit writes LDP only on a VLAN interface or a routed port. Write one of these.`
                );

        const ipv6 =
            "V200R005 has no LDP for IPv6. `ipv6-family` is not a command in its `mpls ldp` view, and a VLAN interface rejects `mpls ldp ipv6`. Remove it.";
        if (ldp.address_families?.includes("ipv6")) found.push(`routing.mpls.ldp.address_families ipv6: ${ipv6}`);
        for (const key of ["ipv6_transport_address", "prefer_ipv4_transport"] as const)
            if (ldp[key] !== undefined) found.push(`routing.mpls.ldp.${key}: ${ipv6}`);

        const inbound =
            "V200R005 has no policy for the labels that LDP receives. `inbound peer` is not a command in its `mpls ldp` view. Remove import_policy.";
        if (ldp.import_policy) found.push(`routing.mpls.ldp.import_policy: ${inbound}`);
        const neighbors = Object.entries(ldp.neighbors ?? {});
        for (const [lsrId, neighbor] of neighbors)
            if (neighbor?.import_policy) found.push(`routing.mpls.ldp.neighbors.${lsrId}.import_policy: ${inbound}`);

        if (ldp.export_policy)
            for (const [lsrId, neighbor] of neighbors)
                if (neighbor?.export_policy)
                    found.push(
                        `routing.mpls.ldp.neighbors.${lsrId}.export_policy with routing.mpls.ldp.export_policy: The switch accepts one policy for all LDP neighbors, or policies for some neighbors, but not the two. Remove one of the two.`
                    );

        const exported = [ldp.export_policy, ...neighbors.map(([, neighbor]) => neighbor?.export_policy)];
        const pending = [...new Set(exported.filter((each) => each !== undefined))];
        for (const policy of pending)
            for (const [index, rule] of (device.routing?.policies?.[policy] ?? []).entries()) {
                if ("call" in rule && rule.call !== undefined && !pending.includes(rule.call)) pending.push(rule.call);
                const name = "if" in rule ? rule.if?.prefix_set : undefined;
                const set = name ? device.routing?.prefix_sets?.[name] : undefined;
                if (set && "source" in set)
                    found.push(
                        `routing.policies.${policy}[${index}].if.prefix_set ${name}, from a registry, in an LDP policy: The policy must have an entry for each prefix. Write the prefixes.`
                    );
            }

        return found;
    }

    private static listName(policy: string): string {
        return `${VrpMpls.LIST_PREFIX}${policy}`;
    }

    private static listLines(device: Device, policy: string): string[] {
        const entries = VrpPolicies.nodes(device, policy).flatMap(({ rule }) => {
            if (!rule.then) return [];
            const action = rule.then === "reject" ? "deny" : "permit";
            return VrpMpls.ranges(device, rule.if ?? {}).map((range) => ({ action, range }));
        });
        if (!entries.length) entries.push({ action: "deny", range: VrpMpls.ANY });

        const name = VrpMpls.listName(policy);
        return entries.map(
            ({ action, range }, index) =>
                `ip ip-prefix ${name} index ${(index + 1) * VrpMpls.STEP} ${action} ${VrpPolicies.entry(range.address, range.length, range.from, range.to)}`
        );
    }

    private static ranges(device: Device, match: RouteMatch): Range[] {
        if (match.family === "ipv6") return [];
        const bits = Address.bits("ipv4");
        const min = match.prefix_length?.min ?? 0;
        const max = Math.min(match.prefix_length?.max ?? bits, bits);
        if (min > max) return [];

        if (match.prefix) {
            const { addr, len, family } = Address.split(match.prefix);
            return family === "ipv4" && len >= min && len <= max ? [{ address: addr, length: len, from: len, to: len }] : [];
        }

        const set = match.prefix_set ? device.routing?.prefix_sets?.[match.prefix_set] : undefined;
        if (match.prefix_set)
            return (set ? VrpPolicies.prefixesOf(set) : []).flatMap((prefix) => {
                const { addr, len, family } = Address.split(prefix);
                const from = Math.max(len, min);
                return family === "ipv4" && from <= max ? [{ address: addr, length: len, from, to: max }] : [];
            });

        return [{ ...VrpMpls.ANY, from: min, to: max }];
    }
}
