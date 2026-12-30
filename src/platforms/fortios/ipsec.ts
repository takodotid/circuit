import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import type { Device, Ipsec, IpsecEncryption, IpsecEsp, IpsecIke, IpsecIntegrity, IpsecTunnel, PolicyIpsec } from "../../model";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

export class FortiOsIpsec {
    private static readonly ENCRYPTION: Record<IpsecEncryption, string> = {
        "aes-128-cbc": "aes128",
        "aes-256-cbc": "aes256",
        "aes-128-gcm": "aes128gcm",
        "aes-256-gcm": "aes256gcm",
    };

    private static readonly HASH: Record<IpsecIntegrity | IpsecIke["prf"], string> = {
        "hmac-sha2-256-128": "sha256",
        "hmac-sha2-512-256": "sha512",
        "hmac-sha2-256": "sha256",
        "hmac-sha2-512": "sha512",
    };

    static readonly DEFAULT_LIFETIME = { ike: 86_400, esp: 43_200 } as const;

    private static readonly LIFETIME = { min: 120, max: 172_800 } as const;

    private static readonly LIVENESS = { interval: 20, retries: 3, maxInterval: 3600, maxRetries: 10 } as const;

    private static readonly IPV6_SUFFIX = "-v6";

    private static readonly MAX_NAME = 35;

    private static readonly KEEPALIVE = { interval: 10, min: 10, max: 900 } as const;

    static tunnels(device: Device): [string, Ipsec][] {
        return Object.entries(device.interfaces?.ipsec ?? {}).flatMap(([name, tunnel]) => (tunnel ? [[name, tunnel]] : []));
    }

    static render(phase1: FortiOsNode, phase2: FortiOsNode, peers: FortiOsNode, certificates: FortiOsNode, device: Device): void {
        if (FortiOsIpsec.tunnels(device).some(([, tunnel]) => tunnel.remote_identity)) certificates.set("subject-match", "value");

        for (const [name, tunnel] of FortiOsIpsec.tunnels(device)) {
            const ipv6 = Address.family(tunnel.remote_address) === "ipv6";
            const { ike, esp } = tunnel;
            const check = tunnel.liveness_check || undefined;

            const entry = phase1.entry(name).set("interface", FortiOsIpsec.outgoing(device, tunnel.local_address));
            if (ipv6) entry.set("ip-version", 6);
            entry.set("ike-version", 2).set(ipv6 ? "local-gw6" : "local-gw", Address.host(tunnel.local_address));
            if (tunnel.certificate) entry.set("authmethod", "signature");
            if (ike.lifetime !== FortiOsIpsec.DEFAULT_LIFETIME.ike) entry.set("keylife", ike.lifetime);
            entry
                .set("peertype", tunnel.ca_certificate ? "peer" : "any")
                .set("net-device", "disable")
                .set("proposal", FortiOsIpsec.ikeProposal(ike));
            if (check) entry.set("dpd", "on-idle");
            if (tunnel.liveness_check === false) entry.set("dpd", "disable");
            if (tunnel.nat_traversal === "always") entry.set("nattraversal", "forced");
            const keepalive = tunnel.nat_keepalive;
            if (keepalive !== undefined && keepalive !== FortiOsIpsec.KEEPALIVE.interval) entry.set("keepalive", keepalive);
            entry.set("dhgrp", ike.dh_group).set(ipv6 ? "remote-gw6" : "remote-gw", tunnel.remote_address);
            FortiOsIpsec.credentials(entry, peers, name, tunnel, tunnel.remote_identity?.distinguished_name);
            if (check && check.retries !== FortiOsIpsec.LIVENESS.retries) entry.set("dpd-retrycount", check.retries);
            if (check && check.interval !== FortiOsIpsec.LIVENESS.interval) entry.set("dpd-retryinterval", check.interval);

            FortiOsIpsec.child(phase2.entry(name), name, esp);
            if (FortiOsIpsec.carriesIpv6(tunnel))
                FortiOsIpsec.child(phase2.entry(`${name}${FortiOsIpsec.IPV6_SUFFIX}`), name, esp)
                    .set("src-addr-type", "subnet6")
                    .set("dst-addr-type", "subnet6");
        }
    }

