// Filtering becomes policies through the device and local-in policies to it. NAT becomes central source NAT and virtual IPs, and a port's ACL a stateless ACL.

import { Address } from "../../core/address";
import type {
    AclRule,
    Device,
    DynamicPoolNatRule,
    Family,
    FilterMatch,
    FilterRule,
    NatRule,
    PolicyIpsec,
    Ports,
    Prefix,
    Protocol,
    Service,
    TrafficSelector,
} from "../../model";
import { Derive } from "../../core/derive";
import { FortiOsIpsec } from "./ipsec";
import { FortiOsNames } from "./names";

import { FortiOsNode, FortiOsTree } from "./tree";

/** The address objects, groups and services rules name, each created once. */
class Objects {
    constructor(
        private readonly root: FortiOsNode,
        private readonly device: Device
    ) {}

    /** The address a rule names on one side: one prefix, a set, or everything. */
    address(prefix: string | undefined, set: string | undefined, family: Family): string {
        if (set) return this.group(set, Derive.addressSet(this.device, set), family);
        if (!prefix) return "all";

        return this.prefix(prefix, family);
    }

    private prefix(prefix: string, family: Family): string {
        const name = FortiOsNames.network(prefix);

        if (family === "ipv4") this.root.block("firewall address").entry(name).set("subnet", FortiOsNames.subnet(name));
        else this.root.block("firewall address6").entry(name).set("ip6", name);

        return name;
    }

    /**
     * A group of the members of one family, named once for both families. A group whose members are written outside Circuit holds `none`, the factory's address of no address, as 6.2.2 refuses a group without a member. Its comment is how the plan knows it.
     */
    group(name: string, members: readonly string[], family: Family): string {
        const table = family === "ipv4" ? "firewall addrgrp" : "firewall addrgrp6";
        const entry = this.root.block(table).entry(name);

        if (Derive.isExternal(this.device, name)) {
            entry.set("member", FortiOsTree.quote(FortiOsFirewall.NO_ADDRESS)).set("comment", FortiOsTree.quote(FortiOsFirewall.EXTERNAL));
            return name;
        }

        const names = members
            .filter((member) => FortiOsNames.familyOfPrefix(member) === family)
            .map((member) => this.prefix(member, family));
        entry.set("member", FortiOsTree.quoteAll([...new Set(names)]));
        return name;
    }

    /** A pool of one address, for source NAT to it, named after the address. */
    pool(address: string): string {
        this.root.block("firewall ippool").entry(address).set("startip", address).set("endip", address);
        return address;
    }

    /** A pool that gives each subscriber blocks of ports as it needs them, and logs each block, named after its prefix. */
    blockPool(rule: DynamicPoolNatRule): string {
        const name = FortiOsNames.network(rule.to_pool);
        const { first, last } = Address.range(name);

        const entry = this.root
            .block("firewall ippool")
            .entry(name)
            // Block sizes exist only in this type, so it comes first.
            .set("type", "port-block-allocation")
            .set("startip", Address.fromNumber(first, "ipv4"))
            .set("endip", Address.fromNumber(last, "ipv4"))
            .set("block-size", rule.port_set_size)
            .set("num-blocks-per-user", rule.port_sets_per_subscriber);
        // The device doesn't print its default (TRAPS.md).
        const timeout = rule.port_set_timeout;
        if (timeout !== undefined && timeout !== FortiOsFirewall.BLOCK_POOL.timeout.default) entry.set("pba-timeout", timeout);
        return name;
    }

    service(match: FilterMatch | undefined, family: Family): string {
        const { name, block } = FortiOsFirewall.serviceOf(match, family);

        // Transparent mode deletes the factory's services, `ALL` with them, so every protocol is a service of Circuit's own there.
        if (name === "ALL" && FortiOsNames.isTransparent(this.device)) {
            this.root.block("firewall service custom").entry(FortiOsFirewall.ALL_IN_TRANSPARENT).set("protocol", "IP");
            return FortiOsFirewall.ALL_IN_TRANSPARENT;
        }

        if (!block) return name;

        const entry = this.root.block("firewall service custom").entry(name);
        for (const [key, value] of block.settings) entry.set(key, value);
        return name;
    }
}

