import { Address } from "../core/address";
import type { Checks } from "../config/network";
import type { Device, Finding, Interface, Switched } from "../model";
import { Derive } from "../core/derive";
import { DeviceChecks } from "./device";

export type NetworkChecks = Checks<string>;

type NeighborPolicies = { name: string; address: string; role?: string; importPolicy?: string; exportPolicy?: string };

type LooseRule = { if?: object; then?: string; call?: string };

export class BuiltInChecks {
    static run(devices: readonly Device[], checks: NetworkChecks | undefined): Finding[] {
        if (!checks) return [];

        return [
            ...(checks.exports_end_in_reject ? BuiltInChecks.exportsEndInReject(devices) : []),
            ...(checks.imports_end_in_accept_or_reject ? BuiltInChecks.importsEndInAcceptOrReject(devices) : []),
            ...(checks.tunnels_outside_offered ? BuiltInChecks.tunnelsOutsideOffered(devices) : []),
            ...(checks.native_vlans_are_dead_ends ? BuiltInChecks.nativeVlansAreDeadEnds(devices) : []),
            ...(checks.untrusted_vlans ? BuiltInChecks.untrustedVlans(devices, checks.untrusted_vlans) : []),
        ];
    }

    static neighborPolicies(device: Device): NeighborPolicies[] {
        const bgp = device.routing?.bgp;

        return Object.entries(bgp?.neighbors ?? {}).map(([name, neighbor]) => {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;

            return {
                name,
                address: neighbor.address,
                role: neighbor.role ?? group?.role,
                importPolicy: neighbor.import_policy ?? group?.import_policy,
                exportPolicy: neighbor.export_policy ?? group?.export_policy,
            };
        });
    }

    private static rulesOf(device: Device, policy: string | undefined): LooseRule[] {
        return policy ? ((device.routing?.policies?.[policy] ?? []) as readonly LooseRule[]).slice() : [];
    }

    private static lastRuleOf(device: Device, policy: string | undefined, seen = new Set<string>()): LooseRule | undefined {
        const last = BuiltInChecks.rulesOf(device, policy).at(-1);
        if (!last?.call || last.if || seen.has(last.call)) return last;

        seen.add(policy!);
        return BuiltInChecks.lastRuleOf(device, last.call, seen);
    }

    static vlansOf(port: Pick<Switched, "access_vlan" | "trunk_vlans" | "qinq_vlan">): string[] {
        return [port.access_vlan, port.qinq_vlan, ...(port.trunk_vlans ?? [])].filter((vlan): vlan is string => vlan !== undefined);
    }

    static exportsEndInReject(devices: readonly Device[]): Finding[] {
        const findings: Finding[] = [];

        for (const device of devices) {
            for (const neighbor of BuiltInChecks.neighborPolicies(device)) {
                if (neighbor.role === "customer" || !neighbor.exportPolicy) continue;

                const last = BuiltInChecks.lastRuleOf(device, neighbor.exportPolicy);
                if (last?.then !== "reject" || last.if) {
                    findings.push({
                        level: "error",
                        device: device.name,
                        message: `routing.bgp.neighbors.${neighbor.name}: export_policy ${neighbor.exportPolicy} must end with a reject rule that has no if. Add { then: "reject" } at the end.`,
                    });
                }
            }
        }

        return findings;
    }

    static importsEndInAcceptOrReject(devices: readonly Device[]): Finding[] {
        const findings: Finding[] = [];

        for (const device of devices) {
            for (const neighbor of BuiltInChecks.neighborPolicies(device)) {
                if (!neighbor.importPolicy) continue;

                const last = BuiltInChecks.lastRuleOf(device, neighbor.importPolicy);
                if (!last?.then || last.if) {
                    findings.push({
                        level: "error",
                        device: device.name,
                        message: `routing.bgp.neighbors.${neighbor.name}: import_policy ${neighbor.importPolicy} must end with an accept rule or a reject rule that has no if. Add { then: "accept" } or { then: "reject" } at the end.`,
                    });
                }
            }
        }

        return findings;
    }

