import type { Step } from "../platform";
import type { FortiOsNode } from "./tree";
import { FortiOsTree } from "./tree";

type Changed = (section: string, name: string) => boolean;

export class FortiOsSoftClear {
    private static readonly MAP_LISTS: Record<string, string> = {
        "match-ip-address": "router prefix-list",
        "match-ip6-address": "router prefix-list6",
        "match-as-path": "router aspath-list",
        "match-community": "router community-list",
        "set-community-delete": "router community-list",
    };

    private static readonly NEIGHBOR_MAPS = { in: ["route-map-in", "route-map-in6"], out: ["route-map-out", "route-map-out6"] } as const;

    private static readonly POLICY_OF = { in: "import", out: "export" } as const;

    static steps(want: FortiOsNode, have: FortiOsNode, changed: Changed): Step[] {
        const show: string[] = [];
        const send: string[] = [];
        const held = have.blocks.get("router bgp")?.blocks.get("neighbor")?.entries;

        for (const [address, { block }] of want.blocks.get("router bgp")?.blocks.get("neighbor")?.entries ?? []) {
            const before = held?.get(address)?.block;
            if (!before) continue;

            for (const direction of ["in", "out"] as const) {
                const clears = FortiOsSoftClear.NEIGHBOR_MAPS[direction].some((key) => {
                    const map = block.settings.get(key);
                    const old = before.settings.get(key);
                    if (map === undefined) return false;

                    const name = FortiOsTree.bare(map);
                    return old === undefined || FortiOsTree.bare(old) !== name || FortiOsSoftClear.mapChanged(want, name, changed);
                });
                if (!clears) continue;

                show.push(
                    `~ neighbor ${address}: soft clear ${direction}, because its ${FortiOsSoftClear.POLICY_OF[direction]} policy changes`
                );
                send.push(`execute router clear bgp ${address.includes(":") ? "ipv6" : "ip"} ${address} soft ${direction}`);
            }
        }

        return send.length ? [{ title: "router bgp, soft clear", show, send }] : [];
    }

    private static mapChanged(want: FortiOsNode, name: string, changed: Changed): boolean {
        if (changed("router route-map", name)) return true;

        const rules = want.blocks.get("router route-map")?.entries.get(name)?.block.blocks.get("rule")?.entries.values() ?? [];
        return [...rules].some(({ block }) =>
            Object.entries(FortiOsSoftClear.MAP_LISTS).some(([key, section]) => {
                const list = block.settings.get(key);
                return list !== undefined && changed(section, FortiOsTree.bare(list));
            })
        );
    }
}
