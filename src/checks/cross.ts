import { X509Certificate } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Address } from "../core/address";
import type {
    Device,
    Finding,
    Gre,
    IpsecTunnel,
    PolicyIpsec,
    Prefix,
    Pseudowire,
    Routed,
    Switched,
    TrafficSelector,
    Vxlan,
} from "../model";
import { Derive } from "../core/derive";
import { Utils } from "../core/utils";
import { Platforms } from "../platforms";
import { DeviceChecks } from "./device";
import { Topology } from "../core/topology";
import type { Holder } from "../core/topology";

type Carrier = {
    device: Device;
    kind: "ethernet" | "lag";
    name: string;
    where: string;
    settings: Routed & Switched & { mtu?: number };
};

type TunnelEnd = { device: Device; where: string; kind: "gre" | "vxlan" | "ipsec"; tunnel: Gre | Vxlan | IpsecTunnel };

export class CrossChecks {
    private static readonly ETHERNET_MTU = 1500;
    private static readonly TPID = "0x8100";
    private static readonly VXLAN_PORT = 4789;

    private static readonly TUNNEL_NAMES: Record<TunnelEnd["kind"], string> = { gre: "GRE", vxlan: "VXLAN", ipsec: "IPsec" };

    private static algorithms(tunnel: IpsecTunnel): unknown {
        const { lifetime: _ike, ...ike } = tunnel.ike;
        const { lifetime: _esp, ...esp } = tunnel.esp;
        return { ike, esp };
    }

    private static authentication(end: TunnelEnd, mirror: TunnelEnd): string | undefined {
        const ours = end.tunnel as IpsecTunnel;
        const theirs = mirror.tunnel as IpsecTunnel;
        const far = mirror.device.name;
        const way = (tunnel: IpsecTunnel) => (tunnel.pre_shared_key ? "pre_shared_key" : "a certificate");

        if (way(ours) !== way(theirs))
            return `this end uses ${way(ours)} to authenticate, but ${far} ${mirror.where} uses ${way(theirs)}. Write the same authentication at the two ends.`;
        if (!ours.ca_certificate || !theirs.certificate) return undefined;

        const pem = (device: Device, name: string): X509Certificate | undefined => {
            const file = device.system?.certificates?.[name]?.certificate_file;
            try {
                return file ? new X509Certificate(Utils.projectFile(file)) : undefined;
            } catch {
                return undefined;
            }
        };
        const ca = pem(end.device, ours.ca_certificate);
        const certificate = pem(mirror.device, theirs.certificate);
        if (!ca || !certificate || (certificate.checkIssued(ca) && certificate.verify(ca.publicKey))) return undefined;

        return `ca_certificate ${ours.ca_certificate} did not sign certificate ${theirs.certificate} of ${far}. Write the CA that signed it.`;
    }

    private static selectors(end: TunnelEnd, mirror: TunnelEnd): string | undefined {
        const ours = (end.tunnel as Partial<PolicyIpsec>).traffic_selectors;
        const theirs = (mirror.tunnel as Partial<PolicyIpsec>).traffic_selectors;
        if (!ours || !theirs) return undefined;

        const key = (local: string, remote: string) => `${Address.canonical(local)} ${Address.canonical(remote)}`;
        const mirrored = new Set(theirs.map((selector) => key(selector.remote_prefix, selector.local_prefix)));
        const missing = ours.find((selector: TrafficSelector) => !mirrored.has(key(selector.local_prefix, selector.remote_prefix)));
        if (!missing) return undefined;

        return `traffic_selectors has ${missing.local_prefix} to ${missing.remote_prefix}, but ${mirror.device.name} ${mirror.where} has no selector from ${missing.remote_prefix} to ${missing.local_prefix}. Write the same selectors at the two ends, with local_prefix and remote_prefix interchanged.`;
    }