export class FortiOsFirewall {
    /** What `firewall ippool` takes in a pool of port blocks on 6.2.2: the ports in a block, the blocks one subscriber holds, and the seconds it keeps one unused. That is 30 when nothing says, which `show` doesn't print. */
    static readonly BLOCK_POOL = {
        size: { min: 64, max: 4096 },
        perSubscriber: { min: 1, max: 128 },
        timeout: { min: 3, max: 300, default: 30 },
    } as const;

    /** IP protocol numbers, for a protocol the platform names only by number. */
    static readonly PROTOCOL_NUMBER: Record<Protocol, number> = { tcp: 6, udp: 17, icmp: 1, gre: 47, esp: 50, ah: 51, ospf: 89, vrrp: 112 };

    /** The device's own services, by the name their guards take, with the protocol and port each listens on unless the config moves it. */
    private static readonly SERVICES = {
        ssh: { protocol: "tcp", port: 22 },
        https: { protocol: "tcp", port: 443 },
        http: { protocol: "tcp", port: 80 },
        telnet: { protocol: "tcp", port: 23 },
        snmp: { protocol: "udp", port: 161 },
        native: { protocol: "tcp", port: 541 },
    } as const;

    /** The comment of a group whose members are written outside Circuit, which the plan keeps as the device holds them. */
    static readonly EXTERNAL = "Members written outside Circuit";

    /** The factory's address of no address, 0.0.0.0/32 and ::/128, in each family. */
    static readonly NO_ADDRESS = "none";

    /** Every protocol, as a service of Circuit's own, for a device in transparent mode. */
    static readonly ALL_IN_TRANSPARENT = "circuit-all";

    /** A service's settings in the config: SNMP is in `monitoring`, the native protocol is `management.native_protocol`. */
    private static serviceSettings(device: Device, service: keyof typeof FortiOsFirewall.SERVICES): Service | undefined {
        if (service === "snmp") return device.monitoring?.snmp;
        if (service === "native") return device.management?.native_protocol;
        return device.management?.[service];
    }

    /** NAT rules of both directions that central NAT translates, which need it turned on. A NAT64 policy translates on its own. */
    static natRules(device: Device): NatRule[] {
        const nat = device.firewall?.nat;
        return [...(nat?.source ?? []), ...(nat?.destination ?? [])].filter((rule) => rule.then !== "nat64");
    }

    /** The address objects, groups, services and pools a rule names, each created once in its table. */
    static objects(root: FortiOsNode, device: Device): Objects {
        return new Objects(root, device);
    }

    /** Which families a rule applies to: its own, its addresses', or both. */
    static familiesOf(device: Device, match: FilterMatch | undefined): Family[] {
        if (match?.family) return [match.family];

        const prefixes = [FortiOsNames.single(match?.src), FortiOsNames.single(match?.dst)].filter(
            (prefix): prefix is Prefix => prefix !== undefined
        );
        if (prefixes.length) return [...new Set(prefixes.map(FortiOsNames.familyOfPrefix))];

        let families: Family[] = ["ipv4", "ipv6"];

        for (const set of [match?.src_address_set, match?.dst_address_set]) {
            // A set written outside Circuit may hold either family.
            if (!set || Derive.isExternal(device, set)) continue;

            const present = new Set(Derive.addressSet(device, set).map(FortiOsNames.familyOfPrefix));
            families = families.filter((family) => present.has(family));
        }

        return families;
    }

    /** A port or ports as the platform writes them in a service: `22`, `1000-2000`. */
    static portList(ports: Ports | undefined): string[] {
        if (ports === undefined) return [];

        const list = Array.isArray(ports) ? ports : [ports as number | { min: number; max: number }];
        return list.map((port) => (typeof port === "number" ? String(port) : `${port.min}-${port.max}`));
    }

