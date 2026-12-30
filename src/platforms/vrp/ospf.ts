import type { Device, OspfAuthentication } from "../../model";

export class VrpOspf {
    static readonly AUTH: Partial<Record<OspfAuthentication["algorithm"], string>> = { md5: "md5", "hmac-sha-256": "hmac-sha256" };

    static unsupported(device: Device): string[] {
        const ospf = device.routing?.ospf;
        if (!ospf) return [];

        const found: string[] = [];
        if (ospf.address_families?.includes("ipv6"))
            found.push("routing.ospf for IPv6: Circuit builds OSPF on VRP only for IPv4. Remove ipv6 from address_families.");

        for (const [areaId, area] of Object.entries(ospf.areas))
            for (const [name, settings] of Object.entries(area.interfaces)) {
                const where = `routing.ospf.areas.${areaId}.interfaces.${name}`;
                if (settings?.network === "point-to-multipoint" && settings.neighbors)
                    found.push(
                        `${where}.neighbors on a point-to-multipoint link: The switch sends its hellos there by multicast. \`peer\` is for NBMA links only, and V200R005 has no \`p2mp-peer\`. Remove neighbors.`
                    );

                const pointToPoint = device.interfaces?.gre?.[name] ?? device.interfaces?.loopback?.[name];
                if (pointToPoint && settings?.network && settings.network !== "point-to-point")
                    found.push(
                        `${where}.network ${settings.network}: The switch runs OSPF on a tunnel or a loopback only as point-to-point. Write point-to-point.`
                    );

                const authentication = settings?.authentication;
                if (authentication && !VrpOspf.AUTH[authentication.algorithm])
                    found.push(
                        `${where}.authentication.algorithm ${authentication.algorithm}: The switch signs OSPF only with md5 or hmac-sha-256. Write one of these.`
                    );
                if (authentication?.key_id === 0)
                    found.push(`${where}.authentication.key_id 0: The switch numbers keys from 1. Write a different number.`);
            }

        return found;
    }

    static experimental(device: Device): string[] {
        const found: string[] = [];

        for (const [areaId, area] of Object.entries(device.routing?.ospf?.areas ?? {})) {
            const where = `routing.ospf.areas.${areaId}`;
            for (const key of ["type", "no_summaries", "stub_default_cost"] as const)
                if (area[key] !== undefined) found.push(`${where}.${key}`);

            for (const [name, settings] of Object.entries(area.interfaces)) {
                for (const key of ["hello_interval", "dead_interval", "authentication"] as const) {
                    if (settings?.[key] !== undefined) found.push(`${where}.interfaces.${name}.${key}`);
                }
            }
        }

        return found;
    }

    static head(line: string): string | undefined {
        return /^(silent-interface \S+|import-route (direct|static))$/.test(line) ? line : undefined;
    }

    static undo(line: string): string | undefined {
        const summary = /^abr-summary \S+ \S+/.exec(line);
        if (summary) return `undo ${summary[0]}`;
        const process = /^ospf \d+(?= (?:router-id|vpn-instance) )/.exec(line);
        return process ? `undo ${process[0]}` : undefined;
    }
}