    static run(devices: readonly Device[]): Finding[] {
        const holders = Topology.holders(devices);
        const owners = Topology.owners(holders);

        return [
            ...CrossChecks.links(devices),
            ...CrossChecks.addresses(holders),
            ...CrossChecks.sessions(devices, owners),
            ...CrossChecks.vrrp(holders),
            ...CrossChecks.tunnels(devices, owners),
            ...CrossChecks.pseudowires(devices),
            ...CrossChecks.vplsSites(devices),
            ...CrossChecks.ldpTargets(devices),
            ...CrossChecks.rsvpTeTunnels(devices, owners),
            ...CrossChecks.adminGroups(devices),
            ...CrossChecks.virtualLinks(devices),
        ];
    }

    private static carried(device: Device, settings: Switched) {
        const id = (vlan: string | undefined) => (vlan ? CrossChecks.cableId(device, settings, vlan) : undefined);
        return {
            access: id(settings.access_vlan),
            native: id(settings.native_vlan),
            trunk: (settings.trunk_vlans ?? []).map(id).sort((a, b) => (a ?? 0) - (b ?? 0)),
        };
    }

    private static cableId(device: Device, settings: Switched, vlan: string): number | undefined {
        return settings.vlan_translation?.find((translation) => translation.to === vlan)?.from ?? device.switching?.vlans?.[vlan]?.id;
    }

    private static describeCarried({ access, native, trunk }: ReturnType<typeof CrossChecks.carried>): string {
        const parts: string[] = [];
        const tagged = trunk.filter((id) => id !== undefined);

        if (access !== undefined) parts.push(`VLAN ${access} untagged`);
        if (tagged.length) parts.push(`${tagged.length === 1 ? "VLAN" : "VLANs"} ${tagged.join(", ")} tagged`);
        if (native !== undefined) parts.push(`VLAN ${native} untagged as native`);

        return parts.length ? parts.join(" and ") : "no VLANs";
    }

    private static vlanProblem(near: Carrier, away: Carrier): string | undefined {
        const here = CrossChecks.carried(near.device, near.settings);
        const there = CrossChecks.carried(away.device, away.settings);
        if (isDeepStrictEqual(here, there) || CrossChecks.isAccessToRouted(near, away) || CrossChecks.isAccessToRouted(away, near))
            return undefined;

        const difference = `${near.where} has ${CrossChecks.describeCarried(here)}, but ${away.device.name} ${away.where} has ${CrossChecks.describeCarried(there)}.`;
        const [trunk, other] = near.settings.native_vlan ? [near, away] : [away, near];
        const vlan = trunk.settings.native_vlan;
        const onlyNativeIsDifferent = isDeepStrictEqual({ ...here, native: undefined }, { ...there, native: undefined });
        if (!vlan || !onlyNativeIsDifferent || CrossChecks.canHaveNativeVlan(other))
            return `${difference} Write the same VLANs at the two ends.`;

        if (CrossChecks.isDeadEnd(trunk.device, vlan)) return undefined;
        return `${difference} ${other.device.name} cannot have a native VLAN there, thus it discards the untagged frames of VLAN ${here.native ?? there.native}. On ${trunk.device.name}, write a native_vlan that no other port, LAG, or interface uses, or remove native_vlan.`;
    }

    /** An access port and a port with an address send only untagged frames. */
    private static isAccessToRouted({ settings: access }: Carrier, { device, settings: routed }: Carrier): boolean {
        const isAccess = access.access_vlan !== undefined && !access.trunk_vlans && !access.native_vlan;
        return isAccess && Boolean(routed.addresses?.length) && !CrossChecks.vlanNames(device, routed).size;
    }

    private static isDeadEnd(device: Device, vlan: string): boolean {
        const interfaces = Object.values(device.interfaces ?? {}).flatMap((kind) => Object.values(kind ?? {})) as (Switched & {
            vlan?: string;
        })[];
        const users = interfaces.filter((settings) =>
            [settings.access_vlan, settings.native_vlan, settings.qinq_vlan, settings.vlan, ...(settings.trunk_vlans ?? [])].includes(vlan)
        );
        return users.length === 1 && !device.switching?.vlans?.[vlan]?.vpls;
    }

