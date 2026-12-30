import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { registry } from "../src/config/define";
import type { Registered } from "../src/config/define";
import { DEVICE } from "../src/config/keys";
import type { Shape } from "../src/config/keys";
import type { Device } from "../src/model";
import { Project } from "../src/project";

export type Step = string | number;

export type Held = { path: string; steps: Step[] };

type ShapeMap = Readonly<Record<string, Shape>>;

const CPU_LIMIT_WITH_AN_EXAMPLE = "arp";
const LIMITS_WITHOUT_TWO_RATES = [
    "interfaces.ethernet.*.rate_limit.output",
    "interfaces.vlan_interface.*.rate_limit.input",
    "interfaces.vlan_interface.*.rate_limit.output",
];

export class KeyPaths {
    private static readonly GAPS = join(import.meta.dir, "key-gaps.json");

    /** Keys without an example, because they are experimental on all platforms, each with its cause. */
    static readonly EXPERIMENTAL_EVERYWHERE: Readonly<Record<string, string>> = {
        "interfaces.ipsec.*.remote_identity.fqdn": "FortiOS matches only the subject of a certificate, and no other platform has it",
        "interfaces.ipsec.*.remote_identity.email": "FortiOS matches only the subject of a certificate, and no other platform has it",
        "interfaces.ipsec.*.remote_identity.address": "FortiOS matches only the subject of a certificate, and no other platform has it",
        "interfaces.lag.*.vlan_translation": "only on Junos, with only a `commit check` on a QFX5100",
        "services.dns64": "only on FortiOS, and no host sent a query to its DNS server on the FG-3700D",
        "firewall.malformed": "only on FortiOS, with a test of one anomaly check on the FG-3700D",
        ...Object.fromEntries(
            Object.keys(DEVICE.system.cpu_protection)
                .filter((kind) => kind !== CPU_LIMIT_WITH_AN_EXAMPLE)
                .map((kind) => [
                    `system.cpu_protection.${kind}`,
                    "only on FortiOS, and no flood got to the host protection engine of the FG-3700D",
                ])
        ),
        ...Object.fromEntries(
            Object.keys(DEVICE.firewall.flood_limits[0].limits).map((limit) => [
                `firewall.flood_limits[].limits.${limit}.block_source_minutes`,
                "only on FortiOS, and the FG-3700D accepted the quarantine but showed no blocked source",
            ])
        ),
        ...Object.fromEntries(
            LIMITS_WITHOUT_TWO_RATES.flatMap((limit) =>
                ["pir", "be", "exceed"].map((key) => [
                    `${limit}.${key}`,
                    "on no platform: EOS polices two rates only on the input of a port, RouterOS has no policer with two rates, and a QFX5100, a FortiGate, and a CE6855 cannot write the DSCP of the packets above the rate",
                ])
            )
        ),
    };

    static experimentalEverywhere(path: string): boolean {
        return Object.keys(KeyPaths.EXPERIMENTAL_EVERYWHERE).some((key) => path === key || KeyPaths.inside(path, key));
    }

    static all(shape: Shape, path = ""): string[] {
        if (shape === 0 || KeyPaths.secret(shape)) return [];
        if (Array.isArray(shape)) return KeyPaths.all((shape as readonly [Shape])[0], `${path}[]`);

        return Object.entries(shape as ShapeMap).flatMap(([key, inner]) => {
            const at = path ? `${path}.${key}` : key;
            return [at, ...KeyPaths.all(inner, at)];
        });
    }

    static held(value: unknown, shape: Shape, path = "", steps: Step[] = []): Held[] {
        if (shape === 0 || KeyPaths.secret(shape) || !value || typeof value !== "object") return [];
        if (Array.isArray(value)) {
            const item: Shape = Array.isArray(shape) ? (shape as readonly [Shape])[0] : shape;
            const at = Array.isArray(shape) ? `${path}[]` : path;
            return value.flatMap((v, i) => KeyPaths.held(v, item, at, [...steps, i]));
        }
        if (Array.isArray(shape)) return [];

        const map = shape as ShapeMap;
        return Object.entries(value).flatMap(([key, v]) => {
            const name = Object.hasOwn(map, "*") ? "*" : key;
            if (v === undefined || !Object.hasOwn(map, name)) return [];

            const at = path ? `${path}.${name}` : name;
            return [{ path: at, steps: [...steps, key] }, ...KeyPaths.held(v, map[name]!, at, [...steps, key])];
        });
    }

    static topmost(paths: readonly string[]): string[] {
        return paths.filter((path) => !paths.some((outer) => KeyPaths.inside(path, outer)));
    }

    static ratchet(found: readonly string[], list: string, fix: string): string[] {
        const listed = KeyPaths.listed(list);
        const closed = listed.filter((path) => !found.includes(path));
        const fresh = found.filter((path) => !listed.includes(path) && !closed.some((outer) => KeyPaths.inside(path, outer)));
        return [
            ...fresh.map((path) => `${path}: ${fix}`),
            ...(fresh.length ? ["Close each gap in this list. Do not add a gap to test/key-gaps.json."] : []),
            ...closed.map((path) => {
                const inside = found.filter((inner) => KeyPaths.inside(inner, path));
                return inside.length
                    ? `${path}: only its keys ${inside.join(", ")} are gaps. Replace it with them in ${list} in test/key-gaps.json.`
                    : `${path}: not a gap now. Remove it from ${list} in test/key-gaps.json.`;
            }),
        ];
    }

    static listed(list: string): string[] {
        const gaps = JSON.parse(readFileSync(KeyPaths.GAPS, "utf8")) as unknown;
        return (list.split(".").reduce((value: any, key) => value?.[key], gaps) as string[] | undefined) ?? [];
    }

    static inside(path: string, outer: string): boolean {
        return path.startsWith(`${outer}.`) || path.startsWith(`${outer}[]`);
    }

    /** The devices of the examples, and in `written` the same devices before `Project.read` changes them. */
    static async examples(filesFrom?: string): Promise<{ settings: object[]; written: object[]; devices: Device[] }> {
        const examples = join(import.meta.dir, "..", "examples");
        const scratch = mkdtempSync(join(tmpdir(), "circuit-key-paths-"));
        const read = { settings: [] as object[], written: [] as object[], devices: [] as Device[] };
        const networks = registry.networks;
        networks.push = (...added: Registered[]) => {
            for (const network of added)
                network.devices.push = (...devices: Registered["devices"]) => {
                    read.written.push(...devices.map(({ device }) => structuredClone(device)));
                    return Array.prototype.push.apply(network.devices, devices);
                };
            return Array.prototype.push.apply(networks, added);
        };

        try {
            for (const name of readdirSync(examples).sort()) {
                cpSync(join(examples, name), join(scratch, name), { recursive: true });
                for (const network of (await Project.read(join(scratch, name))).networks) {
                    read.settings.push(network.settings);
                    read.devices.push(...Object.values(network.devices));
                    if (filesFrom) KeyPaths.rebase(Object.values(network.devices), join(examples, name), filesFrom);
                }
            }
        } finally {
            delete (networks as { push?: unknown }).push;
            rmSync(scratch, { recursive: true, force: true });
        }
        return read;
    }

    private static rebase(devices: readonly Device[], from: string, to: string): void {
        const certificates = devices.flatMap((device) => Object.values(device.system?.certificates ?? {}));
        for (const certificate of certificates)
            if (certificate) certificate.certificate_file = relative(to, join(from, certificate.certificate_file));
    }

    private static secret(shape: Shape): boolean {
        return typeof shape === "object" && !Array.isArray(shape) && Object.keys(shape).sort().join() === "secret,secret_file";
    }
}
