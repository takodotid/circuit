import { Address } from "../core/address";
import { ServicesChecks } from "./services";
import type { Certificate, Device, IpsecEsp, IpsecIdentity, IpsecIke, IpsecTunnel, RemoteAccessSelector, TrafficSelector } from "../model";

type Report = (message: string) => void;

export class IpsecChecks {
    private static readonly AEAD = /-gcm$/;

    private static readonly IDENTITIES = [
        "distinguished_name",
        "fqdn",
        "email",
        "address",
    ] as const satisfies readonly (keyof IpsecIdentity)[];

    private static readonly ATTRIBUTE = /^([A-Za-z][A-Za-z0-9-]*|\d+(\.\d+)+)=.+$/;

    private static readonly DOMAIN = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*\.?$/;

    private static readonly EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

    static check(where: string, tunnel: IpsecTunnel, certificates: Partial<Record<string, Certificate>>, report: Report): void {
        const local = Address.host(tunnel.local_address);
        const remote = tunnel.remote_address;
        if (Address.isValid(local) && Address.isValid(remote) && Address.family(local) !== Address.family(remote))
            report(
                `${where}: local_address ${local} and remote_address ${remote} are of different families. Write two IPv4 addresses or two IPv6 addresses.`
            );

        IpsecChecks.authentication(where, tunnel, report);
        if (tunnel.remote_identity) IpsecChecks.identity(`${where}.remote_identity`, tunnel.remote_identity, report);
        if (tunnel.remote_identity && !tunnel.certificate)
            report(
                `${where}.remote_identity is the identity in the certificate of the peer. Write certificate and ca_certificate, or remove remote_identity.`
            );

        IpsecChecks.keys(where, tunnel, certificates, report);
        IpsecChecks.algorithms(where, tunnel, report);

        const check = tunnel.liveness_check;
        if (check && !(Number.isInteger(check.interval) && check.interval > 0))
            report(`${where}.liveness_check.interval ${check.interval} is not an integer of 1 or more, in seconds.`);
        if (check && !(Number.isInteger(check.retries) && check.retries > 0))
            report(`${where}.liveness_check.retries ${check.retries} is not an integer of 1 or more.`);

        const keepalive = tunnel.nat_keepalive;
        if (keepalive !== undefined && !(Number.isInteger(keepalive) && keepalive > 0))
            report(`${where}.nat_keepalive ${keepalive} is not an integer of 1 or more, in seconds.`);
    }

    private static keys(
        where: string,
        { certificate: own, ca_certificate: ca }: { certificate?: string; ca_certificate?: string },
        certificates: Partial<Record<string, Certificate>>,
        report: Report
    ): void {
        if (own && certificates[own] && !certificates[own].private_key)
            report(`${where}.certificate ${own} has no private key, thus this end cannot sign. Add private_key to the certificate.`);
        if (ca && certificates[ca]?.private_key)
            report(
                `${where}.ca_certificate ${ca} has a private key, but the device only trusts this certificate. Remove private_key, or write the certificate of the CA.`
            );
    }

    private static algorithms(where: string, { ike, esp }: { ike: IpsecIke; esp: IpsecEsp }, report: Report): void {
        for (const [sa, algorithms] of [
            ["ike", ike],
            ["esp", esp],
        ] as const) {
            const at = `${where}.${sa}`;
            const aead = IpsecChecks.AEAD.test(algorithms.encryption);
            if (aead && algorithms.integrity)
                report(`${at}.integrity is set, but ${algorithms.encryption} includes the integrity protection. Remove integrity.`);
            if (!aead && !algorithms.integrity)
                report(`${at} has ${algorithms.encryption} without integrity. Add integrity, such as "hmac-sha2-256-128".`);
            if (!(Number.isInteger(algorithms.lifetime) && algorithms.lifetime > 0))
                report(`${at}.lifetime ${algorithms.lifetime} is not an integer of 1 or more, in seconds.`);
        }
    }

