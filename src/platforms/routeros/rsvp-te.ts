import { Derive } from "../../core/derive";
import type { Device, Rate, RsvpTe, RsvpTeTunnel, TunnelPath } from "../../model";
import { RouterOsQueues } from "./queues";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsRsvpTe {
    static render(render: RouterOsRender, device: Device): void {
        const mpls = device.routing?.mpls;
        const rsvpTe = mpls?.rsvp_te;
        if (!mpls || !rsvpTe) return;

        const ldp = mpls.ldp.interfaces.map((iface) => render.name(iface));
        for (const [iface, settings] of RouterOsSyntax.entries(rsvpTe.interfaces)) {
            const name = render.name(iface);
            if (!ldp.includes(name)) render.add("/mpls interface", "add", { interface: name });
            const groups = RouterOsRsvpTe.mask(rsvpTe, settings.admin_groups);
            render.add("/mpls traffic-eng interface", "add", {
                bandwidth: RouterOsRsvpTe.bandwidth(settings.bandwidth),
                interface: name,
                "resource-class": groups === undefined ? undefined : `0x${groups.toString(16).toUpperCase()}`,
            });
        }

        for (const [name, tunnel] of Object.entries(rsvpTe.tunnels ?? {})) {
            const secondaries = Object.entries(tunnel.secondary_paths ?? {});
            for (const [path, settings] of [[name, tunnel] as const, ...secondaries])
                render.add("/mpls traffic-eng path", "add", RouterOsRsvpTe.path(rsvpTe, tunnel, path, settings));

            render.add("/mpls traffic-eng tunnel", "add", {
                bandwidth: tunnel.bandwidth && RouterOsRsvpTe.bandwidth(tunnel.bandwidth),
                comment: tunnel.description,
                "from-address": mpls.ldp.lsr_id,
                name,
                "primary-path": name,
                "secondary-paths": secondaries.length ? secondaries.map(([path]) => path).join(",") : undefined,
                "secondary-standby": secondaries[0]?.[1].standby ? "yes" : undefined,
                "to-address": tunnel.destination,
            });
        }
    }

    private static path(rsvpTe: RsvpTe, tunnel: RsvpTeTunnel, name: string, path: TunnelPath): Record<string, string | undefined> {
        const groups = path.admin_groups;
        const mask = (names: readonly string[] | undefined) => RouterOsRsvpTe.mask(rsvpTe, names)?.toString();
        return {
            "affinity-exclude": mask(groups?.exclude_group),
            "affinity-include-all": mask(groups?.include_all_group),
            "affinity-include-any": mask(groups?.include_any_group),
            "holding-priority": tunnel.hold_priority?.toString(),
            hops: path.explicit_path?.map((hop) => `${hop.address}/${hop.hop_type}`).join(","),
            name,
            "record-route": tunnel.record_route ? "yes" : undefined,
            "setup-priority": tunnel.setup_priority?.toString(),
            "use-cspf": path.cspf ? "yes" : undefined,
        };
    }

    private static mask(rsvpTe: RsvpTe, groups: readonly string[] | undefined): number | undefined {
        if (!groups?.length) return undefined;
        return groups.reduce((mask, group) => (mask | (1 << (rsvpTe.admin_groups?.[group] ?? 0))) >>> 0, 0);
    }

    private static bandwidth(rate: Rate): string {
        return RouterOsQueues.rate(Derive.bitsPerSecond(rate));
    }

    static unsupported(device: Device): string[] {
        const areas = Object.entries(device.routing?.ospf?.areas ?? {}).filter(([, area]) => area.traffic_engineering);
        const found = areas
            .slice(1)
            .map(
                ([id]) =>
                    `routing.ospf.areas.${id}.traffic_engineering on a second area: RouterOS runs traffic engineering only in one OSPF area. Write it on one area.`
            );

        for (const [name, tunnel] of Object.entries(device.routing?.mpls?.rsvp_te?.tunnels ?? {}))
            for (const [path, settings] of Object.entries(tunnel.secondary_paths ?? {}).slice(1))
                if (settings.standby)
                    found.push(
                        `routing.mpls.rsvp_te.tunnels.${name}.secondary_paths.${path}.standby: This is not the first secondary path. RouterOS prepares only one secondary path, the first that becomes active. Write standby only on the first path.`
                    );
        return found;
    }
}
