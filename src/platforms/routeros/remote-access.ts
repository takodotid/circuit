import { Address } from "../../core/address";
import type { Device, IpsecRemoteAccess } from "../../model";
import { RouterOsIpsec } from "./ipsec";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsRemoteAccess {
    private static readonly SERVICE = "ipsec";

    private static readonly REQUEST_ONLY = "request-only";

    private static readonly HOST_LENGTH = 32;

    static entries(device: Device): [string, IpsecRemoteAccess][] {
        return RouterOsSyntax.entries(device.services?.ipsec_remote_access);
    }

    static render(render: RouterOsRender, device: Device): void {
        for (const [name, access] of RouterOsRemoteAccess.entries(device)) {
            const [first, last] = access.pool;
            const selectors = access.traffic_selectors.map((selector) => selector.local_prefix);
            render.add("/ip pool", "add", { name, ranges: `${first}-${last}` });
            render.add("/ip ipsec profile", "add", RouterOsIpsec.profile(name, access.ike));
            render.add("/ip ipsec proposal", "add", RouterOsIpsec.proposal(name, access.esp));
            render.add("/ip ipsec mode-config", "add", {
                "address-pool": name,
                "address-prefix-length": RouterOsRemoteAccess.HOST_LENGTH,
                name,
                "split-include": selectors.join(","),
                "static-dns": access.dns?.join(","),
                "system-dns": "no",
            });
            render.add("/ip ipsec policy group", "add", { name });

            const pool = Address.prefixesBetween(Address.toNumber(first)!, Address.toNumber(last)!, "ipv4");
            for (const local of selectors)
                for (const clients of pool)
                    render.add("/ip ipsec policy", "add", {
                        "dst-address": clients,
                        group: name,
                        proposal: name,
                        "src-address": local,
                        template: "yes",
                    });

            render.add("/ip ipsec peer", "add", {
                comment: access.description,
                "exchange-mode": "ike2",
                "local-address": Address.canonical(access.local_address),
                name,
                passive: "yes",
                profile: name,
            });
            render.add("/ip ipsec identity", "add", {
                "auth-method": access.radius ? "eap-radius" : "digital-signature",
                certificate: access.certificate,
                "generate-policy": "port-strict",
                "mode-config": name,
                peer: name,
                "policy-template-group": name,
            });
            if (access.radius) render.radius(access.radius, RouterOsRemoteAccess.SERVICE);
        }
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const entries = RouterOsRemoteAccess.entries(device);

        for (const [name] of entries.slice(1))
            found.push(
                `services.ipsec_remote_access.${name}: Circuit supports only one remote access on a RouterOS router, because only one was tested. Write one.`
            );
        if (entries.length && RouterOsIpsec.fastPath(device))
            found.push(
                "services.ipsec_remote_access with a fast_path rule: The flows of that rule skip the IPsec policies. Remove fast_path."
            );

        for (const [name, access] of entries) {
            const where = `services.ipsec_remote_access.${name}`;
            if (name === RouterOsIpsec.BUILT_IN || name === RouterOsRemoteAccess.REQUEST_ONLY)
                found.push(`${where}: RouterOS has an IPsec entry with this name. Write a different name.`);
            if (device.firewall?.ipsec?.[name])
                found.push(
                    `${where}: The name is also in firewall.ipsec.${name}, and the IPsec entries of each get that name. Give each a different name.`
                );
            for (const group of ["dhcp_server", "pppoe_server"] as const)
                if (device.services?.[group]?.[name])
                    found.push(
                        `${where}: The name is also in services.${group}.${name}, and the address pool of each gets that name. Give each a different name.`
                    );

            if (access.traffic_selectors.length > 1)
                found.push(
                    `${where}.traffic_selectors with ${access.traffic_selectors.length} entries: If a client requests all traffic, RouterOS gives it only the first selector. Write one prefix that contains them all.`
                );
            found.push(...RouterOsIpsec.ikeGaps(where, access.ike), ...RouterOsIpsec.localGaps(where, access.local_address, device));
            if (!access.radius) found.push(...RouterOsIpsec.caGaps(where, access.ca_certificate, device));
        }

        return found;
    }
}