    private static identity(where: string, identity: IpsecIdentity, report: Report): void {
        const written = IpsecChecks.IDENTITIES.filter((kind) => identity[kind] !== undefined);
        if (written.length !== 1) {
            report(`${where} has ${written.join(", ") || "no key"}. Write only one of ${IpsecChecks.IDENTITIES.join(", ")}.`);
            return;
        }

        const { distinguished_name: name, fqdn, email, address } = identity;
        if (name !== undefined && !name.split(/(?<!\\),/).every((part) => IpsecChecks.ATTRIBUTE.test(part.trim())))
            report(
                `${where}.distinguished_name "${name}" is not a distinguished name. Write each attribute as type=value, with commas between them, such as CN=branch-1,O=Example.`
            );
        if (fqdn !== undefined && !IpsecChecks.DOMAIN.test(fqdn))
            report(`${where}.fqdn "${fqdn}" is not a domain name. Write labels of letters, digits, and hyphens, with dots between them.`);
        if (email !== undefined && !IpsecChecks.EMAIL.test(email))
            report(`${where}.email "${email}" is not an email address. Write it as name@domain.`);
        if (address !== undefined && !Address.isValid(address)) report(`${where}.address ${address} is not an IP address.`);
    }

    private static authentication(where: string, tunnel: IpsecTunnel, report: Report): void {
        const key = tunnel.pre_shared_key !== undefined;
        const certificate = tunnel.certificate !== undefined;
        const ca = tunnel.ca_certificate !== undefined;

        if (key && (certificate || ca))
            report(`${where} has pre_shared_key and a certificate. Keep pre_shared_key, or keep certificate with ca_certificate.`);
        else if (!key && !certificate && !ca)
            report(`${where} has no authentication. Add pre_shared_key, or certificate with ca_certificate.`);
        else if (certificate && !ca)
            report(
                `${where}.certificate is set without ca_certificate. Write ca_certificate, which is the CA that signed the certificate of the peer.`
            );
        else if (ca && !certificate)
            report(
                `${where}.ca_certificate is set without certificate. Write certificate, which is the certificate of this end, with its private key.`
            );
    }

    static policyBased(device: Device, report: Report): void {
        const taken: { where: string; selector: TrafficSelector }[] = [];

        for (const [name, tunnel] of Object.entries(device.firewall?.ipsec ?? {})) {
            if (!tunnel) continue;
            const where = `firewall.ipsec.${name}`;
            for (const key of ["local_address", "remote_address"] as const)
                if (!Address.isValid(Address.host(tunnel[key]))) report(`${where}.${key}: '${tunnel[key]}' is not an address.`);
            IpsecChecks.check(where, tunnel, device.system?.certificates ?? {}, report);

            if (tunnel.traffic_selectors.length === 0)
                report(
                    `${where}.traffic_selectors is empty. Write the local_prefix and the remote_prefix of the traffic that goes through the tunnel.`
                );
            tunnel.traffic_selectors.forEach((selector, index) => {
                const at = `${where}.traffic_selectors[${index}]`;
                if (!IpsecChecks.selector(at, selector, report)) return;

                const same = taken.find(({ selector: other }) => IpsecChecks.overlap(selector, other));
                if (same)
                    report(
                        `${at} selects the traffic from ${selector.local_prefix} to ${selector.remote_prefix}, and ${same.where} also selects it. Only one tunnel can select a packet. Make one of the prefixes smaller.`
                    );
                taken.push({ where: at, selector });
            });
        }
    }