    private static credentials(entry: FortiOsNode, peers: FortiOsNode, name: string, tunnel: IpsecTunnel, subject?: string): void {
        if (tunnel.pre_shared_key) entry.set("psksecret", FortiOsTree.quote(Secrets.marker(tunnel.pre_shared_key)));
        if (tunnel.certificate) entry.set("certificate", FortiOsTree.quote(tunnel.certificate));
        if (!tunnel.ca_certificate) return;

        const peer = subject === undefined ? tunnel.ca_certificate : name;
        entry.set("peer", FortiOsTree.quote(peer));
        peers.entry(peer).set("ca", FortiOsTree.quote(tunnel.ca_certificate));
        if (subject !== undefined) peers.entry(peer).set("subject", FortiOsTree.quote(subject));
    }

    static outgoing(device: Device, local: string): string {
        const holder = FortiOsNames.holderOf(device, Address.host(local));
        return holder ? FortiOsTree.quote(FortiOsNames.of(device, holder)) : '""';
    }

    static policyTunnels(device: Device): [string, PolicyIpsec][] {
        return Object.entries(device.firewall?.ipsec ?? {}).flatMap(([name, tunnel]) => (tunnel ? [[name, tunnel]] : []));
    }

    private static selectorName(name: string, index: number): string {
        return `${name}-${index + 1}`;
    }

    static renderPolicyBased(phase1: FortiOsNode, phase2: FortiOsNode, peers: FortiOsNode, device: Device): void {
        for (const [name, tunnel] of FortiOsIpsec.policyTunnels(device)) {
            const { ike, esp } = tunnel;
            const entry = phase1.entry(name).set("interface", FortiOsIpsec.outgoing(device, tunnel.local_address));
            entry.set("ike-version", 2).set("local-gw", Address.host(tunnel.local_address));
            if (tunnel.certificate) entry.set("authmethod", "signature");
            if (ike.lifetime !== FortiOsIpsec.DEFAULT_LIFETIME.ike) entry.set("keylife", ike.lifetime);
            entry.set("peertype", tunnel.ca_certificate ? "peer" : "any").set("proposal", FortiOsIpsec.ikeProposal(ike));
            if (tunnel.liveness_check === false) entry.set("dpd", "disable");
            entry.set("dhgrp", ike.dh_group).set("remote-gw", tunnel.remote_address);
            FortiOsIpsec.credentials(entry, peers, name, tunnel);

            tunnel.traffic_selectors.forEach((selector, index) =>
                FortiOsIpsec.child(phase2.entry(FortiOsIpsec.selectorName(name, index)), name, esp)
                    .set("src-subnet", FortiOsNames.subnet(selector.local_prefix))
                    .set("dst-subnet", FortiOsNames.subnet(selector.remote_prefix))
            );
        }
    }

    static inward(device: Device, prefix: string): string[] {
        const overlaps = (network: string) => Address.contains(prefix, network) || Address.contains(network, prefix);
        const found = FortiOsNames.addressed(device).filter((name) =>
            FortiOsNames.addressesOf(FortiOsNames.settingsOf(device, name)).some((address) => overlaps(FortiOsNames.network(address)))
        );

        for (const route of device.routing?.static_routes ?? []) {
            if (!Address.contains(prefix, route.prefix)) continue;
            const via = route.interface ?? (route.next_hop ? FortiOsNames.interfaceFor(device, route.next_hop, route.vrf) : undefined);
            if (via && !found.includes(via)) found.push(via);
        }

        return found;
    }

    static child(entry: FortiOsNode, name: string, esp: IpsecEsp): FortiOsNode {
        entry.set("phase1name", FortiOsTree.quote(name)).set("proposal", FortiOsIpsec.espProposal(esp));
        if (esp.pfs_group) entry.set("dhgrp", esp.pfs_group);
        else entry.set("pfs", "disable");
        if (esp.lifetime !== FortiOsIpsec.DEFAULT_LIFETIME.esp) entry.set("keylifeseconds", esp.lifetime);
        return entry;
    }