    private static canHaveNativeVlan({ device, kind, name, where, settings }: Carrier): boolean {
        const changed = { ...settings, native_vlan: settings.native_vlan ?? settings.trunk_vlans?.[0] };
        const interfaces = { ...device.interfaces, [kind]: { ...device.interfaces?.[kind], [name]: changed } };
        const rejected = Platforms.find(device.platform)?.unsupported({ ...device, interfaces } as Device) ?? [];
        return !rejected.some((field) => field.startsWith(`${where}.native_vlan`));
    }

    private static vlanNames(device: Device, settings: Switched): Map<number, string> {
        const names = [settings.access_vlan, settings.native_vlan, ...(settings.trunk_vlans ?? [])].filter((name) => name !== undefined);

        return new Map(
            names.flatMap((name) => {
                const id = CrossChecks.cableId(device, settings, name);
                return id === undefined ? [] : [[id, name] as const];
            })
        );
    }

    private static carrierOf(device: Device, portName: string): Carrier {
        const port = device.interfaces!.ethernet![portName]!;
        const lag = port.in_lag ? device.interfaces?.lag?.[port.in_lag] : undefined;
        if (port.in_lag && lag) return { device, kind: "lag", name: port.in_lag, where: `interfaces.lag.${port.in_lag}`, settings: lag };

        return { device, kind: "ethernet", name: portName, where: `interfaces.ethernet.${portName}`, settings: port };
    }

    private static plainAddresses(settings: Routed, family: string): string[] {
        return (settings.addresses ?? []).filter(
            (entry): entry is Prefix => typeof entry === "string" && Address.isCidr(entry) && Address.family(entry) === family
        );
    }

    private static addressDisagreement(here: Routed, there: Routed, far: Device, farWhere: string): string | undefined {
        for (const family of ["ipv4", "ipv6"]) {
            const ours = CrossChecks.plainAddresses(here, family);
            const theirs = CrossChecks.plainAddresses(there, family);
            if (!ours.length || !theirs.length) continue;

            const theirPrefixes = new Set(theirs.map(Address.prefixOf));
            if (!ours.some((address) => theirPrefixes.has(Address.prefixOf(address)))) {
                return `has ${ours.join(", ")}, but ${far.name} ${farWhere} has ${theirs.join(", ")}. Write addresses of the same prefix, with the same length, at the two ends.`;
            }
        }

        const farHosts = new Set((there.addresses ?? []).map((entry) => Topology.keyOf(Address.host(DeviceChecks.addressOf(entry)))));

        for (const entry of here.addresses ?? []) {
            if (typeof entry === "string" || !Topology.keyOf(entry.peer_address) || farHosts.has(Topology.keyOf(entry.peer_address)))
                continue;
            return `${entry.address} gives peer ${entry.peer_address}, but ${far.name} ${farWhere} does not have it. Write the address of the far end in peer_address.`;
        }

        return undefined;
    }