    static remoteAccess(device: Device, report: Report, ip: (where: string, value: string) => void): void {
        const certificates = device.system?.certificates ?? {};
        const pools: { where: string; first: bigint; last: bigint }[] = [];

        for (const [name, access] of Object.entries(device.services?.ipsec_remote_access ?? {})) {
            if (!access) continue;
            const where = `services.ipsec_remote_access.${name}`;
            const local = Address.host(access.local_address);
            if (!Address.isValid(local)) report(`${where}.local_address: '${access.local_address}' is not an address.`);

            const ipv4 = (at: string, address: string) => {
                const valid = Address.isValid(address) && Address.family(address) === "ipv4";
                if (!valid) report(`${where}.${at}: '${address}' is not an IPv4 address, such as 192.0.2.1.`);
                return valid;
            };
            const [first, last] = access.pool;
            if (ipv4("pool", first) && ipv4("pool", last)) {
                const range = { where, first: Address.toNumber(first)!, last: Address.toNumber(last)! };
                if (range.first > range.last)
                    report(
                        `${where}.pool has the first address ${first}, which is after the last address ${last}. Write the lower address first.`
                    );
                const own = Address.toNumber(local);
                if (own !== null && own >= range.first && own <= range.last)
                    report(`${where}.local_address ${local} is in pool. Write a pool that does not contain it.`);
                const shared = pools.find((other) => other.first <= range.last && range.first <= other.last);
                if (shared) report(`${where}.pool has some of the addresses of ${shared.where}.pool. Give each a different pool.`);
                pools.push(range);
                IpsecChecks.apartFromTunnels(where, access.traffic_selectors, range, device, report);
            }
            for (const server of access.dns ?? []) ipv4("dns", server);

            if (!access.traffic_selectors.length)
                report(`${where}.traffic_selectors is empty. Write the local_prefix of each network that the clients can connect to.`);
            access.traffic_selectors.forEach(({ local_prefix: prefix }, index) => {
                const at = `${where}.traffic_selectors[${index}].local_prefix`;
                if (!Address.isCidr(prefix) || Address.family(Address.host(prefix)) !== "ipv4")
                    report(`${at}: '${prefix}' is not an IPv4 prefix with its length, such as 198.51.100.0/24.`);
                else if (Address.prefixOf(prefix) !== prefix)
                    report(`${at} ${prefix} has bits after its length. Write ${Address.prefixOf(prefix)}.`);
                else if (access.traffic_selectors.some((other, before) => before < index && Address.contains(other.local_prefix, prefix)))
                    report(`${at} ${prefix} is part of a previous selector. Remove it.`);
            });

            const radius = access.radius !== undefined;
            const ca = access.ca_certificate !== undefined;
            if (radius === ca)
                report(
                    `${where} must have only one of radius and ca_certificate. For users that log in with EAP, write radius. For users with certificates, write ca_certificate.`
                );
            if (access.radius && !access.radius.length)
                report(`${where}.radius is empty. Write the RADIUS servers that authenticate the users.`);
            if (access.radius) ServicesChecks.servers(`${where}.radius`, access.radius, report, ip);
            IpsecChecks.keys(where, access, certificates, report);
            IpsecChecks.algorithms(where, access, report);
        }
    }

    private static apartFromTunnels(
        where: string,
        selectors: readonly RemoteAccessSelector[],
        pool: { first: bigint; last: bigint },
        device: Device,
        report: Report
    ): void {
        for (const [name, tunnel] of Object.entries(device.firewall?.ipsec ?? {}))
            for (const selector of tunnel?.traffic_selectors ?? []) {
                if (!Address.isCidr(selector.remote_prefix) || Address.family(Address.host(selector.remote_prefix)) !== "ipv4") continue;
                const remote = Address.range(selector.remote_prefix);
                if (remote.last < pool.first || pool.last < remote.first) continue;
                const local = selectors.find(
                    ({ local_prefix: prefix }) =>
                        Address.isCidr(prefix) &&
                        (Address.contains(prefix, selector.local_prefix) || Address.contains(selector.local_prefix, prefix))
                );
                if (local)
                    report(
                        `${where}: clients from pool can connect to ${local.local_prefix}, but firewall.ipsec.${name} also selects the traffic from ${selector.local_prefix} to ${selector.remote_prefix}. Write a pool that is not in ${selector.remote_prefix}.`
                    );
            }
    }

    private static selector(at: string, selector: TrafficSelector, report: Report): boolean {
        let whole = true;
        for (const key of ["local_prefix", "remote_prefix"] as const) {
            const prefix = selector[key];
            if (!Address.isCidr(prefix)) {
                report(`${at}.${key}: '${prefix}' is not a prefix with its length.`);
                whole = false;
            } else if (Address.prefixOf(prefix) !== prefix) {
                report(`${at}.${key} ${prefix} has bits after its length. Write ${Address.prefixOf(prefix)}.`);
                whole = false;
            }
        }
        if (whole && Address.family(Address.host(selector.local_prefix)) !== Address.family(Address.host(selector.remote_prefix))) {
            report(
                `${at}: local_prefix ${selector.local_prefix} and remote_prefix ${selector.remote_prefix} are of different families. Write two IPv4 prefixes or two IPv6 prefixes.`
            );
            whole = false;
        }
        return whole;
    }

    private static overlap(one: TrafficSelector, other: TrafficSelector): boolean {
        const share = (a: string, b: string) => Address.contains(a, b) || Address.contains(b, a);
        return share(one.local_prefix, other.local_prefix) && share(one.remote_prefix, other.remote_prefix);
    }
}
