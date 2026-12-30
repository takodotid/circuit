import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Device, Secret } from "../model";
import type { SyncChange, SyncNetwork, SyncPlan, SyncTarget } from "./sync";

export type PrometheusTarget = { targets: string[]; labels: Record<string, string> };

type File = { path: string; text: string };

export type PrometheusPlan = SyncPlan & { writes: File[] };

export class Prometheus implements SyncTarget<PrometheusPlan> {
    private static readonly AUTH = { sha1: "SHA", sha256: "SHA256" } as const;
    private static readonly PRIVACY = { aes128: "AES", des: "DES" } as const;

    private static readonly AUTHS_HEADER =
        "# `circuit sync prometheus` writes this file. Load it together with snmp.yml, and set --config.expand-environment-variables.";

    private static readonly YAML_WORDS = /^(y|yes|n|no|true|false|on|off|null|~)$/i;

    private static readonly JSON_INDENT = 4;

    readonly name = "Prometheus";
    readonly heading = "Prometheus";
    readonly where: string;

    private readonly targetsPath: string;
    private readonly authsPath: string | undefined;
    private readonly devices: Device[];

    constructor(
        private readonly root: string,
        networks: readonly SyncNetwork[]
    ) {
        const settings = networks[0]?.integrations.prometheus;
        if (!settings) throw new Error("No network has `integrations.prometheus`.");

        this.targetsPath = settings.targets;
        this.authsPath = settings.auths;
        this.devices = networks.flatMap((network) => [...network.devices]);
        this.where = [settings.targets, settings.auths].filter(Boolean).join(" and ");
    }

    async plan(): Promise<PrometheusPlan> {
        const leftAlone: string[] = [];
        const wanted: File[] = [
            { path: this.targetsPath, text: `${JSON.stringify(this.targets(leftAlone), null, Prometheus.JSON_INDENT)}\n` },
        ];
        if (this.authsPath) wanted.push({ path: this.authsPath, text: this.auths(leftAlone) });

        const writes: File[] = [];
        const changes: SyncChange[] = [];

        for (const file of wanted) {
            const full = join(this.root, file.path);
            const current = existsSync(full) ? readFileSync(full, "utf8").replace(/\r\n/g, "\n") : undefined;
            if (current === file.text) continue;

            writes.push(file);
            changes.push(
                current === undefined
                    ? {
                          sign: "+",
                          what: file.path,
                          details: file.text
                              .trimEnd()
                              .split("\n")
                              .map((line) => `+ ${line}`),
                      }
                    : { sign: "~", what: file.path, details: Prometheus.lineChanges(current, file.text) }
            );
        }

        return { changes, summary: [], leftAlone, writes };
    }

    async send(plan: PrometheusPlan): Promise<void> {
        for (const file of plan.writes) {
            const full = join(this.root, file.path);
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, file.text);
        }
    }

    private targets(leftAlone: string[]): PrometheusTarget[] {
        const targets: PrometheusTarget[] = [];

        for (const device of this.devices) {
            if (!device.monitoring?.snmp) {
                leftAlone.push(`${device.name}: Prometheus cannot poll this device, because it has no \`monitoring.snmp\`.`);
                continue;
            }
            if (!device.connection.host) {
                leftAlone.push(`${device.name}: Prometheus cannot poll this device, because it has no \`connection.host\`.`);
                continue;
            }

            targets.push({
                targets: [device.connection.host],
                labels: { device: device.name, platform: device.platform, model: device.model, __param_auth: device.name },
            });
        }

        return targets;
    }

    private auths(leftAlone: string[]): string {
        const lines = [Prometheus.AUTHS_HEADER, "auths:"];
        const scalar = Prometheus.scalar;

        for (const device of this.devices) {
            const snmp = device.monitoring?.snmp;
            if (!snmp || !device.connection.host) continue;

            const [name, user] = Object.entries(snmp.users ?? {})[0] ?? [];
            lines.push(`    ${scalar(device.name)}:`);

            if (name && user) {
                const password = Prometheus.fromEnvironment(user.auth_password, leftAlone, `the SNMP password of ${device.name}`);
                const privacy = Prometheus.fromEnvironment(user.privacy_password, leftAlone, `the SNMP privacy password of ${device.name}`);
                lines.push(
                    "        version: 3",
                    `        username: ${scalar(name)}`,
                    "        security_level: authPriv",
                    `        password: ${scalar(password)}`,
                    `        auth_protocol: ${Prometheus.AUTH[user.auth]}`,
                    `        priv_protocol: ${Prometheus.PRIVACY[user.privacy]}`,
                    `        priv_password: ${scalar(privacy)}`
                );
                continue;
            }

            lines.push("        version: 2", "        community: FILL_IN");
            leftAlone.push(
                `${device.name}: snmp_exporter cannot read an SNMP v2c community from its environment. When you deploy the file, replace FILL_IN with the community. As an alternative, add an SNMP v3 user to the device.`
            );
        }

        if (lines.length === 2) lines[1] = "auths: {}";
        return `${lines.join("\n")}\n`;
    }

    private static fromEnvironment(secret: Secret, leftAlone: string[], password: string): string {
        if ("secret" in secret) return `\${${secret.secret}}`;

        leftAlone.push(`snmp_exporter cannot read ${password} from a file. When you deploy the file, replace FILL_IN with the password.`);
        return "FILL_IN";
    }

    private static scalar(text: string): string {
        const plain = (/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(text) || /^\$\{[A-Za-z0-9_]+\}$/.test(text)) && !Prometheus.YAML_WORDS.test(text);
        return plain ? text : JSON.stringify(text);
    }

    private static lineChanges(before: string, after: string): string[] {
        const a = before.trimEnd().split("\n");
        const b = after.trimEnd().split("\n");

        const kept = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0));
        for (let i = a.length - 1; i >= 0; i--)
            for (let j = b.length - 1; j >= 0; j--)
                kept[i]![j] = a[i] === b[j] ? kept[i + 1]![j + 1]! + 1 : Math.max(kept[i + 1]![j]!, kept[i]![j + 1]!);

        const lines: string[] = [];
        let [i, j] = [0, 0];
        while (i < a.length || j < b.length) {
            if (i < a.length && j < b.length && a[i] === b[j]) {
                i++;
                j++;
            } else if (i < a.length && (j === b.length || kept[i + 1]![j]! >= kept[i]![j + 1]!)) lines.push(`- ${a[i++]}`);
            else lines.push(`+ ${b[j++]}`);
        }

        return lines;
    }
}