    private static links(devices: readonly Device[]): Finding[] {
        const findings: Finding[] = [];
        const byName = new Map(devices.map((device) => [device.name, device]));

        for (const device of devices) {
            for (const [portName, port] of Derive.ports(device)) {
                const link = Derive.cable(port);
                if (!link) continue;

                const far = byName.get(link.device);
                const farPort = far?.interfaces?.ethernet?.[link.port];
                if (!far || !farPort || farPort.link?.device !== device.name || farPort.link.port !== portName) continue;

                const report = (message: string, level: Finding["level"] = "error") =>
                    findings.push({ level, device: device.name, message: `interfaces.ethernet.${portName}.link: ${message}` });

                const near = CrossChecks.carrierOf(device, portName);
                const away = CrossChecks.carrierOf(far, link.port);
                const farPortWhere = `${link.device} interfaces.ethernet.${link.port}`;

                const inLag = near.where !== `interfaces.ethernet.${portName}`;
                const farInLag = away.where !== `interfaces.ethernet.${link.port}`;
                if (inLag !== farInLag) {
                    report(
                        inLag
                            ? `this port is in LAG ${port.in_lag}, but ${farPortWhere} is not in a LAG. Put the two ports in a LAG, or remove in_lag.`
                            : `this port is not in a LAG, but ${farPortWhere} is in LAG ${farPort.in_lag}. Put the two ports in a LAG, or remove in_lag.`
                    );
                }

                const qinq = near.settings.qinq_vlan || away.settings.qinq_vlan;
                const vlanProblem = qinq ? undefined : CrossChecks.vlanProblem(near, away);
                if (vlanProblem) report(vlanProblem);

                const tpid = near.settings.tpid ?? CrossChecks.TPID;
                const farTpid = away.settings.tpid ?? CrossChecks.TPID;
                if (!qinq && tpid !== farTpid)
                    report(
                        `${near.where} has TPID ${tpid}, but ${link.device} ${away.where} has ${farTpid}. Write the same tpid at the two ends.`
                    );

                if (port.speed && farPort.speed && port.speed !== farPort.speed) {
                    report(`the speed is ${port.speed}, but ${farPortWhere} has ${farPort.speed}. Write the same speed at the two ends.`);
                }

                const mtu = near.settings.mtu ?? CrossChecks.ETHERNET_MTU;
                const farMtu = away.settings.mtu ?? CrossChecks.ETHERNET_MTU;
                if (mtu !== farMtu)
                    report(
                        `${near.where} has MTU ${mtu}, but ${link.device} ${away.where} has ${farMtu}. Write the same mtu at the two ends.`
                    );

                const disagreement = CrossChecks.addressDisagreement(near.settings, away.settings, far, away.where);
                if (disagreement) report(`${near.where} ${disagreement}`);

                const farNames = CrossChecks.vlanNames(far, away.settings);
                for (const [id, name] of CrossChecks.vlanNames(device, near.settings)) {
                    const farName = farNames.get(id);
                    if (farName && farName !== name)
                        report(
                            `VLAN ${id} is ${name} here, but ${farName} on ${link.device}. Give the VLAN one name on the two devices.`,
                            "warning"
                        );
                }
            }
        }

        return findings;
    }

    private static addresses(holders: Holder[]): Finding[] {
        const findings: Finding[] = [];
        const first = new Map<string, Holder>();

        for (const holder of holders) {
            const key = `${holder.vrf ?? ""} ${Topology.keyOf(Address.host(holder.address))!}`;
            const earlier = first.get(key);

            if (!earlier) {
                first.set(key, holder);
                continue;
            }

            if (earlier.device === holder.device) continue;

            const anycast = earlier.loopback && holder.loopback;

            findings.push({
                level: anycast ? "warning" : "error",
                device: holder.device.name,
                message: `${Address.host(holder.address)} on ${holder.where} is also on ${earlier.device.name} ${earlier.where}. ${anycast ? "This is correct only for anycast." : "Give each interface a different address."}`,
            });
        }

        return findings;
    }

    private static sessionsOf(device: Device) {
        const bgp = device.routing?.bgp;

        return Object.entries(bgp?.neighbors ?? {}).map(([name, neighbor]) => {
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;

            return {
                name,
                address: neighbor.address,
                remoteAs: neighbor.remote_as ?? group?.remote_as,
                localAddress: neighbor.local_address ?? group?.local_address,
            };
        });
    }