    static tunnelsOutsideOffered(devices: readonly Device[]): Finding[] {
        const findings: Finding[] = [];

        for (const device of devices) {
            const tunnels = Derive.interfaces(device).filter(({ kind }) => kind === "gre" || kind === "vxlan" || kind === "ipsec");

            for (const { name, kind, settings } of tunnels) {
                const local = (settings as Extract<Interface, { local_address: string }>).local_address;
                const subnets = (settings.addresses ?? []).map(DeviceChecks.addressOf);

                for (const neighbor of BuiltInChecks.neighborPolicies(device)) {
                    if (!subnets.some((subnet) => Address.contains(subnet, neighbor.address))) continue;

                    const covering = Derive.offered(device, neighbor.exportPolicy)
                        .map(({ prefix }) => prefix)
                        .filter((prefix) => Address.contains(prefix, local));
                    for (const prefix of covering) {
                        findings.push({
                            level: "error",
                            device: device.name,
                            message: `interfaces.${kind}.${name} uses local_address ${local}, and routing.bgp.neighbors.${neighbor.name} gets ${prefix}, which contains it. Use a local_address that is not in a prefix that this neighbor gets.`,
                        });
                    }
                }
            }
        }

        return findings;
    }

    static nativeVlansAreDeadEnds(devices: readonly Device[]): Finding[] {
        const findings: Finding[] = [];

        for (const device of devices) {
            const carriers = [
                ...Derive.ports(device).map(([name, port]) => ({ where: `interfaces.ethernet.${name}`, settings: port as Switched })),
                ...Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, lag]) =>
                    lag ? [{ where: `interfaces.lag.${name}`, settings: lag as Switched }] : []
                ),
            ];

            const nativeOn = new Map<string, string[]>();
            for (const { where, settings } of carriers) {
                if (settings.native_vlan) nativeOn.set(settings.native_vlan, [...(nativeOn.get(settings.native_vlan) ?? []), where]);
            }

            for (const [vlan, trunks] of nativeOn) {
                const report = (message: string) =>
                    findings.push({ level: "error", device: device.name, message: `native VLAN ${vlan} ${message}` });

                if (trunks.length > 1) report(`is native on ${trunks.join(", ")}. Give each trunk a different native VLAN.`);

                const members = carriers.filter(({ settings }) => BuiltInChecks.vlansOf(settings).includes(vlan));
                for (const { where } of members)
                    report(`is also an access or tagged VLAN on ${where}. Use a different VLAN for one of them.`);
            }
        }

        return findings;
    }

    static untrustedVlans(devices: readonly Device[], settings: NonNullable<NetworkChecks["untrusted_vlans"]>): Finding[] {
        const untrusted = new Set(
            devices.flatMap((device) =>
                Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) => (vlan?.untrusted === true ? [name] : []))
            )
        );
        const filtering = new Set<string>(settings.filtering_devices);
        const mixed = (a: string, b: string) => (settings.mixed_links ?? []).some(([x, y]) => (x === a && y === b) || (x === b && y === a));
        const findings: Finding[] = [];

        for (const device of devices) {
            const filters = filtering.has(device.name);

            const ports = Derive.ports(device);
            const carriers = [
                ...ports
                    .filter(([, port]) => !port.in_lag)
                    .map(([name, port]) => ({
                        where: `interfaces.ethernet.${name}`,
                        settings: port as Switched,
                        faces: [Derive.cable(port)?.device].filter((name) => name !== undefined),
                    })),
                ...Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, lag]) =>
                    lag
                        ? [
                              {
                                  where: `interfaces.lag.${name}`,
                                  settings: lag as Switched,
                                  faces: ports.flatMap(([, port]) => (port.in_lag === name ? (Derive.cable(port)?.device ?? []) : [])),
                              },
                          ]
                        : []
                ),
            ];

            for (const { where, settings: carrier, faces } of carriers) {
                const carried = BuiltInChecks.vlansOf(carrier);
                const mixes = carried.some((vlan) => untrusted.has(vlan)) && carried.some((vlan) => !untrusted.has(vlan));
                const facesFilter = filters || faces.some((name) => filtering.has(name));
                const isMixedLink = faces.length > 0 && faces.every((name) => mixed(device.name, name));

                if (mixes && !facesFilter && !isMixedLink) {
                    findings.push({
                        level: "error",
                        device: device.name,
                        message: `${where} has an untrusted VLAN and a trusted VLAN, but it does not connect to one of filtering_devices. Remove one of the VLANs, or add the link to mixed_links.`,
                    });
                }
            }

            if (filters) continue;

            for (const [name, vlanInterface] of Object.entries(device.interfaces?.vlan_interface ?? {})) {
                if (vlanInterface && untrusted.has(vlanInterface.vlan)) {
                    findings.push({
                        level: "error",
                        device: device.name,
                        message: `interfaces.vlan_interface.${name} gives an address to untrusted VLAN ${vlanInterface.vlan}. Only one of filtering_devices can do this. Remove the interface, or move it to a filtering device.`,
                    });
                }
            }
        }

        return findings;
    }
}