    /** The service a rule matches, by name, with what it holds. `ALL` when the rule names no protocol and no port; ports without a protocol are TCP's and UDP's. */
    static serviceOf(match: FilterMatch | undefined, family: Family): { name: string; block?: FortiOsNode } {
        const protocol = match?.protocol;
        const destinations = FortiOsFirewall.portList(match?.dst_port);
        const sources = FortiOsFirewall.portList(match?.src_port);

        if (!protocol && !destinations.length && !sources.length) return { name: "ALL" };

        if (!protocol || protocol === "tcp" || protocol === "udp") {
            const ranges = (destinations.length ? destinations : ["1-65535"]).flatMap((destination) =>
                sources.length ? sources.map((source) => `${destination}:${source}`) : [destination]
            );

            const protocols = protocol ? [protocol] : (["tcp", "udp"] as const);
            const name = `${protocols.join("+")}/${destinations.join(",") || "any"}${sources.length ? ` from ${sources.join(",")}` : ""}`;
            const block = new FortiOsNode();
            for (const each of protocols) block.set(`${each}-portrange`, ranges.join(" "));
            return { name, block };
        }

        if (protocol === "icmp") {
            const kind = family === "ipv4" ? "ICMP" : "ICMP6";
            return { name: kind.toLowerCase(), block: new FortiOsNode().set("protocol", kind).set("icmptype", FortiOsTree.UNSET) };
        }

        const number = FortiOsFirewall.PROTOCOL_NUMBER[protocol];
        return { name: `protocol/${number}`, block: new FortiOsNode().set("protocol", "IP").set("protocol-number", number) };
    }

    /** A rule the platform keeps without being told: replies to a session it let through, and packets that belong to one, pass on their own. */
    static isImplied(rule: FilterRule): boolean {
        const state = rule.if?.connection_state;
        return (
            rule.then === "accept" &&
            state !== undefined &&
            state.length > 0 &&
            state.every((one) => one === "established" || one === "related")
        );
    }

    /** Who reaches the device's own services, alone: for a management VDOM, which routes no traffic of its own. */
    static managementOnly(root: FortiOsNode, device: Device): void {
        const localIns = { ipv4: 0, ipv6: 0 };
        const localInEntry = (family: Family) =>
            root.block(family === "ipv4" ? "firewall local-in-policy" : "firewall local-in-policy6").entry(++localIns[family]);

        FortiOsFirewall.management(localInEntry, new Objects(root, device), device);
    }