    private static sessions(devices: readonly Device[], owners: Map<string, Holder>): Finding[] {
        const findings: Finding[] = [];

        for (const device of devices) {
            for (const session of CrossChecks.sessionsOf(device)) {
                const far = owners.get(Topology.keyOf(session.address) ?? "")?.device;
                if (!far || far === device) continue;

                const report = (message: string) =>
                    findings.push({ level: "error", device: device.name, message: `routing.bgp.neighbors.${session.name}: ${message}` });

                const farBgp = far.routing?.bgp;
                if (!farBgp) {
                    report(
                        `${session.address} is an address of ${far.name}, but ${far.name} does not run BGP. Write routing.bgp there, or correct the address.`
                    );
                    continue;
                }

                const identifier = farBgp.confederation?.identifier;
                const inside = identifier === undefined || device.routing?.bgp?.confederation?.identifier === identifier;
                const farAs = inside ? farBgp.asn : identifier;
                if (session.remoteAs !== undefined && session.remoteAs !== farAs) {
                    report(`remote_as is ${session.remoteAs}, but ${far.name} is AS${farAs}. Write remote_as: ${farAs}.`);
                }

                const back = CrossChecks.sessionsOf(far).find(
                    (other) =>
                        owners.get(Topology.keyOf(other.address) ?? "")?.device === device &&
                        Address.family(other.address) === Address.family(session.address)
                );
                if (!back) {
                    report(`${far.name} has no session to ${device.name}. Write a neighbor for it there.`);
                    continue;
                }

                if (session.localAddress && Topology.keyOf(session.localAddress) !== Topology.keyOf(back.address)) {
                    report(
                        `local_address is ${session.localAddress}, but routing.bgp.neighbors.${back.name} on ${far.name} has the address ${back.address}. Write the same address at the two ends.`
                    );
                }
            }
        }

        return findings;
    }

    private static vrrp(holders: Holder[]): Finding[] {
        const findings: Finding[] = [];
        const bySegment = new Map<string, { holder: Holder; id: number; address: string }[]>();

        for (const holder of holders) {
            const segment = Address.prefixOf(holder.address);

            for (const group of holder.vrrp) {
                if (!Topology.keyOf(group.address) || Address.family(group.address) !== Address.family(holder.address)) continue;
                if (!Address.contains(segment, group.address)) continue;

                bySegment.set(segment, [...(bySegment.get(segment) ?? []), { holder, id: group.id, address: group.address }]);
            }
        }

        for (const members of bySegment.values()) {
            for (const member of members) {
                const where = `${member.holder.device.name} ${member.holder.where}`;
                const others = members.filter((other) => other.holder.device !== member.holder.device);

                const sameId = others.find(
                    (other) => other.id === member.id && Topology.keyOf(other.address) !== Topology.keyOf(member.address)
                );
                if (sameId) {
                    findings.push({
                        level: "error",
                        device: member.holder.device.name,
                        message: `VRRP ${member.id} on ${member.holder.where} has the address ${member.address}, but on ${sameId.holder.device.name} ${sameId.holder.where} it has ${sameId.address}. Write the same address for one VRRP group.`,
                    });
                }

                const sameAddress = others.find(
                    (other) => Topology.keyOf(other.address) === Topology.keyOf(member.address) && other.id !== member.id
                );
                if (sameAddress) {
                    findings.push({
                        level: "error",
                        device: member.holder.device.name,
                        message: `VRRP address ${member.address} has the ID ${member.id} on ${where}, but the ID ${sameAddress.id} on ${sameAddress.holder.device.name} ${sameAddress.holder.where}. Write the same ID for one VRRP group.`,
                    });
                }
            }
        }

        return findings;
    }

    private static byLsrId(devices: readonly Device[]): Map<string, Device> {
        return new Map(
            devices.flatMap((device) => {
                const lsrId = device.routing?.mpls?.ldp?.lsr_id;
                return lsrId ? [[lsrId, device] as const] : [];
            })
        );
    }

    private static pseudowires(devices: readonly Device[]): Finding[] {
        const byLsrId = CrossChecks.byLsrId(devices);

        return devices.flatMap((device) => {
            const own = device.routing?.mpls?.ldp?.lsr_id;
            return Object.entries(device.interfaces?.pseudowire ?? {}).flatMap(([name, pseudowire]): Finding[] => {
                const far = pseudowire && own ? byLsrId.get(pseudowire.peer) : undefined;
                if (!pseudowire || !far || far === device) return [];

                const back = Object.values(far.interfaces?.pseudowire ?? {}).find(
                    (other) => other?.peer === own && other?.pw_id === pseudowire.pw_id
                );
                const problem = back && CrossChecks.pseudowireBack(device, far, pseudowire, back);
                if (problem) return [{ level: "error", device: device.name, message: `interfaces.pseudowire.${name}${problem}` }];
                if (back) return [];
                return [
                    {
                        level: "error",
                        device: device.name,
                        message: `interfaces.pseudowire.${name}: ${pseudowire.peer} is the LSR ID of ${far.name}, but ${far.name} has no pseudowire to ${own} with pw_id ${pseudowire.pw_id}. Write one there, or correct peer and pw_id here.`,
                    },
                ];
            });
        });
    }

