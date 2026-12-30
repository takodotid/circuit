import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { BoundHost, Device, Lag, Port } from "../../model";
import type { Group } from "../line-diff";
import type { Step } from "../platform";
import { VrpAcls } from "./acls";
import { VrpPolicies } from "./policies";

type Bound = { name: string; where: string; settings: Port | Lag };

export class VrpSwitching {
    private static readonly MAX_BOUND_ADDRESSES = 256;

    private static readonly SERVICE_TAG = "0x88a8";

    private static readonly RULE_STEP = 5;

    private static readonly HOST_LINE = /^(user-bind static|mac-address static) /;

    private static readonly UNDONE_IN_FULL = /^(user-bind static|mac-address static|port vlan-mapping|port mux-vlan enable|subordinate) /;

    private static readonly COMMUNITY_LIST = "subordinate group ";

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        const noRaGuard = "V200R005 has no RA guard and no ND snooping. Remove it.";
        if (device.switching?.ra_guard) found.push(`switching.ra_guard: ${noRaGuard}`);
        const holders = Derive.switchedHolders(device).filter(({ settings }) => !("in_lag" in settings && settings.in_lag));
        for (const { where, settings } of holders) if (settings.ra_trusted) found.push(`${where}.ra_trusted: ${noRaGuard}`);
        for (const { where, settings } of device.switching?.dhcp_snooping ? Derive.switchedHolders(device) : [])
            if (settings.qinq_vlan)
                found.push(
                    `${where}.qinq_vlan with switching.dhcp_snooping: On VRP, Circuit enables DHCP snooping on all VLANs. Remove one of the two.`
                );
        for (const { where, settings } of Derive.switchedHolders(device))
            if (settings.tpid === VrpSwitching.SERVICE_TAG && settings.qinq_vlan)
                found.push(
                    `${where}.tpid on a QinQ port: The switch rejects a TPID there with "the type of the port is dot1q-tunnel". Remove tpid.`
                );
        const { innerVlans } = Derive.stackedTags(device);
        for (const where of innerVlans)
            found.push(
                `${where}: A VLAN interface on V200R005 cannot terminate an inner VLAN, and Circuit cannot write a sub-interface of a routed port at this time. Remove inner_vlan_id.`
            );
        found.push(...VrpSwitching.privateVlanGaps(device));

        const stpOf = (settings: Port | Lag) => (typeof settings.stp === "object" ? settings.stp : undefined);
        const edges = holders.filter(({ settings }) => stpOf(settings)?.edge);
        if (edges.some(({ settings }) => stpOf(settings)?.bpdu_guard)) {
            for (const { where, settings } of edges)
                if (!stpOf(settings)?.bpdu_guard)
                    found.push(
                        `${where}.stp without bpdu_guard: The switch has one setting for all edge ports. Write bpdu_guard on each of them.`
                    );
        }