    static render(root: FortiOsNode, device: Device): void {
        const fw = device.firewall;
        const objects = new Objects(root, device);

        // A group written outside Circuit is there for whatever fills it, whether a rule uses it or not.
        for (const set of Derive.externalSets(device)) for (const family of ["ipv4", "ipv6"] as const) objects.group(set, [], family);

        const forward = fw?.filter?.forward;
        const policies = { ipv4: 0, ipv6: 0 };

        // A policy-based tunnel's policies come first: a forward rule before one would let its traffic out unencrypted (decision 219).
        for (const [name, tunnel] of FortiOsIpsec.policyTunnels(device))
            for (const selector of tunnel.traffic_selectors)
                FortiOsFirewall.ipsecPolicy(root.block("firewall policy").entry(++policies.ipv4), objects, device, name, tunnel, selector);

        for (const rule of forward?.rules ?? []) {
            if (FortiOsFirewall.isImplied(rule)) continue;

            for (const family of FortiOsFirewall.familiesOf(device, rule.if)) {
                const table = root.block(family === "ipv4" ? "firewall policy" : "firewall policy6");
                FortiOsFirewall.policy(table.entry(++policies[family]), objects, device, rule, family);
            }
        }

        // A packet no rule matched is accepted unless the chain drops it; the platform's own last word is deny.
        if (forward?.default_action !== "drop") {
            for (const family of ["ipv4", "ipv6"] as const) {
                const table = root.block(family === "ipv4" ? "firewall policy" : "firewall policy6");
                FortiOsFirewall.policy(table.entry(++policies[family]), objects, device, { then: "accept" }, family);
            }
        }

        const localIns = { ipv4: 0, ipv6: 0 };
        const localInEntry = (family: Family) =>
            root.block(family === "ipv4" ? "firewall local-in-policy" : "firewall local-in-policy6").entry(++localIns[family]);

        FortiOsFirewall.management(localInEntry, objects, device);

        const input = fw?.filter?.input;

        for (const rule of input?.rules ?? []) {
            if (FortiOsFirewall.isImplied(rule)) continue;

            for (const family of FortiOsFirewall.familiesOf(device, rule.if)) {
                FortiOsFirewall.localIn(localInEntry(family), objects, device, rule, family);
            }
        }

        if (input?.default_action === "drop") {
            for (const family of ["ipv4", "ipv6"] as const) {
                FortiOsFirewall.localIn(localInEntry(family), objects, device, { then: "drop" }, family);
            }
        }

        // NAT64 rules are NAT64 policies (FortiOsNat64).
        (fw?.nat?.source ?? [])
            .filter((rule) => rule.then !== "nat64")
            .forEach((rule, index) =>
                FortiOsFirewall.sourceNat(root.block("firewall central-snat-map").entry(index + 1), objects, device, rule)
            );
        (fw?.nat?.destination ?? []).forEach((rule, index) =>
            FortiOsFirewall.destinationNat(root.block("firewall vip").entry(`dnat-${index + 1}`), device, rule)
        );

        FortiOsFirewall.acls(root, objects, device);
    }

    /**
     * Who reaches the device's own services: each service with sources to allow accepts them and refuses everyone else, ahead of the input chain. Services sharing their sources share the policies, named after `management.allow` or the service.
     */
    private static management(entry: (family: Family) => FortiOsNode, objects: Objects, device: Device): void {
        type Services = typeof FortiOsFirewall.SERVICES;

        const guards = new Map<string, { sources: readonly string[]; services: string[] }>();

        for (const [service, listener] of Object.entries(FortiOsFirewall.SERVICES) as [keyof Services, Services[keyof Services]][]) {
            const settings = FortiOsFirewall.serviceSettings(device, service);
            const sources = settings?.allow ?? FortiOsNames.allowed(device);
            if (!settings || !sources.length) continue;

            const name = settings.allow ? `circuit-${service}` : "circuit-management";
            const guard = guards.get(name) ?? { sources, services: [] };
            guard.services.push(objects.service({ protocol: listener.protocol, dst_port: settings.port ?? listener.port }, "ipv4"));
            guards.set(name, guard);
        }

        for (const [name, guard] of guards) {
            for (const family of ["ipv4", "ipv6"] as const) {
                const services = FortiOsTree.quoteAll(guard.services);

                if (guard.sources.some((source) => FortiOsNames.familyOfPrefix(source) === family)) {
                    const accept = entry(family);
                    accept.set("intf", FortiOsTree.quote("any"));
                    accept.set("srcaddr", FortiOsTree.quote(objects.group(name, guard.sources, family)));
                    accept.set("dstaddr", FortiOsTree.quote("all"));
                    accept.set("action", "accept");
                    accept.set("service", services);
                    accept.set("schedule", FortiOsTree.quote("always"));
                    accept.set("comments", FortiOsTree.quote("Management from allowed sources"));
                }

                const deny = entry(family);
                deny.set("intf", FortiOsTree.quote("any"));
                deny.set("srcaddr", FortiOsTree.quote("all"));
                deny.set("dstaddr", FortiOsTree.quote("all"));
                deny.set("action", "deny");
                deny.set("service", services);
                deny.set("schedule", FortiOsTree.quote("always"));
                deny.set("comments", FortiOsTree.quote("Management from anywhere else"));
            }
        }
    }

    static interfaceOf(device: Device, name: string | undefined): string {
        return FortiOsTree.quote(name ? FortiOsNames.of(device, name) : "any");
    }