    private static pseudowireBack(device: Device, far: Device, pseudowire: Pseudowire, back: Pseudowire): string | undefined {
        if (back.mtu !== pseudowire.mtu)
            return `.mtu is ${pseudowire.mtu ?? "not set"}, but the mtu of the pseudowire on ${far.name} is ${back.mtu ?? "not set"}. A pseudowire starts only with the same MTU at the two ends (RFC 8077). Write the same mtu at the two ends.`;

        const ids = (owner: Device, vlans: readonly string[]) =>
            vlans
                .map((vlan) => owner.switching?.vlans?.[vlan]?.id ?? 0)
                .sort((a, b) => a - b)
                .join(", ");
        const near = pseudowire.trunk_vlans && ids(device, pseudowire.trunk_vlans);
        const away = back.trunk_vlans && ids(far, back.trunk_vlans);
        if (near === away) return undefined;
        const tagged = "The two ends must be the same (RFC 4448). Write trunk_vlans at the two ends, or remove it at the two ends.";
        if (near === undefined) return ` has untagged frames, but the pseudowire on ${far.name} has tagged VLANs. ${tagged}`;
        if (away === undefined) return `.trunk_vlans has tagged VLANs, but the pseudowire on ${far.name} has untagged frames. ${tagged}`;
        return `.trunk_vlans has VLAN IDs ${near}, but the pseudowire on ${far.name} has ${away}. A pseudowire does not change the VLAN ID of a frame. Write the same VLAN IDs at the two ends.`;
    }

    private static vplsSites(devices: readonly Device[]): Finding[] {
        const vlans = devices.flatMap((device) =>
            Object.entries(device.switching?.vlans ?? {}).flatMap(([name, vlan]) => (vlan?.vpls ? [{ device, name, vpls: vlan.vpls }] : []))
        );

        return vlans.flatMap(({ device, name, vpls }): Finding[] => {
            const at = `switching.vlans.${name}.vpls`;
            const problems = vlans.flatMap((far): string[] => {
                const takes = far.vpls.route_targets.export?.some((target) => vpls.route_targets.import?.includes(target));
                if (far.device === device || !takes) return [];

                const there = `VLAN ${far.name} of ${far.device.name}, in the same VPLS,`;
                if ((vpls.site_id === undefined) !== (far.vpls.site_id === undefined))
                    return [
                        `${at} has ${vpls.site_id === undefined ? "vpls_id" : "site_id"}, but ${there} has ${far.vpls.site_id === undefined ? "vpls_id" : "site_id"}. BGP and LDP cannot make a pseudowire between the two. Write the same key at each PE of the VPLS.`,
                    ];
                if (vpls.site_id !== undefined && vpls.site_id === far.vpls.site_id)
                    return [`${at}.site_id ${vpls.site_id} is also the site_id of ${there}. Give each PE of the VPLS a different site_id.`];
                if (vpls.vpls_id !== undefined && vpls.vpls_id !== far.vpls.vpls_id)
                    return [
                        `${at}.vpls_id is ${vpls.vpls_id}, but ${there} has ${far.vpls.vpls_id}. LDP cannot make a pseudowire between the two. Write the same vpls_id at each PE of the VPLS.`,
                    ];
                return [];
            });
            return problems.slice(0, 1).map((message) => ({ level: "error", device: device.name, message }));
        });
    }

