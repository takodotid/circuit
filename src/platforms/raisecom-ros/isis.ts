import { Secrets } from "../../core/secrets";
import type { Device, Isis } from "../../model";
import type { Group } from "../line-diff";

export class RaisecomRosIsis {
    static readonly PROCESS = 1;

    static readonly HEADER = /^router isis \d+$/;

    private static readonly IS_TYPE: Record<Isis["level_capability"], string | undefined> = {
        "level-1": "level-1",
        "level-2": "level-2-only",
        "level-1-2": undefined,
    };

    static policies(device: Device): string[] {
        const leak = device.routing?.isis?.level2_to_level1;
        return leak ? [leak.import_policy] : [];
    }

    static process(device: Device): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const lines = [`net ${isis.net}`, "metric-style wide"];
        if (isis.overload_bit) lines.push("set-overload-bit");
        const level = RaisecomRosIsis.IS_TYPE[isis.level_capability];
        if (level) lines.push(`is-type ${level}`);

        const key = isis.authentication?.key;
        if (key && isis.level_capability !== "level-2") lines.push(`area-password md5 ${Secrets.marker(key)}`);
        if (key && isis.level_capability !== "level-1") lines.push(`domain-password md5 ${Secrets.marker(key)}`);

        const leak = isis.level2_to_level1;
        if (leak) lines.push(`redistribute isis ip level-2 into level-1 route-map ${leak.import_policy}`);

        return [`router isis ${RaisecomRosIsis.PROCESS}`, ...lines.map((line) => `  ${line}`), "!"];
    }

    static interfaceLines(device: Device, name: string): string[] {
        const isis = device.routing?.isis;
        if (!isis || !(name in isis.interfaces)) return [];

        const settings = isis.interfaces[name] ?? {};
        const lines = [`ip router isis ${RaisecomRosIsis.PROCESS}`];
        if (settings.network === "point-to-point") lines.push("isis network point-to-point");
        if (settings.metric !== undefined) lines.push(`isis metric ${settings.metric}`);
        if (settings.passive) lines.push("isis passive");
        if (settings.bfd) lines.push("isis bfd enable");
        if (isis.authentication) lines.push(`isis password md5 ${Secrets.marker(isis.authentication.key)}`);
        return lines;
    }

    static head(line: string): string | undefined {
        if (line.startsWith("net ")) return line;
        return /^(area-password|domain-password|isis password|redistribute isis ip level-2 into level-1) /.exec(line)?.[1];
    }

    static undo(line: string): string | undefined {
        const keyword =
            /^(area-password|domain-password|isis password|is-type|isis metric|redistribute isis ip level-2 into level-1) /.exec(line);
        return keyword ? `no ${keyword[1]}` : undefined;
    }

    static removed(top: Group | undefined): string[] {
        const gone = top?.remove.filter((line) => RaisecomRosIsis.HEADER.test(line)) ?? [];
        if (top) top.remove = top.remove.filter((line) => !gone.includes(line));
        return gone;
    }

    static unsupported(device: Device, routesHere: (name: string) => boolean): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const found: string[] = [];
        if (isis.address_families.includes("ipv6"))
            found.push("routing.isis.address_families ipv6: IS-IS runs only for IPv4 on this platform. Remove ipv6.");
        if (isis.multi_topology) found.push("routing.isis.multi_topology: ROS 6.5.2 has no multi-topology IS-IS. Remove multi_topology.");
        if (isis.levels)
            found.push(
                "routing.isis.levels: The switch signs the hellos of an interface with one key for the two levels. Write routing.isis.authentication."
            );

        const auth = isis.authentication;
        if (auth && auth.algorithm !== "hmac-md5")
            found.push(
                `routing.isis.authentication with ${auth.algorithm}: The switch signs IS-IS only with HMAC-MD5. Write algorithm hmac-md5.`
            );

        for (const name of Object.keys(isis.interfaces))
            if (!routesHere(name))
                found.push(
                    `routing.isis.interfaces.${name}: IS-IS runs only on routed ports, loopbacks, and VLAN interfaces on this platform. Remove this interface.`
                );

        return found;
    }
}
