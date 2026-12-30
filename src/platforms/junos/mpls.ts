import type { Device } from "../../model";
import type { JunosNames } from "./names";
import type { JunosStatements } from "./statements";

export class JunosMpls {
    static render(out: JunosStatements, device: Device, names: JunosNames): void {
        const ldp = device.routing?.mpls?.ldp;
        if (!ldp) return;

        for (const name of ldp.interfaces) {
            const unit = names.unit(name);
            const dot = unit.lastIndexOf(".");
            out.set("interfaces", unit.slice(0, dot), "unit", unit.slice(dot + 1), "family mpls");
            out.set("protocols mpls interface", unit);
            out.set("protocols ldp interface", unit);
        }
    }

    static unsupported(device: Device): string[] {
        const mpls = device.routing?.mpls;
        const ldp = mpls?.ldp;
        if (!ldp) return [];

        const keys = (
            ["ipv6_transport_address", "prefer_ipv4_transport", "targets", "import_policy", "export_policy", "neighbors"] as const
        ).filter((key) => ldp[key] !== undefined);
        const found = [
            ...[...(ldp.address_families?.includes("ipv6") ? ["address_families ipv6"] : []), ...keys].map((key) => `ldp.${key}`),
            ...(mpls.rsvp_te ? ["rsvp_te"] : []),
        ].map((key) => `routing.mpls.${key}: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router.`);
        if (ldp.lsr_id !== device.routing?.router_id)
            found.push(
                `routing.mpls.ldp.lsr_id ${ldp.lsr_id}: Junos uses routing.router_id as the LSR ID. Write the same address in the two keys.`
            );
        return found;
    }
}
