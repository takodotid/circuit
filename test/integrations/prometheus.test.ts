import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Prometheus } from "../../src/integrations/prometheus";
import type { SyncNetwork } from "../../src/integrations/sync";
import type { Device } from "../../src/model";

const root = mkdtempSync(join(tmpdir(), "circuit-prometheus-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const monitor = {
    auth: "sha256" as const,
    auth_password: { secret: "EDGE_01_SNMP_AUTH" },
    privacy: "aes128" as const,
    privacy_password: { secret: "EDGE_01_SNMP_PRIVACY" },
};

function device(name: string, host: string | undefined, snmp?: NonNullable<Device["monitoring"]>["snmp"]): Device {
    return {
        name,
        site: "dc-1",
        platform: "routeros",
        model: "CCR2216-1G-12XS-2XQ",
        connection: { ...(host ? { host } : {}), user: "admin" },
        ...(snmp ? { monitoring: { snmp } } : {}),
    } as Device;
}

const network: SyncNetwork = {
    name: "as64500",
    sites: { "dc-1": {} },
    integrations: { prometheus: { targets: "monitoring/targets.json", auths: "monitoring/snmp-auths.yml" } },
    devices: [
        device("edge-01", "10.0.0.1", { users: { monitor } }),
        device("tor-01", "10.0.0.2", { community: { secret: "TOR_01_COMMUNITY" } }),
        device("sw-03", "10.0.0.3"),
        device("console-01", undefined, { users: { monitor } }),
    ],
    reveal: () => {
        throw new Error("a secret was read");
    },
};

test("the sync writes the two files with each password as `${NAME}`, shows the data that it does not write, and then has an empty plan", async () => {
    const prometheus = new Prometheus(root, [network]);
    const plan = await prometheus.plan();

    expect(plan.changes.map((change) => `${change.sign} ${change.what}`)).toEqual([
        "+ monitoring/targets.json",
        "+ monitoring/snmp-auths.yml",
    ]);
    expect(plan.leftAlone).toEqual([
        "sw-03: Prometheus cannot poll this device, because it has no `monitoring.snmp`.",
        "console-01: Prometheus cannot poll this device, because it has no `connection.host`.",
        "tor-01: snmp_exporter cannot read an SNMP v2c community from its environment. When you deploy the file, replace FILL_IN with the community. As an alternative, add an SNMP v3 user to the device.",
    ]);

    await prometheus.send(plan);

    const targets = JSON.parse(readFileSync(join(root, "monitoring/targets.json"), "utf8"));
    expect(targets).toEqual([
        {
            targets: ["10.0.0.1"],
            labels: { device: "edge-01", platform: "routeros", model: "CCR2216-1G-12XS-2XQ", __param_auth: "edge-01" },
        },
        { targets: ["10.0.0.2"], labels: { device: "tor-01", platform: "routeros", model: "CCR2216-1G-12XS-2XQ", __param_auth: "tor-01" } },
    ]);

    expect(readFileSync(join(root, "monitoring/snmp-auths.yml"), "utf8")).toBe(
        [
            "# `circuit sync prometheus` writes this file. Load it together with snmp.yml, and set --config.expand-environment-variables.",
            "auths:",
            "    edge-01:",
            "        version: 3",
            "        username: monitor",
            "        security_level: authPriv",
            "        password: ${EDGE_01_SNMP_AUTH}",
            "        auth_protocol: SHA256",
            "        priv_protocol: AES",
            "        priv_password: ${EDGE_01_SNMP_PRIVACY}",
            "    tor-01:",
            "        version: 2",
            "        community: FILL_IN",
            "",
        ].join("\n")
    );

    expect((await new Prometheus(root, [network]).plan()).changes).toEqual([]);
});

test("after a manual change to a file, the plan shows the lines to remove and to add", async () => {
    const path = join(root, "monitoring/snmp-auths.yml");
    writeFileSync(path, readFileSync(path, "utf8").replace("username: monitor", "username: someone"));

    const plan = await new Prometheus(root, [network]).plan();
    expect(plan.changes).toEqual([
        { sign: "~", what: "monitoring/snmp-auths.yml", details: ["-         username: someone", "+         username: monitor"] },
    ]);
});

/** YAML 1.1 reads each of these words as a boolean or as null: https://yaml.org/type/bool.html. */
const YAML_1_1_WORDS = ["y", "Y", "yes", "n", "no", "NO", "true", "False", "on", "off", "null"];

test("a name that YAML 1.1 does not read as text is in quotation marks", async () => {
    const devices = [...YAML_1_1_WORDS, "10", "nova"].map((name) => device(name, "10.0.0.1", { users: { [name]: monitor } }));
    const plan = await new Prometheus(root, [
        { ...network, integrations: { prometheus: { targets: "t.json", auths: "a.yml" } }, devices },
    ]).plan();
    const auths = plan.writes.find((file) => file.path === "a.yml")!.text;

    for (const word of [...YAML_1_1_WORDS, "10"]) {
        expect(auths).toContain(`\n    "${word}":\n`);
        expect(auths).toContain(`\n        username: "${word}"\n`);
    }
    expect(auths).toContain("\n    nova:\n");
});

test("a password from a file is `FILL_IN`, and the plan tells you to replace it", async () => {
    const user = { ...monitor, auth_password: { secret_file: "keys/snmp" } };
    const devices = [device("edge-01", "10.0.0.1", { users: { monitor: user } })];
    const plan = await new Prometheus(root, [{ ...network, devices }]).plan();
    expect(plan.leftAlone).toEqual([
        "snmp_exporter cannot read the SNMP password of edge-01 from a file. When you deploy the file, replace FILL_IN with the password.",
    ]);
    expect(plan.writes.at(-1)!.text).toContain("        password: FILL_IN\n");
});

test("without a device to poll, the auths file has an empty map", async () => {
    const plan = await new Prometheus(root, [{ ...network, devices: [device("sw-03", "10.0.0.3")] }]).plan();
    expect(plan.writes.at(-1)!.text).toEndWith("\nauths: {}\n");
});

test("a network without `integrations.prometheus` cannot sync to Prometheus", () => {
    expect(() => new Prometheus(root, [{ ...network, integrations: {} }])).toThrow("No network has `integrations.prometheus`.");
});