    /** A rejection answers the sender, and the platform's deny is silent otherwise. */
    private static policy(entry: FortiOsNode, objects: Objects, device: Device, rule: FilterRule, family: Family): void {
        const match = rule.if;

        entry.set("srcintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.in_interface)));
        entry.set("dstintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.out_interface)));
        entry.set("srcaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.src), match?.src_address_set, family)));
        entry.set("dstaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.dst), match?.dst_address_set, family)));
        entry.set("action", rule.then === "accept" ? "accept" : "deny");
        entry.set("schedule", FortiOsTree.quote("always"));
        entry.set("service", FortiOsTree.quote(objects.service(match, family)));

        // The device gives a deny policy `logtraffic disable` of its own accord.
        if (rule.then !== "accept") entry.set("logtraffic", "disable");
        if (rule.then === "accept" && !device.system?.hardware_offload && !rule.fast_path) entry.set("auto-asic-offload", "disable");
        if (rule.description) entry.set("comments", FortiOsTree.quote(rule.description));
        if (rule.then === "reject") entry.set("send-deny-packet", "enable");
    }

    /**
     * A policy-based tunnel's policy for one selector. Traffic from the local prefix to the remote prefix, arriving on the interfaces toward the local prefix, goes into the tunnel, and `inbound` lets the far end's traffic in. 6.2 takes `action ipsec` only with named interfaces, the tunnel's own as `dstintf`.
     */
    private static ipsecPolicy(
        entry: FortiOsNode,
        objects: Objects,
        device: Device,
        name: string,
        tunnel: PolicyIpsec,
        selector: TrafficSelector
    ): void {
        // `unsupported()` refuses a selector with no interface toward it, and IPv6.
        const inward = FortiOsIpsec.inward(device, selector.local_prefix).map((each) => FortiOsNames.of(device, each));
        entry.set("srcintf", FortiOsTree.quoteAll(inward));
        entry.set("dstintf", FortiOsIpsec.outgoing(device, tunnel.local_address));
        entry.set("srcaddr", FortiOsTree.quote(objects.address(selector.local_prefix, undefined, "ipv4")));
        entry.set("dstaddr", FortiOsTree.quote(objects.address(selector.remote_prefix, undefined, "ipv4")));
        entry.set("action", "ipsec");
        entry.set("schedule", FortiOsTree.quote("always"));
        entry.set("service", FortiOsTree.quote(objects.service(undefined, "ipv4")));
        if (!device.system?.hardware_offload) entry.set("auto-asic-offload", "disable");
        entry.set("inbound", "enable");
        entry.set("vpntunnel", FortiOsTree.quote(name));
        if (tunnel.description) entry.set("comments", FortiOsTree.quote(tunnel.description));
    }

    private static localIn(entry: FortiOsNode, objects: Objects, device: Device, rule: FilterRule, family: Family): void {
        const match = rule.if;

        entry.set("intf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.in_interface)));
        entry.set("srcaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.src), match?.src_address_set, family)));
        entry.set("dstaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.dst), match?.dst_address_set, family)));
        entry.set("action", rule.then === "accept" ? "accept" : "deny");
        entry.set("service", FortiOsTree.quote(objects.service(match, family)));
        entry.set("schedule", FortiOsTree.quote("always"));
        if (rule.description) entry.set("comments", FortiOsTree.quote(rule.description));
    }

    /** Source NAT: to the outgoing interface's address, to a pool of one address, or to a pool that hands out blocks of ports. */
    private static sourceNat(entry: FortiOsNode, objects: Objects, device: Device, rule: NatRule): void {
        const match = rule.if;

        entry.set("orig-addr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.src), match?.src_address_set, "ipv4")));
        entry.set("srcintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.in_interface)));
        entry.set("dst-addr", FortiOsTree.quote(objects.address(FortiOsNames.single(match?.dst), match?.dst_address_set, "ipv4")));
        entry.set("dstintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.out_interface)));
        if (match?.protocol) entry.set("protocol", FortiOsFirewall.PROTOCOL_NUMBER[match.protocol]);

        const ports = FortiOsFirewall.portList(match?.src_port);

        if ("to_pool" in rule) {
            // `unsupported()` refuses a deterministic pool.
            if (rule.port_allocation === "dynamic") entry.set("nat-ippool", FortiOsTree.quote(objects.blockPool(rule)));
        } else if (rule.then === "snat") {
            objects.pool(rule.to_address);
            entry.set("nat-ippool", FortiOsTree.quote(rule.to_address));
            // A pool keeps the source port only when told which.
            if (ports.length) entry.set("orig-port", ports[0]!).set("nat-port", rule.to_port ?? ports[0]!);
        } else if (ports.length) {
            entry.set("orig-port", ports[0]!);
        }

        if (rule.description) entry.set("comments", FortiOsTree.quote(rule.description));
    }

    /** Destination NAT, as a virtual IP: the address it answers on, and the port it forwards when the rule names one. */
    private static destinationNat(entry: FortiOsNode, device: Device, rule: NatRule): void {
        if (rule.then !== "dnat") return;

        const match = rule.if;
        const dst = FortiOsNames.single(match?.dst);
        const src = FortiOsNames.single(match?.src);
        if (rule.description) entry.set("comment", FortiOsTree.quote(rule.description));
        if (dst) entry.set("extip", Address.host(FortiOsNames.withLength(dst)));
        entry.set("extintf", FortiOsFirewall.interfaceOf(device, FortiOsNames.single(match?.in_interface)));

        const sources = src ? [src] : match?.src_address_set ? Derive.addressSet(device, match.src_address_set) : [];
        if (sources.length) entry.set("src-filter", FortiOsTree.quoteAll(sources.map(FortiOsNames.network)));

        const ports = FortiOsFirewall.portList(match?.dst_port);
        if (ports.length) entry.set("portforward", "enable");
        entry.set("mappedip", FortiOsTree.quote(rule.to_address));

        if (ports.length) {
            if (match?.protocol === "udp") entry.set("protocol", "udp");
            entry.set("extport", ports[0]!);
            entry.set("mappedport", rule.to_port ?? ports[0]!);
        }
    }

    /**
     * A port's ACL as the platform's stateless ACLs, which only drop: each rule that drops becomes one, of each family it applies to. What no rule drops passes, so the rules that accept after the last drop are already there; `unsupported()` refuses one before a drop.
     */
    private static acls(root: FortiOsNode, objects: Objects, device: Device): void {
        const counters = { ipv4: 0, ipv6: 0 };

        for (const [port, settings] of Derive.ports(device)) {
            if (!settings.ingress_acl) continue;

            for (const rule of device.switching?.acls?.[settings.ingress_acl] ?? []) {
                if (rule.then !== "drop") continue;

                const { vlan: _, ...match } = rule.if ?? {};

                for (const family of FortiOsFirewall.familiesOf(device, match)) {
                    const entry = root.block(family === "ipv4" ? "firewall acl" : "firewall acl6").entry(++counters[family]);
                    if (rule.description) entry.set("comments", FortiOsTree.quote(rule.description));
                    entry.set("interface", FortiOsTree.quote(FortiOsNames.of(device, port)));
                    entry.set("srcaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match.src), undefined, family)));
                    entry.set("dstaddr", FortiOsTree.quote(objects.address(FortiOsNames.single(match.dst), undefined, family)));
                    entry.set("service", FortiOsTree.quote(objects.service(match, family)));
                }
            }
        }
    }

    /** Whether a port's ACL drops before it accepts: an accept before a drop is an exception the platform's ACLs cannot hold. */
    static acceptsBeforeDrop(rules: readonly AclRule[]): boolean {
        const lastDrop = rules.map((rule) => rule.then).lastIndexOf("drop");
        return rules.slice(0, Math.max(0, lastDrop)).some((rule) => rule.then === "accept");
    }
}