    private static carriesIpv6(tunnel: Ipsec): boolean {
        return FortiOsIpsec.ofFamily(tunnel, "ipv6").length > 0;
    }

    private static ofFamily(tunnel: Ipsec, family: "ipv4" | "ipv6"): NonNullable<Ipsec["addresses"]>[number][] {
        return (tunnel.addresses ?? []).filter(
            (entry) => Address.family(Address.host(typeof entry === "string" ? entry : entry.address)) === family
        );
    }

    static tunnelGaps(where: string, tunnel: Pick<IpsecTunnel, "ike" | "esp" | "local_address">, device: Device): string[] {
        const found: string[] = [];
        const { ike, esp } = tunnel;

        if (!FortiOsNames.holderOf(device, Address.host(tunnel.local_address)))
            found.push(
                `${where}.local_address: No interface has the address ${Address.host(tunnel.local_address)}. Write the address of an interface.`
            );
        if (ike.integrity && FortiOsIpsec.HASH[ike.integrity] !== FortiOsIpsec.HASH[ike.prf])
            found.push(
                `${where}.ike.prf ${ike.prf} with integrity ${ike.integrity}: FortiOS uses the same hash for the two. Write the same hash in each.`
            );

        for (const [sa, lifetime] of [
            ["ike", ike.lifetime],
            ["esp", esp.lifetime],
        ] as const) {
            const { min, max } = FortiOsIpsec.LIFETIME;
            if (lifetime < min || lifetime > max)
                found.push(`${where}.${sa}.lifetime ${lifetime}: FortiOS accepts ${min} to ${max} seconds. Write a number in that range.`);
        }

        return found;
    }

    private static policyGaps(device: Device): string[] {
        const found: string[] = [];

        for (const [name, tunnel] of FortiOsIpsec.policyTunnels(device)) {
            const where = `firewall.ipsec.${name}`;
            found.push(...FortiOsIpsec.tunnelGaps(where, tunnel, device));

            for (const key of ["local_address", "remote_address"] as const)
                if (Address.family(Address.host(tunnel[key])) === "ipv6")
                    found.push(
                        `${where}.${key}: The two ends of a policy-based tunnel on FortiOS 6.2 must be IPv4 addresses. For IPv6, write a route-based tunnel in interfaces.ipsec.`
                    );

            tunnel.traffic_selectors.forEach((selector, index) => {
                const at = `${where}.traffic_selectors[${index}]`;
                if (FortiOsNames.familyOfPrefix(selector.local_prefix) === "ipv6") {
                    found.push(
                        `${at}: A policy-based tunnel on FortiOS 6.2 transmits IPv4 only. For IPv6, write a route-based tunnel in interfaces.ipsec.`
                    );
                    return;
                }
                if (!FortiOsIpsec.inward(device, selector.local_prefix).length)
                    found.push(
                        `${at}.local_prefix ${selector.local_prefix}: The FortiOS policy for the tunnel must name the interfaces from which this traffic comes. No interface has a network that overlaps this prefix, and no static route in it goes through an interface. Write a prefix of an interface or of a static route.`
                    );
            });

            const longest = FortiOsIpsec.selectorName(name, tunnel.traffic_selectors.length - 1);
            if (longest.length > FortiOsIpsec.MAX_NAME)
                found.push(
                    `${where}: This name has ${name.length} characters. The name of its last phase 2, ${longest}, is longer than the maximum of ${FortiOsIpsec.MAX_NAME}. Write a shorter name.`
                );
        }

        return found;
    }

