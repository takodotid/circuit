import { Secrets } from "../../core/secrets";
import type { Device, Isis, IsisAuthentication } from "../../model";
import type { Group } from "../line-diff";
import { VrpRoutedPorts } from "./routed-ports";

type Level = 1 | 2;

export class VrpIsis {
    private static readonly PROCESS = 1;

    private static readonly LEVEL: Record<Isis["level_capability"], string | undefined> = {
        "level-1": "level-1",
        "level-2": "level-2",
        "level-1-2": undefined,
    };

    private static readonly LEAK = {
        ipv4: "import-route isis level-2 into level-1 filter-policy route-policy",
        ipv6: "ipv6 import-route isis level-2 into level-1 filter-policy route-policy",
    } as const;

    static readonly AUTH: Partial<Record<IsisAuthentication["algorithm"], string>> = { "hmac-md5": "md5", "hmac-sha-256": "hmac-sha256" };

    private static readonly LEVEL_AUTH: Record<Level, string> = { 1: "area-authentication-mode", 2: "domain-authentication-mode" };

    private static readonly HEADER = /^isis \d+$/;

    static policies(device: Device): string[] {
        const leak = device.routing?.isis?.level2_to_level1;
        return leak ? [leak.import_policy] : [];
    }

    static lines(device: Device): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const level = VrpIsis.LEVEL[isis.level_capability];
        const policy = isis.level2_to_level1?.import_policy;
        const ipv4 = isis.address_families.includes("ipv4");
        const ipv6 = isis.address_families.includes("ipv6");
        const keys = Object.entries(VrpIsis.keys(isis)).map(
            ([at, key]) => `${VrpIsis.LEVEL_AUTH[Number(at) as Level]} ${VrpIsis.signed(key)}`
        );
        const lines = [
            ...(level ? [`is-level ${level}`] : []),
            "cost-style wide",
            `network-entity ${isis.net}`,
            ...keys,
            ...(policy && ipv4 ? [`${VrpIsis.LEAK.ipv4} ${policy}`] : []),
            ...(isis.overload_bit ? ["set-overload"] : []),
            ...(ipv6 ? [`ipv6 enable topology ${isis.multi_topology ? "ipv6" : "standard"}`] : []),
            ...(policy && ipv6 ? [`${VrpIsis.LEAK.ipv6} ${policy}`] : []),
        ];

        return [`isis ${VrpIsis.PROCESS}`, ...lines.map((line) => ` ${line}`), "#"];
    }

    static interfaceLines(device: Device, name: string, bfd: readonly string[]): string[] {
        const isis = device.routing?.isis;
        const settings = isis?.interfaces[name];
        if (!isis || !(name in isis.interfaces)) return [];

        const families = isis.address_families;
        const metric = settings?.metric;
        const keys = Object.entries(VrpIsis.keys(isis)).map(([level, key]) => [level, VrpIsis.signed(key)] as const);
        const oneKey = new Set(keys.map(([, signed]) => signed)).size === 1;
        const hellos = oneKey
            ? [`isis authentication-mode ${keys[0]![1]}`]
            : keys.map(([level, signed]) => `isis authentication-mode ${signed} level-${level}`);

        return [
            ...(families.includes("ipv4") ? [`isis enable ${VrpIsis.PROCESS}`] : []),
            ...(families.includes("ipv6") ? [`isis ipv6 enable ${VrpIsis.PROCESS}`] : []),
            ...(settings?.network === "point-to-point" ? ["isis circuit-type p2p"] : []),
            ...(metric === undefined ? [] : [`isis cost ${metric}`]),
            ...(metric !== undefined && isis.multi_topology ? [`isis ipv6 cost ${metric}`] : []),
            ...(settings?.passive ? ["isis silent"] : []),
            ...(keys.length ? hellos : []),
            ...(settings?.bfd ? ["isis bfd enable", ...bfd] : []),
        ];
    }

    static runsIpv6(device: Device, name: string): boolean {
        const isis = device.routing?.isis;
        return Boolean(isis && name in isis.interfaces && isis.address_families.includes("ipv6"));
    }

    static wantsBfd(device: Device): boolean {
        return Object.values(device.routing?.isis?.interfaces ?? {}).some((settings) => settings?.bfd);
    }

    private static keys(isis: Isis): Partial<Record<Level, IsisAuthentication>> {
        const runs: Record<Level, boolean> = { 1: isis.level_capability !== "level-2", 2: isis.level_capability !== "level-1" };
        const keys: Partial<Record<Level, IsisAuthentication>> = {};

        for (const level of [1, 2] as const) {
            const key = isis.levels?.[level]?.authentication ?? isis.authentication;
            if (runs[level] && key && VrpIsis.AUTH[key.algorithm]) keys[level] = key;
        }

        return keys;
    }

    private static signed(key: IsisAuthentication): string {
        const id = key.key_id === undefined ? "" : ` key-id ${key.key_id}`;
        return `${VrpIsis.AUTH[key.algorithm]}${id} cipher ${Secrets.marker(key.key)}`;
    }

    static head(line: string): string | undefined {
        const hello = /^isis authentication-mode .*?( level-\d)?$/.exec(line);
        if (hello) return `isis authentication-mode${hello[1] ?? ""}`;
        return /^(area|domain)-authentication-mode /.exec(line)?.[0].trim();
    }

    static undo(line: string, path: readonly string[]): string | undefined {
        if (line.startsWith("isis circuit-type ")) return "undo isis circuit-type";
        const hello = /^isis authentication-mode .*?( level-\d)?$/.exec(line);
        if (hello) return `undo isis authentication-mode${hello[1] ?? ""}`;
        if (!path[0] || !VrpIsis.HEADER.test(path[0])) return undefined;

        const leak = /^((?:ipv6 )?import-route isis level-2 into level-1) /.exec(line);
        if (leak) return `undo ${leak[1]}`;
        const keyword = /^(is-level|cost-style|ipv6 enable|area-authentication-mode|domain-authentication-mode) /.exec(line);
        return keyword ? `undo ${keyword[1]}` : undefined;
    }

    static removed(top: Group | undefined): string[] {
        const gone = top?.remove.filter((line) => VrpIsis.HEADER.test(line)) ?? [];
        if (top) top.remove = top.remove.filter((line) => !gone.includes(line));
        return gone;
    }

    static unsupported(device: Device): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const found: string[] = [];
        const keys = [
            ["routing.isis.authentication", isis.authentication],
            ["routing.isis.levels.1.authentication", isis.levels?.[1]?.authentication],
            ["routing.isis.levels.2.authentication", isis.levels?.[2]?.authentication],
        ] as const;
        for (const [where, key] of keys)
            if (key && !VrpIsis.AUTH[key.algorithm])
                found.push(
                    `${where}.algorithm ${key.algorithm}: The switch signs IS-IS only with hmac-md5 or hmac-sha-256. Write one of these.`
                );

        const signed = new Set(Object.values(VrpIsis.keys(isis)).map((key) => VrpIsis.signed(key)));
        for (const [name, settings] of Object.entries(isis.interfaces)) {
            const where = `routing.isis.interfaces.${name}`;
            if (!device.interfaces?.vlan_interface?.[name] && !VrpRoutedPorts.port(device, name))
                found.push(`${where}: On VRP, Circuit writes IS-IS only on a VLAN interface or a routed port. Write one of these.`);
            if (settings?.network === "point-to-point" && signed.size > 1)
                found.push(
                    `${where}.network point-to-point with a key for each level: The switch sends one hello there for the two levels, and signs it with one key. Write routing.isis.authentication.`
                );
        }

        return found;
    }
}
