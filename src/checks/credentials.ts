import { X509Certificate } from "node:crypto";
import { utils } from "ssh2";
import { Utils } from "../core/utils";
import type { Device } from "../model";

type Report = (message: string) => void;

export class CredentialsChecks {
    static users(device: Device, report: Report): void {
        for (const [name, user] of Object.entries(device.system?.users ?? {})) {
            (user?.ssh_keys ?? []).forEach((line, index) => {
                const where = `system.users.${name}.ssh_keys[${index}]`;
                if (line.includes("PRIVATE KEY"))
                    return report(`${where} is a private key. Write the public key, which is the line in the .pub file.`);

                const key = utils.parseKey(line);
                if (key instanceof Error || key.isPrivateKey())
                    report(
                        `${where} is not a public key. Copy the full line of the .pub file, such as "ssh-ed25519 AAAAC3Nza... alice@laptop".`
                    );
            });
        }
    }

    static certificates(device: Device, report: Report): void {
        const certificates = device.system?.certificates ?? {};

        for (const [name, certificate] of Object.entries(certificates)) {
            if (!certificate) continue;

            let pem: string;
            try {
                pem = Utils.projectFile(certificate.certificate_file);
            } catch {
                report(
                    `system.certificates.${name}: Circuit cannot read certificate_file ${certificate.certificate_file}. Make sure that the path is correct and starts from the folder of the project.`
                );
                continue;
            }

            try {
                new X509Certificate(pem);
            } catch {
                report(
                    `system.certificates.${name}: ${certificate.certificate_file} is not a PEM certificate. Write the path of a PEM file.`
                );
            }
        }

        for (const [name, certificate] of Object.entries(certificates)) {
            const url = certificate?.crl_url;
            if (url === undefined) continue;
            if (certificate?.private_key)
                report(
                    `system.certificates.${name}.crl_url is on a certificate with a private key. Write it on the certificate of the CA that publishes the list.`
                );
            if (!URL.canParse(url) || new URL(url).protocol !== "http:")
                report(`system.certificates.${name}.crl_url ${url} is not an HTTP URL. Write it as http://host/path.`);
        }

        for (const service of ["https", "api_tls"] as const) {
            const name = device.management?.[service]?.certificate;
            if (name && certificates[name] && !certificates[name].private_key) {
                report(`management.${service}.certificate ${name} has no private key. Add private_key to system.certificates.${name}.`);
            }
        }

        (device.monitoring?.syslog ?? []).forEach((collector, index) => {
            const name = collector.transport_security?.ca_certificate;
            if (name && certificates[name]?.private_key)
                report(
                    `monitoring.syslog[${index}].transport_security.ca_certificate ${name} has a private key, but the device only trusts this certificate. Remove private_key, or write the certificate of the CA.`
                );
        });
    }
}
