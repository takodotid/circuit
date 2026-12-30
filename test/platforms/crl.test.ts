import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Certificate, Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const URL = "http://pki.example.net/branch-ca.crl";
const options = { secrets: false, rollback: 10 };

function withCertificates(fixture: string, certificates: Record<string, Partial<Certificate>>): Device {
    const device = Fixtures.device(fixture);
    const file = Object.values(device.system?.certificates ?? {})[0]!.certificate_file;
    const added = Object.fromEntries(
        Object.entries(certificates).map(([name, certificate]) => [name, { certificate_file: file, ...certificate }])
    );
    return { ...device, system: { ...device.system, certificates: { ...device.system?.certificates, ...added } } };
}

test("RouterOS downloads and checks CRLs before it adds the CRL of each CA, and the plan against its render is empty", () => {
    const routeros = Platforms.get("routeros");
    const device = withCertificates("platforms--example-router", { "branch-ca": { crl_url: URL } });
    const desired = routeros.render(device);

    expect(desired).toContain(`/certificate settings\nset crl-download=yes crl-use=yes\n/certificate crl\nadd url=${URL}\n`);
    expect(routeros.plan(desired, desired, options)).toEqual({ steps: [], problems: [] });

    const current = routeros.render(Fixtures.device("platforms--example-router"));
    const titles = routeros.plan(desired, current, options).steps.map((step) => step.title);
    expect(titles.indexOf("/certificate settings")).toBeLessThan(titles.indexOf("/certificate crl"));
    expect(routeros.plan(current, desired, options).steps.flatMap((step) => step.send)).toEqual(
        expect.arrayContaining(["/certificate settings set crl-download=no crl-use=no", `/certificate crl remove [ find url="${URL}" ]`])
    );
});

test("RouterOS rejects a CA without a CRL when a different CA has one, because the router then rejects the certificates of the first CA", () => {
    const device = withCertificates("platforms--example-router", { "branch-ca": { crl_url: URL }, "syslog-ca": {} });

    expect(Platforms.get("routeros").unsupported(device)).toContain(
        "system.certificates.syslog-ca without crl_url: A different CA has crl_url. RouterOS then rejects a certificate that points to the list of its CA, if RouterOS does not hold that list. Write crl_url here also."
    );
});

test("FortiOS writes a CRL entry with the name of the CA, and a FortiGate used it to reject a revoked certificate", () => {
    const fortios = Platforms.get("fortios");
    const device = withCertificates("platforms--example-firewall", { "branch-ca": { crl_url: URL } });
    const desired = fortios.render(device);

    expect(desired).toContain(`config vpn certificate crl\n    edit "branch-ca"\n        set http-url "${URL}"\n    next\nend`);
    expect(fortios.experimental?.(device)).not.toContain("system.certificates.branch-ca.crl_url");
    expect(fortios.plan(desired, desired, options)).toEqual({ steps: [], problems: [] });
});

test("VRP rejects certificates and their CRLs, because V200R005 has no PKI", () => {
    const device = withCertificates("platforms--example-router", { "branch-ca": { crl_url: URL } });
    const vrp = Platforms.get("vrp").unsupported({ ...Fixtures.device("platforms--example-switch"), system: device.system });
    expect(vrp).toContain(
        "system.certificates: V200R005 has no PKI. It loads a certificate only from a file on the flash of the switch, and Circuit does not copy the file there. Remove it."
    );
});

test("validate accepts a CRL URL only on the certificate of a CA, and only with HTTP", () => {
    const device = withCertificates("platforms--example-router", {
        "branch-ca": { crl_url: "ldap://pki.example.net/cn=branch-ca" as `http://${string}` },
        "own-ca": { crl_url: URL, private_key: { secret: "OWN_CA_KEY" } },
    });
    const messages = Checks.run([device], undefined).map((finding) => finding.message);

    expect(messages).toEqual(
        expect.arrayContaining([
            "system.certificates.branch-ca.crl_url ldap://pki.example.net/cn=branch-ca is not an HTTP URL. Write it as http://host/path.",
            "system.certificates.own-ca.crl_url is on a certificate with a private key. Write it on the certificate of the CA that publishes the list.",
        ])
    );
});
