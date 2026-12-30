import { Address } from "../../core/address";
import { Secrets } from "../../core/secrets";
import type { Device, IpsecRemoteAccess } from "../../model";
import { FortiOsIpsec } from "./ipsec";
import { FortiOsNames } from "./names";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

export class FortiOsRemoteAccess {
    private static readonly LIVENESS = { dpd: "on-idle", interval: 60 } as const;

    private static readonly DNS_SERVERS = 3;

    private static readonly RADIUS_ORDER = ["", "secondary-", "tertiary-"];

    private static readonly GROUP_SUFFIX = "-users";

    private static readonly MAX_NAME = 15;

    static entries(device: Device): [string, IpsecRemoteAccess][] {
        return Object.entries(device.services?.ipsec_remote_access ?? {}).flatMap(([name, access]) => (access ? [[name, access]] : []));
    }

    static render(root: FortiOsNode, device: Device): void {
        for (const [name, access] of FortiOsRemoteAccess.entries(device)) {
            const { ike, esp } = access;
            const entry = root.block("vpn ipsec phase1-interface").entry(name).set("type", "dynamic");
            entry.set("interface", FortiOsIpsec.outgoing(device, access.local_address));
            entry.set("ike-version", 2).set("local-gw", Address.host(access.local_address));
            if (ike.lifetime !== FortiOsIpsec.DEFAULT_LIFETIME.ike) entry.set("keylife", ike.lifetime);
            entry.set("authmethod", "signature");
            entry.set("peertype", access.radius ? "any" : "peer");
            entry.set("net-device", "disable").set("mode-cfg", "enable");
            (access.dns ?? []).forEach((server, index) => entry.set(`ipv4-dns-server${index + 1}`, server));
            entry.set("proposal", FortiOsIpsec.ikeProposal(ike)).set("dpd", FortiOsRemoteAccess.LIVENESS.dpd).set("dhgrp", ike.dh_group);
            if (access.radius) {
                entry.set("eap", "enable").set("eap-identity", "send-request");
                entry.set("authusrgrp", FortiOsTree.quote(FortiOsRemoteAccess.radius(root, name, access.radius)));
            }
            entry.set("certificate", FortiOsTree.quote(access.certificate));
            if (access.ca_certificate) {
                entry.set("peer", FortiOsTree.quote(access.ca_certificate));
                root.block("user peer").entry(access.ca_certificate).set("ca", FortiOsTree.quote(access.ca_certificate));
            }
            entry.set("ipv4-start-ip", access.pool[0]).set("ipv4-end-ip", access.pool[1]);
            entry.set("dpd-retryinterval", FortiOsRemoteAccess.LIVENESS.interval);
            if (access.description) entry.set("comments", FortiOsTree.quote(access.description));

            const [selector] = access.traffic_selectors;
            const child = FortiOsIpsec.child(root.block("vpn ipsec phase2-interface").entry(name), name, esp);
            if (selector) child.set("src-subnet", FortiOsNames.subnet(selector.local_prefix));
        }
    }

    private static radius(root: FortiOsNode, name: string, servers: NonNullable<IpsecRemoteAccess["radius"]>): string {
        const entry = root.block("user radius").entry(name);
        FortiOsRemoteAccess.RADIUS_ORDER.forEach((prefix, index) => {
            const server = servers[index];
            if (!server) return;
            entry.set(`${prefix}server`, FortiOsTree.quote(server.address));
            entry.set(`${prefix}secret`, FortiOsTree.quote(Secrets.marker(server.secret_key)));
        });

        const [first] = servers;
        if (first?.auth_port !== undefined) entry.set("radius-port", first.auth_port);
        if (first?.source_address) entry.set("source-ip", FortiOsTree.quote(first.source_address));

        const accounting = entry.block("accounting-server");
        servers.forEach((server, index) => {
            const account = accounting
                .entry(index + 1)
                .set("status", "enable")
                .set("server", FortiOsTree.quote(server.address));
            account.set("secret", FortiOsTree.quote(Secrets.marker(server.secret_key)));
            if (server.source_address) account.set("source-ip", FortiOsTree.quote(server.source_address));
        });

        const group = `${name}${FortiOsRemoteAccess.GROUP_SUFFIX}`;
        root.block("user group").entry(group).set("member", FortiOsTree.quote(name));
        return group;
    }

    static gaps(device: Device): string[] {
        const found: string[] = [];
        const entries = FortiOsRemoteAccess.entries(device);

        for (const [name] of entries.slice(1))
            found.push(
                `services.ipsec_remote_access.${name}: Circuit builds only one remote access on a FortiGate, because we tested only one. Write only one.`
            );

        for (const [name, access] of entries) {
            const where = `services.ipsec_remote_access.${name}`;
            if (name.length > FortiOsRemoteAccess.MAX_NAME)
                found.push(
                    `${where}: Its phase 1 makes an interface with this name. Thus the name has a maximum of ${FortiOsRemoteAccess.MAX_NAME} characters. Write a shorter name.`
                );
            if (device.interfaces?.ipsec?.[name] || device.firewall?.ipsec?.[name])
                found.push(
                    `${where}: A different IPsec tunnel has the same name, and FortiOS uses the name for the phase 1 of each. Rename one of the two.`
                );
            if (access.traffic_selectors.length > 1)
                found.push(
                    `${where}.traffic_selectors has ${access.traffic_selectors.length} selectors: We tested only one on FortiOS. Write one prefix that contains them all.`
                );
            if ((access.dns?.length ?? 0) > FortiOsRemoteAccess.DNS_SERVERS)
                found.push(`${where}.dns: FortiOS accepts a maximum of ${FortiOsRemoteAccess.DNS_SERVERS} DNS servers. Remove the others.`);
            found.push(...FortiOsIpsec.tunnelGaps(where, access, device));

            const servers = access.radius ?? [];
            if (servers.length > FortiOsRemoteAccess.RADIUS_ORDER.length)
                found.push(
                    `${where}.radius: FortiOS accepts a maximum of ${FortiOsRemoteAccess.RADIUS_ORDER.length} servers. Remove the others.`
                );
            const differ = (field: "source_address" | "auth_port") => new Set(servers.map((server) => server[field])).size > 1;
            if (differ("source_address"))
                found.push(
                    `${where}.radius source_address: FortiOS sends to all servers from one address. Write the same address on each server.`
                );
            if (differ("auth_port"))
                found.push(`${where}.radius auth_port: FortiOS sends to all servers on one port. Write the same port on each server.`);
            servers.forEach((server, index) => {
                if (server.vrf)
                    found.push(
                        `${where}.radius[${index}].vrf: FortiOS 6.2 has no VRF setting for a RADIUS server. FortiOS 7.6.1 adds vrf-select. Remove vrf.`
                    );
                if (server.acct_port !== undefined)
                    found.push(
                        `${where}.radius[${index}].acct_port: At times, FortiOS 6.2.2 does not show the port of an accounting server. Thus the plan is not always empty. Remove acct_port, and the device uses 1813.`
                    );
            });
        }

        return found;
    }
}
