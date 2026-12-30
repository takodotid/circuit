import { Derive } from "../../core/derive";
import type { Device, Lag, Port, Pseudowire } from "../../model";
import type { RouterOsRender } from "./render";

export class RouterOsBridgeFilters {
    private static readonly NAT = "/interface bridge nat";

    private static readonly WHOLE_MAC = "FF:FF:FF:FF:FF:FF";

    static render(render: RouterOsRender, switched: readonly [string, Port | Lag | Pseudowire][]): void {
        for (const [port, settings] of switched)
            if (settings.bound_to) RouterOsBridgeFilters.bound(render, render.name(port), settings.bound_to);
    }

    private static bound(render: RouterOsRender, name: string, hosts: NonNullable<Port["bound_to"]>): void {
        const chain = RouterOsBridgeFilters.boundChain(name);
        const comment = `${name} bound to its hosts`;
        render.add(RouterOsBridgeFilters.NAT, "add", {
            action: "jump",
            chain: "dstnat",
            comment,
            "in-interface": name,
            "jump-target": chain,
        });

        for (const host of hosts) {
            const mac = `${host.mac.toUpperCase()}/${RouterOsBridgeFilters.WHOLE_MAC}`;
            const sources = Derive.boundSources(host);
            const back = (protocol: string, source: Record<string, string> = {}) =>
                render.add(RouterOsBridgeFilters.NAT, "add", {
                    action: "return",
                    chain,
                    "mac-protocol": protocol,
                    ...source,
                    "src-mac-address": mac,
                });
            for (const address of sources.ipv4) back("ip", { "src-address": address });
            for (const address of sources.ipv6) back("ipv6", { "src-address6": address });
            back("arp");
        }

        render.add(RouterOsBridgeFilters.NAT, "add", { action: "drop", chain, comment });
    }

    private static boundChain(name: string): string {
        return `bound-${name}`;
    }

    static unsupported(device: Device): string[] {
        const members = Derive.ports(device).flatMap(([name, port]) =>
            port.bound_to && port.in_lag ? [`interfaces.ethernet.${name}`] : []
        );
        const lags = Object.entries(device.interfaces?.lag ?? {}).flatMap(([name, lag]) =>
            lag?.bound_to ? [`interfaces.lag.${name}`] : []
        );
        return [...members, ...lags].map((where) => `${where}.bound_to: This key was not tested on a LAG. Remove bound_to.`);
    }
}