    static gaps(device: Device): string[] {
        const found: string[] = FortiOsIpsec.policyGaps(device);

        for (const [name, tunnel] of FortiOsIpsec.tunnels(device)) {
            const where = `interfaces.ipsec.${name}`;
            found.push(...FortiOsIpsec.tunnelGaps(where, tunnel, device));

            const { maxInterval, maxRetries } = FortiOsIpsec.LIVENESS;
            const check = tunnel.liveness_check || undefined;
            if (check && check.interval > maxInterval)
                found.push(
                    `${where}.liveness_check.interval ${check.interval}: The maximum on FortiOS is ${maxInterval}. Write a smaller number.`
                );
            if (check && check.retries > maxRetries)
                found.push(
                    `${where}.liveness_check.retries ${check.retries}: The maximum on FortiOS is ${maxRetries}. Write a smaller number.`
                );

            const keepalive = tunnel.nat_keepalive;
            const { min, max } = FortiOsIpsec.KEEPALIVE;
            if (keepalive !== undefined && (keepalive < min || keepalive > max))
                found.push(`${where}.nat_keepalive ${keepalive}: FortiOS accepts ${min} to ${max} seconds. Write a number in that range.`);
            if (keepalive !== undefined && tunnel.nat_traversal === "always")
                found.push(
                    `${where}.nat_keepalive with nat_traversal always: When ESP is always in UDP, FortiOS has no keepalive interval. Remove one of the two.`
                );

            found.push(...FortiOsIpsec.identityGaps(where, name, tunnel, device));

            const ipv4 = FortiOsIpsec.ofFamily(tunnel, "ipv4");
            const ipv6 = FortiOsIpsec.ofFamily(tunnel, "ipv6");
            if (ipv4.some((entry) => typeof entry === "string"))
                found.push(`${where}.addresses: An IPv4 address on a tunnel must have a peer. Write address and peer_address.`);
            if (ipv4.length > 1) found.push(`${where}.addresses: FortiOS accepts only one IPv4 address on a tunnel. Remove the others.`);
            if (ipv6.some((entry) => typeof entry !== "string"))
                found.push(`${where}.addresses: FortiOS has no peer for an IPv6 address. Write only the address.`);
            if (ipv6.length > 1) found.push(`${where}.addresses: FortiOS accepts only one IPv6 address on a tunnel. Remove the others.`);
            const ipv6Child = `${name}${FortiOsIpsec.IPV6_SUFFIX}`;
            if (ipv6.length > 0 && device.interfaces?.ipsec?.[ipv6Child])
                found.push(
                    `${where}.addresses: The phase 2 for IPv6 of this tunnel has the name ${ipv6Child}, but a different tunnel has this name. Rename one of the two.`
                );
        }

        return found;
    }

    private static identityGaps(where: string, name: string, tunnel: Ipsec, device: Device): string[] {
        const identity = tunnel.remote_identity;
        if (!identity) return [];

        const found: string[] = [];
        for (const kind of ["fqdn", "email", "address"] as const)
            if (identity[kind] !== undefined)
                found.push(
                    `${where}.remote_identity.${kind}: RFC 4945 puts this identity in the subject alternative names of a certificate, but FortiOS matches only the subject. Write distinguished_name.`
                );

        const sharedWithCa = FortiOsIpsec.tunnels(device).some(([, other]) => other.ca_certificate === name && !other.remote_identity);
        if (sharedWithCa)
            found.push(
                `${where}.remote_identity: The user peer of this tunnel has the name ${name}, and the CA ${name} uses the same name. Rename the tunnel.`
            );
        return found;
    }

    static ikeProposal(ike: IpsecIke): string {
        const encryption = FortiOsIpsec.ENCRYPTION[ike.encryption];
        return ike.integrity ? `${encryption}-${FortiOsIpsec.HASH[ike.integrity]}` : `${encryption}-prf${FortiOsIpsec.HASH[ike.prf]}`;
    }

    private static espProposal(esp: IpsecEsp): string {
        const encryption = FortiOsIpsec.ENCRYPTION[esp.encryption];
        return esp.integrity ? `${encryption}-${FortiOsIpsec.HASH[esp.integrity]}` : encryption;
    }
}
