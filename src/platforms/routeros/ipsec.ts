import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, DhGroup, IpsecEncryption, IpsecEsp, IpsecIke, IpsecIntegrity, PolicyIpsec } from "../../model";
import type { RouterOsRender, Value } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsIpsec {
    private static readonly IKE_ENCRYPTION: Partial<Record<IpsecEncryption, string>> = {
        "aes-128-cbc": "aes-128",
        "aes-256-cbc": "aes-256",
    };

    private static readonly HASH: Record<IpsecIntegrity | "hmac-sha2-256" | "hmac-sha2-512", string> = {
        "hmac-sha2-256-128": "sha256",
        "hmac-sha2-512-256": "sha512",
        "hmac-sha2-256": "sha256",
        "hmac-sha2-512": "sha512",
    };

    private static readonly DH_GROUP: Record<DhGroup, string> = {
        14: "modp2048",
        15: "modp3072",
        16: "modp4096",
        19: "ecp256",
        20: "ecp384",
        21: "ecp521",
    };

    static readonly BUILT_IN = "default";

    static tunnels(device: Device): [string, PolicyIpsec][] {
        return RouterOsSyntax.entries(device.firewall?.ipsec);
    }

    static profile(name: string, ike: IpsecIke, livenessCheck?: false): Record<string, Value> {
        return {
            "dh-group": RouterOsIpsec.DH_GROUP[ike.dh_group],
            "dpd-interval": livenessCheck === false && "disable-dpd",
            "enc-algorithm": RouterOsIpsec.IKE_ENCRYPTION[ike.encryption],
            "hash-algorithm": ike.integrity && RouterOsIpsec.HASH[ike.integrity],
            lifetime: RouterOsSyntax.duration(ike.lifetime),
            name,
            "prf-algorithm": RouterOsIpsec.HASH[ike.prf],
        };
    }

    static proposal(name: string, esp: IpsecEsp): Record<string, Value> {
        return {
            "auth-algorithms": esp.integrity ? RouterOsIpsec.HASH[esp.integrity] : "",
            "enc-algorithms": esp.encryption,
            lifetime: RouterOsSyntax.duration(esp.lifetime),
            name,
            "pfs-group": esp.pfs_group ? RouterOsIpsec.DH_GROUP[esp.pfs_group] : "none",
        };
    }

    static render(render: RouterOsRender, device: Device): void {
        for (const [name, tunnel] of RouterOsIpsec.tunnels(device)) {
            render.add("/ip ipsec profile", "add", RouterOsIpsec.profile(name, tunnel.ike, tunnel.liveness_check));
            render.add("/ip ipsec proposal", "add", RouterOsIpsec.proposal(name, tunnel.esp));

            const remote = tunnel.remote_address;
            const length = Address.bits(Address.family(remote));
            render.add("/ip ipsec peer", "add", {
                address: `${Address.canonical(remote)}/${length}`,
                comment: tunnel.description,
                "exchange-mode": "ike2",
                "local-address": Address.canonical(tunnel.local_address),
                name,
                profile: name,
            });
            render.add(
                "/ip ipsec identity",
                "add",
                tunnel.certificate
                    ? { "auth-method": "digital-signature", certificate: tunnel.certificate, peer: name }
                    : { peer: name, secret: tunnel.pre_shared_key && Secrets.marker(tunnel.pre_shared_key) }
            );

            for (const selector of tunnel.traffic_selectors)
                render.add("/ip ipsec policy", "add", {
                    "dst-address": Address.canonical(selector.remote_prefix),
                    peer: name,
                    proposal: name,
                    "src-address": Address.canonical(selector.local_prefix),
                    tunnel: "yes",
                });
        }
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const [name, tunnel] of RouterOsIpsec.tunnels(device)) {
            const where = `firewall.ipsec.${name}`;
            if (name === RouterOsIpsec.BUILT_IN)
                found.push(`${where}: The default IPsec profile and proposal of RouterOS have this name. Write a different name.`);
            found.push(...RouterOsIpsec.ikeGaps(where, tunnel.ike), ...RouterOsIpsec.localGaps(where, tunnel.local_address, device));
            if (tunnel.certificate) found.push(...RouterOsIpsec.caGaps(where, tunnel.ca_certificate, device));
        }
        if (RouterOsIpsec.tunnels(device).length && RouterOsIpsec.fastPath(device))
            found.push("firewall.ipsec with a fast_path rule: The flows of that rule skip the IPsec policies. Remove fast_path.");

        return found;
    }

    static fastPath(device: Device): boolean {
        return Object.values(device.firewall?.filter ?? {}).some((chain) => chain?.rules?.some((rule) => rule.fast_path));
    }

    static ikeGaps(where: string, ike: IpsecIke): string[] {
        if (RouterOsIpsec.IKE_ENCRYPTION[ike.encryption]) return [];
        return [
            `${where}.ike.encryption ${ike.encryption}: The IKE of RouterOS has no AES-GCM. Write aes-128-cbc or aes-256-cbc, with integrity.`,
        ];
    }

    static localGaps(where: string, address: string, device: Device): string[] {
        const local = Address.host(address);
        const holder = Derive.holders(device).find(({ settings }) =>
            (settings.addresses ?? []).some((entry) => Address.host(typeof entry === "string" ? entry : entry.address) === local)
        );
        if (!holder)
            return [
                `${where}.local_address ${local}: No port or interface of the device has this address. Write an address of the device.`,
            ];
        if (!holder.settings.vrf) return [];
        return [
            `${where}.local_address ${local}: ${holder.where} has this address in VRF ${holder.settings.vrf}, and RouterOS runs IKE only in the main routing table. Write an address that is not in a VRF.`,
        ];
    }

    static caGaps(where: string, ca: string | undefined, device: Device): string[] {
        const certificates = Object.entries(device.system?.certificates ?? {});
        if (!ca)
            return [
                `${where}.ca_certificate is missing: RouterOS needs the CA that signed the certificate of the peer. Write ca_certificate.`,
            ];
        if (!device.system?.certificates?.[ca])
            return [
                `${where}.ca_certificate ${ca}: No certificate in system.certificates has that name. Add the certificate, or correct the name.`,
            ];

        const others = certificates.filter(([other, certificate]) => other !== ca && certificate && !certificate.private_key);
        if (!others.length) return [];
        return [
            `${where}.ca_certificate ${ca}: RouterOS accepts the certificate of a peer if one of its certificates signed it. It also holds ${others.map(([other]) => other).join(", ")}. Keep ${ca} the only certificate without a private key.`,
        ];
    }
}