    private static ldpTargets(devices: readonly Device[]): Finding[] {
        const byLsrId = CrossChecks.byLsrId(devices);

        return devices.flatMap((device) => {
            const ldp = device.routing?.mpls?.ldp;
            if (!ldp) return [];
            return (ldp.targets ?? []).flatMap((target): Finding[] => {
                const far = byLsrId.get(target);
                if (!far || far === device || far.routing?.mpls?.ldp?.targets?.includes(ldp.lsr_id)) return [];
                return [
                    {
                        level: "error",
                        device: device.name,
                        message: `routing.mpls.ldp.targets ${target} is the LSR ID of ${far.name}, but ${far.name} has no target to ${ldp.lsr_id}. Thus it can ignore the targeted hellos of this router. Write ${ldp.lsr_id} in routing.mpls.ldp.targets of ${far.name}.`,
                    },
                ];
            });
        });
    }

    private static rsvpTeTunnels(devices: readonly Device[], owners: ReadonlyMap<string, Holder>): Finding[] {
        const byLsrId = CrossChecks.byLsrId(devices);

        return devices.flatMap((device) =>
            Object.entries(device.routing?.mpls?.rsvp_te?.tunnels ?? {}).flatMap(([name, tunnel]): Finding[] => {
                const at = `routing.mpls.rsvp_te.tunnels.${name}`;
                const paths = [
                    [at, tunnel] as const,
                    ...Object.entries(tunnel.secondary_paths ?? {}).map(
                        ([path, settings]) => [`${at}.secondary_paths.${path}`, settings] as const
                    ),
                ];
                const crossed = [
                    ...paths.flatMap(([where, path]) =>
                        (path.explicit_path ?? []).map((hop, index) => ({
                            where: `${where}.explicit_path[${index}].address ${hop.address}`,
                            far: owners.get(Topology.keyOf(hop.address) ?? "")?.device,
                        }))
                    ),
                    { where: `${at}.destination ${tunnel.destination}`, far: byLsrId.get(tunnel.destination) },
                ];
                return crossed.flatMap(({ where, far }): Finding[] =>
                    far && far !== device && !far.routing?.mpls?.rsvp_te
                        ? [
                              {
                                  level: "error",
                                  device: device.name,
                                  message: `${where} is an address of ${far.name}, but ${far.name} does not run RSVP-TE. Thus the tunnel does not start. Write routing.mpls.rsvp_te.interfaces on ${far.name}.`,
                              },
                          ]
                        : []
                );
            })
        );
    }

    private static adminGroups(devices: readonly Device[]): Finding[] {
        const first = new Map<string, { device: string; bit: number }>();
        return devices.flatMap((device) =>
            Object.entries(device.routing?.mpls?.rsvp_te?.admin_groups ?? {}).flatMap(([name, bit]): Finding[] => {
                if (bit === undefined) return [];
                const seen = first.get(name);
                if (!seen) {
                    first.set(name, { device: device.name, bit });
                    return [];
                }
                if (seen.bit === bit) return [];
                return [
                    {
                        level: "error",
                        device: device.name,
                        message: `routing.mpls.rsvp_te.admin_groups.${name} is bit ${bit}, but it is bit ${seen.bit} on ${seen.device}. Write the same bit on each router.`,
                    },
                ];
            })
        );
    }

    private static virtualLinks(devices: readonly Device[]): Finding[] {
        const backbone = (device: Device) => device.routing?.ospf?.areas["0.0.0.0"]?.virtual_links ?? [];
        const byRouterId = new Map(
            devices.flatMap((device) => {
                const routerId = device.routing?.router_id;
                return routerId ? [[routerId, device] as const] : [];
            })
        );

        return devices.flatMap((device) => {
            const own = device.routing?.router_id;
            return backbone(device).flatMap((link, index): Finding[] => {
                const far = own ? byRouterId.get(link.router_id) : undefined;
                if (!far || far === device) return [];
                if (backbone(far).some((back) => back.router_id === own && back.transit_area_id === link.transit_area_id)) return [];
                return [
                    {
                        level: "error",
                        device: device.name,
                        message: `routing.ospf.areas.0.0.0.0.virtual_links[${index}]: ${link.router_id} is the router ID of ${far.name}, but ${far.name} has no virtual link through ${link.transit_area_id} to ${own}. Write one there, or correct router_id and transit_area_id here.`,
                    },
                ];
            });
        });
    }