        found.push(...VrpSwitching.boundGaps(device));
        return found;
    }

    static experimental(device: Device): string[] {
        const found: string[] = [];
        if (device.switching?.dhcp_snooping) found.push("switching.dhcp_snooping");
        if (device.switching?.arp_inspection) found.push("switching.arp_inspection");

        for (const { where, settings } of Derive.switchedHolders(device)) {
            const stp = typeof settings.stp === "object" ? settings.stp : undefined;
            if (stp?.bpdu_guard) found.push(`${where}.stp.bpdu_guard`);
            if (stp?.guard) found.push(`${where}.stp.guard`);
            if (settings.dhcp_trusted) found.push(`${where}.dhcp_trusted`);
            if (settings.qinq_vlan) found.push(`${where}.qinq_vlan`);
            if (settings.bound_to) found.push(`${where}.bound_to`);
            if (settings.vlan_translation) found.push(`${where}.vlan_translation`);
            if (settings.tpid === VrpSwitching.SERVICE_TAG && !settings.qinq_vlan) found.push(`${where}.tpid`);
        }

        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {}))
            if (vlan?.private_vlan) found.push(`switching.vlans.${name}.private_vlan`);
        return found;
    }

    static head(line: string): string | undefined {
        return VrpSwitching.UNDONE_IN_FULL.test(line) ? line : undefined;
    }

    static muxChange(groups: Group[], parse: (list: string) => number[], format: (ids: number[]) => string): void {
        const prefix = VrpSwitching.COMMUNITY_LIST;
        const top = groups.find((group) => group.path.length === 0);
        const batches = (top?.remove ?? []).filter((line) => line.startsWith("vlan batch "));
        const gone = batches.flatMap((line) => parse(line.slice("vlan batch ".length)));

        for (const group of groups) {
            if (!/^vlan \d+$/.test(group.path[0] ?? "")) continue;

            const old = group.remove.find((line) => line.startsWith(prefix));
            const fresh = group.add.find((line) => line.startsWith(prefix));
            const before = old ? parse(old.slice(prefix.length)) : [];
            const after = fresh ? parse(fresh.slice(prefix.length)) : [];
            const removed = before.filter((id) => !after.includes(id) && !gone.includes(id));
            const added = after.filter((id) => !before.includes(id));
            const separateGone = (line: string) => gone.some((id) => line === `subordinate separate ${id}`);

            group.remove = group.remove.filter((line) => line !== old && !separateGone(line));
            if (removed.length) group.remove.push(`${prefix}${format(removed)}`);
            group.add = group.add.filter((line) => line !== fresh);
            if (added.length) group.add.push(`${prefix}${format(added)}`);
        }
    }

    static leaveMux(groups: Group[], current: string): Step[] {
        const leave = (header: string, lines: string[]): Step => ({
            title: `${header}, out of its MUX VLAN`,
            show: lines.map((line) => `- ${line}`),
            send: [header, ...lines.map((line) => `undo ${line}`), "quit"],
        });
        const isMux = (line: string) => line.startsWith("port mux-vlan enable ");
        const steps: Step[] = [];

        const top = groups.find((group) => group.path.length === 0);
        for (const header of top?.remove.filter((line) => line.startsWith("interface Eth-Trunk")) ?? []) {
            const block = current.split(`\n${header}\n`)[1]?.split("\n#")[0] ?? "";
            const lines = block
                .split("\n")
                .map((line) => line.trim())
                .filter(isMux);
            if (lines.length) steps.push(leave(header, lines));
        }

        for (const group of groups) {
            const [header] = group.path;
            const lines = group.remove.filter(isMux);
            if (!header?.startsWith("interface ") || group.path.length !== 1 || !lines.length) continue;

            group.remove = group.remove.filter((line) => !lines.includes(line));
            steps.push(leave(header, lines));
        }

        return steps;
    }

    static subordinatesFirst(ids: readonly number[], current: string, parse: (list: string) => number[]): number[][] {
        const lists = [...current.matchAll(/^ subordinate (?:separate|group) (.+)$/gm)].map((match) => match[1]!.trim());
        const subordinates = new Set(lists.flatMap(parse));
        const first = ids.filter((id) => subordinates.has(id));
        const rest = ids.filter((id) => !subordinates.has(id));
        return [first, rest].filter((list) => list.length);
    }

    static vlanLines(device: Device, name: string, batch: (ids: number[]) => string): string[] {
        const lines: string[] = [];
        const secondaries = Object.values(device.switching?.vlans ?? {}).filter((vlan) => vlan?.private_vlan?.primary === name);

        if (secondaries.length) {
            const ofType = (type: string) => secondaries.flatMap((vlan) => (vlan?.private_vlan?.type === type ? [vlan.id] : []));
            const [isolated] = ofType("isolated");
            const communities = ofType("community");
            lines.push("mux-vlan");
            if (isolated !== undefined) lines.push(`subordinate separate ${isolated}`);
            if (communities.length) lines.push(`${VrpSwitching.COMMUNITY_LIST}${batch(communities)}`);
        }

        if (device.switching?.arp_inspection) lines.push("arp anti-attack check user-bind enable");
        return lines;
    }

    static portLines(device: Device, name: string, settings: Port | Lag): string[] {
        const lines: string[] = [];
        if (settings.tpid === VrpSwitching.SERVICE_TAG) lines.push(`qinq protocol ${settings.tpid.slice("0x".length)}`);
        for (const { from, to } of settings.vlan_translation ?? [])
            lines.push(`port vlan-mapping vlan ${from} map-vlan ${device.switching?.vlans?.[to]?.id}`);

        const access = settings.access_vlan;
        const id = access ? device.switching?.vlans?.[access]?.id : undefined;
        if (access && VrpSwitching.inPrivateVlan(device, access)) lines.push(`port mux-vlan enable vlan ${id}`);

        return [...lines, ...VrpSwitching.boundPortLines(name, settings)];
    }

    private static boundPortLines(name: string, settings: Port | Lag): string[] {
        if (!settings.bound_to) return [];

        return [
            "mac-address learning disable action discard",
            "ip source check user-bind enable",
            `traffic-filter ipv6 acl ${VrpSwitching.boundAcl(name)} inbound`,
        ];
    }

    static boundLines(device: Device, nameOf: (name: string) => string): string[] {
        const lines: string[] = [];

        for (const { name, settings } of VrpSwitching.bound(device)) {
            const vlan = device.switching?.vlans?.[settings.access_vlan ?? ""]?.id;
            const iface = nameOf(name);

            for (const host of settings.bound_to ?? []) {
                const mac = VrpSwitching.mac(host.mac);
                for (const address of VrpSwitching.ipv4Of(host))
                    lines.push(`user-bind static ip-address ${address} mac-address ${mac} interface ${iface} vlan ${vlan}`);
                lines.push(`mac-address static ${mac} ${iface} vlan ${vlan}`);
            }
        }

        return lines;
    }

    static boundAcls(device: Device): string[] {
        const lines: string[] = [];

        for (const { name, settings } of VrpSwitching.bound(device)) {
            const sources = [...new Set((settings.bound_to ?? []).flatMap((host) => Derive.boundSources(host).ipv6))];
            const rules = [...sources.map((source) => `permit ipv6 source ${VrpPolicies.spell(Address.prefixOf(source))}`), "deny ipv6"];
            lines.push(
                VrpAcls.header(VrpSwitching.boundAcl(name), "ipv6"),
                ...rules.map((rule, index) => ` rule ${(index + 1) * VrpSwitching.RULE_STEP} ${rule}`),
                "#"
            );
        }

        return lines;
    }

    static hostLines(top: Group | undefined): { add: string[]; remove: string[] } {
        if (!top) return { add: [], remove: [] };

        const isHost = (line: string) => VrpSwitching.HOST_LINE.test(line);
        const taken = { add: top.add.filter(isHost), remove: top.remove.filter(isHost) };
        top.add = top.add.filter((line) => !isHost(line));
        top.remove = top.remove.filter((line) => !isHost(line));
        return taken;
    }

    private static privateVlanGaps(device: Device): string[] {
        const found: string[] = [];

        for (const [name, vlan] of Object.entries(device.switching?.vlans ?? {}))
            if (vlan?.private_vlan && device.switching?.arp_inspection)
                found.push(
                    `switching.vlans.${name}.private_vlan with switching.arp_inspection: On VRP, a private VLAN is a MUX VLAN, and the switch does not accept a VLAN with ARP inspection in it. Remove one of the two.`
                );

        for (const { where, settings } of Derive.switchedHolders(device)) {
            for (const vlan of [...(settings.trunk_vlans ?? []), ...(settings.native_vlan ? [settings.native_vlan] : [])])
                if (VrpSwitching.inPrivateVlan(device, vlan))
                    found.push(
                        `${where}.trunk_vlans ${vlan}, a private VLAN on a trunk: Circuit writes it as a MUX VLAN on access ports only. It is not known how a trunk transmits a MUX VLAN. Remove the VLAN from the trunk.`
                    );

            if (!settings.access_vlan || !VrpSwitching.inPrivateVlan(device, settings.access_vlan)) continue;
            if (settings.mac_limit !== undefined)
                found.push(
                    `${where}.mac_limit in a private VLAN: On VRP, a private VLAN is a MUX VLAN, which does not work with a MAC limit. Remove mac_limit.`
                );
            if (settings.bound_to)
                found.push(
                    `${where}.bound_to in a private VLAN: On VRP, a private VLAN is a MUX VLAN, and the switch does not accept a static MAC address in it. Remove bound_to.`
                );
        }

        return found;
    }

    private static inPrivateVlan(device: Device, name: string): boolean {
        const vlans = Object.values(device.switching?.vlans ?? {});
        return Boolean(device.switching?.vlans?.[name]?.private_vlan) || vlans.some((vlan) => vlan?.private_vlan?.primary === name);
    }

    private static boundGaps(device: Device): string[] {
        const found: string[] = [];
        const isIpv4 = (address: string) => Address.family(Address.host(address)) === "ipv4";

        for (const { where, settings } of VrpSwitching.bound(device)) {
            const hosts = settings.bound_to ?? [];
            if (hosts.length > 1 && hosts.some((host) => host.addresses.some((address) => !isIpv4(address))))
                found.push(
                    `${where}.bound_to, IPv6 addresses on a port of more than one host: V200R005 cannot bind an IPv6 address to a MAC address. Bind one host.`
                );

            hosts.forEach((host, index) => {
                for (const address of host.addresses.filter(isIpv4))
                    if (VrpSwitching.count(address) > VrpSwitching.MAX_BOUND_ADDRESSES)
                        found.push(
                            `${where}.bound_to[${index}].addresses ${address}: The prefix has more than ${VrpSwitching.MAX_BOUND_ADDRESSES} addresses, and the switch has a line for each address. Write a smaller prefix.`
                        );
            });

            if (settings.mac_limit !== undefined)
                found.push(`${where}.mac_limit with bound_to: A port with bound_to does not learn MAC addresses. Remove mac_limit.`);
            const acl = "ingress_acl" in settings ? settings.ingress_acl : undefined;
            if (VrpAcls.portLines(device, acl).some((line) => line.includes(" ipv6 acl ")))
                found.push(
                    `${where}.ingress_acl with IPv6 rules and bound_to: The port accepts only one IPv6 ACL, and bound_to uses it. Remove the IPv6 rules, or remove bound_to.`
                );
        }

        return found;
    }

    private static bound(device: Device): Bound[] {
        const ports = Derive.ports(device).map(([name, settings]): Bound => ({ name, where: `interfaces.ethernet.${name}`, settings }));
        const lags = Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, settings]): Bound[] =>
            settings ? [{ name, where: `interfaces.lag.${name}`, settings }] : []
        );
        return [...ports, ...lags].filter(({ settings }) => settings.bound_to);
    }

    private static boundAcl(name: string): string {
        return `bound-${name}`;
    }

    private static mac(mac: string): string {
        const hex = mac.toLowerCase().replace(/[^0-9a-f]/g, "");
        return [hex.slice(0, 4), hex.slice(4, 8), hex.slice(8)].join("-");
    }

    private static count(address: string): bigint {
        const { first, last } = Address.range(Address.withLength(address));
        return last - first + 1n;
    }

    private static ipv4Of(host: BoundHost): string[] {
        return host.addresses
            .filter((address) => Address.family(Address.host(address)) === "ipv4")
            .flatMap((address) => {
                if (VrpSwitching.count(address) > VrpSwitching.MAX_BOUND_ADDRESSES) return [];

                const { first, last } = Address.range(Address.withLength(address));
                const each: string[] = [];
                for (let value = first; value <= last; value++) each.push(Address.fromNumber(value, "ipv4"));
                return each;
            });
    }
}
