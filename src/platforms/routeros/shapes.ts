import type { Device } from "../../model";
import { RouterOsRender } from "./render";
import { RouterOsRouting } from "./routing";
import { RouterOsSyntax } from "./syntax";

export class RouterOsShapes {
    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const firewall = device.firewall;
        const list = (value: unknown) => Array.isArray(value) && value.length > 1;

        const taken = Object.keys(firewall?.interface_sets ?? {}).filter((set) => RouterOsRender.TAKEN_LISTS.includes(set));
        for (const set of taken)
            found.push(`firewall.interface_sets.${set}: The router has an interface list with this name. Give the set a different name.`);

        const chains = (["input", "forward", "output"] as const).map(
            (chain) => [`firewall.filter.${chain}.rules`, firewall?.filter?.[chain]?.rules] as const
        );
        const others = [
            ["firewall.nat.source", firewall?.nat?.source],
            ["firewall.nat.destination", firewall?.nat?.destination],
            ["qos.marking", device.qos?.marking],
        ] as const;

        for (const [where, rules] of [...chains, ...others]) {
            (rules ?? []).forEach((rule, index) => {
                for (const field of ["src", "dst", "in_interface", "out_interface"] as const) {
                    if (list(rule.if?.[field])) found.push(`${where}[${index}].if.${field} with a list: Write one rule for each value.`);
                }
            });
        }

        for (const [name, rules] of RouterOsSyntax.entries(device.switching?.acls)) {
            rules.forEach((rule, index) => {
                for (const field of ["src", "dst", "vlan"] as const) {
                    if (list(rule.if?.[field]))
                        found.push(`switching.acls.${name}[${index}].if.${field} with a list: Write one rule for each value.`);
                }
            });
        }

        const allow = device.management?.allow;
        if (typeof allow === "string") found.push(`management.allow ${allow}: This is the name of an address set. Write its prefixes.`);

        found.push(...RouterOsRouting.policyGaps(device));

        return found;
    }
}