    private static tunnels(devices: readonly Device[], owners: Map<string, Holder>): Finding[] {
        const findings: Finding[] = [];

        const ends: TunnelEnd[] = devices.flatMap((device) => [
            ...Object.entries(device.interfaces?.gre ?? {}).flatMap(([name, tunnel]) =>
                tunnel ? [{ device, where: `interfaces.gre.${name}`, kind: "gre" as const, tunnel }] : []
            ),
            ...Object.entries(device.interfaces?.vxlan ?? {}).flatMap(([name, tunnel]) =>
                tunnel && !tunnel.evpn ? [{ device, where: `interfaces.vxlan.${name}`, kind: "vxlan" as const, tunnel }] : []
            ),
            ...Object.entries(device.interfaces?.ipsec ?? {}).flatMap(([name, tunnel]) =>
                tunnel ? [{ device, where: `interfaces.ipsec.${name}`, kind: "ipsec" as const, tunnel }] : []
            ),
            ...Object.entries(device.firewall?.ipsec ?? {}).flatMap(([name, tunnel]) =>
                tunnel ? [{ device, where: `firewall.ipsec.${name}`, kind: "ipsec" as const, tunnel }] : []
            ),
        ]);

        const same = (a: string, b: string) => Topology.keyOf(a) !== undefined && Topology.keyOf(a) === Topology.keyOf(b);
        const vniOf = (end: TunnelEnd) => (end.kind === "vxlan" ? (end.tunnel as Vxlan).vni : undefined);

        for (const end of ends) {
            const far = owners.get(Topology.keyOf(end.tunnel.remote_address) ?? "")?.device;
            if (!far || far === end.device) continue;

            const report = (message: string) =>
                findings.push({ level: "error", device: end.device.name, message: `${end.where}: ${message}` });
            const kind = CrossChecks.TUNNEL_NAMES[end.kind];

            const back = ends.filter(
                (other) =>
                    other.device === far &&
                    other.kind === end.kind &&
                    same(other.tunnel.local_address, end.tunnel.remote_address) &&
                    same(other.tunnel.remote_address, end.tunnel.local_address)
            );
            const mirror = back.find((other) => vniOf(other) === vniOf(end)) ?? back[0];

            if (!mirror) {
                report(
                    `${end.tunnel.remote_address} is an address of ${far.name}, but ${far.name} has no ${kind} tunnel from it to ${end.tunnel.local_address}. Write the tunnel there, or correct the addresses here.`
                );
                continue;
            }

            if (end.kind === "ipsec") {
                const algorithms = (tunnel: IpsecTunnel) => JSON.stringify(CrossChecks.algorithms(tunnel));
                if (algorithms(end.tunnel as IpsecTunnel) !== algorithms(mirror.tunnel as IpsecTunnel))
                    report(
                        `the algorithms are different from ${far.name} ${mirror.where}. Write the same ike and esp at the two ends. Only the lifetimes can be different.`
                    );

                const authentication = CrossChecks.authentication(end, mirror);
                if (authentication) report(authentication);
                const selectors = CrossChecks.selectors(end, mirror);
                if (selectors) report(selectors);
                continue;
            }

            if (end.kind !== "vxlan" || mirror.kind !== "vxlan") continue;

            const ours = end.tunnel as Vxlan;
            const theirs = mirror.tunnel as Vxlan;
            if (ours.vni !== theirs.vni)
                report(`the VNI is ${ours.vni}, but ${far.name} ${mirror.where} has ${theirs.vni}. Write the same vni at the two ends.`);

            const port = ours.port ?? CrossChecks.VXLAN_PORT;
            const farPort = theirs.port ?? CrossChecks.VXLAN_PORT;
            if (port !== farPort)
                report(`the UDP port is ${port}, but ${far.name} ${mirror.where} has ${farPort}. Write the same port at the two ends.`);
        }

        return findings;
    }
}
