import type { Device, Family, Prefix, RadiusServer } from "../../model";

export class RouterOsSyntax {
    static readonly NETWORKS: Record<Family, string> = { ipv4: "bgp-networks-v4", ipv6: "bgp-networks-v6" };

    private static readonly INFINITE_LIFETIME = 4_294_967_295;

    static entries<V>(map: Readonly<Record<string, V | undefined>> | undefined): [string, V][] {
        return Object.entries(map ?? {}).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as [string, V]]));
    }

    static prefixesOf(device: Device, set: string): readonly Prefix[] | undefined {
        const declared = device.routing?.prefix_sets?.[set];
        if (!declared || !("prefixes" in declared)) return undefined;

        const prefixes = declared.prefixes;
        return Array.isArray(prefixes) ? prefixes : Object.values(prefixes);
    }

    static port(name: string): string {
        return `[ find default-name=${name} ]`;
    }

    static inVrf(address: string, vrf: string | undefined): string {
        return vrf ? `${address}@${vrf}` : address;
    }

    static radiusServers(servers: readonly RadiusServer[] | undefined): string {
        return JSON.stringify(
            (servers ?? []).map((server) => [
                server.address,
                server.vrf,
                server.auth_port,
                server.acct_port,
                server.source_address,
                "secret" in server.secret_key ? server.secret_key.secret : server.secret_key.secret_file,
            ])
        );
    }

    static yesNo(on: boolean | undefined): string {
        return on ? "yes" : "no";
    }

    static hex(value: number | undefined): string | undefined {
        return value === undefined ? undefined : `0x${value.toString(16)}`;
    }

    static yesWhen(on: boolean | undefined): "yes" | undefined {
        return on ? "yes" : undefined;
    }

    static lifetime(seconds: number | undefined): string | undefined {
        if (seconds === undefined) return undefined;
        return seconds === RouterOsSyntax.INFINITE_LIFETIME ? "infinity" : RouterOsSyntax.duration(seconds);
    }

    static duration(seconds: number): string {
        const units = [
            ["w", 604_800],
            ["d", 86_400],
            ["h", 3600],
            ["m", 60],
            ["s", 1],
        ] as const;
        let remaining = seconds;
        let text = "";

        for (const [unit, size] of units) {
            const count = Math.floor(remaining / size);
            if (count > 0) text += `${count}${unit}`;
            remaining %= size;
        }

        return text || "0s";
    }
}
