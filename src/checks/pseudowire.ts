import { Address } from "../core/address";
import type { Device, Pseudowire } from "../model";

type Report = (message: string) => void;

export class PseudowireChecks {
    private static readonly MAX_PW_ID = 4_294_967_295;

    private static readonly MAX_MTU = 65_535;

    private static readonly MEMBERSHIP = ["access_vlan", "trunk_vlans", "qinq_vlan"] as const;

    static check(device: Device, report: Report): void {
        const lsrId = device.routing?.mpls?.ldp?.lsr_id;
        const seen = new Map<string, string>();

        for (const [name, pseudowire] of Object.entries(device.interfaces?.pseudowire ?? {})) {
            if (!pseudowire) continue;
            const at = `interfaces.pseudowire.${name}`;
            const { peer, pw_id: id, mtu } = pseudowire;

            if (!lsrId)
                report(
                    `${at} is set without routing.mpls, but LDP makes the pseudowire, and the core forwards its frames by label. Write routing.mpls.ldp.`
                );

            if (!Address.isValid(peer) || Address.family(peer) !== "ipv4")
                report(`${at}.peer ${peer} is not an IPv4 address. Write the LSR ID of the far PE, such as 192.0.2.2.`);
            else if (peer === lsrId) report(`${at}.peer ${peer} is the LSR ID of this router. Write the LSR ID of the far PE.`);

            if (!Number.isInteger(id) || id < 1 || id > PseudowireChecks.MAX_PW_ID)
                report(
                    `${at}.pw_id ${id} is not an integer from 1 to ${PseudowireChecks.MAX_PW_ID}. Write the same pw_id at the two ends.`
                );

            if (mtu !== undefined && (!Number.isInteger(mtu) || mtu < 1 || mtu > PseudowireChecks.MAX_MTU))
                report(
                    `${at}.mtu ${mtu} is not an integer from 1 to ${PseudowireChecks.MAX_MTU}, in bytes. Write the same mtu at the two ends.`
                );

            PseudowireChecks.vlans(device, at, pseudowire, report);

            const key = `${peer} ${id}`;
            const other = seen.get(key);
            if (other)
                report(
                    `${at} has pw_id ${id} to ${peer}, and interfaces.pseudowire.${other} has the same. Give each pseudowire to one peer a different pw_id.`
                );
            else seen.set(key, name);
        }
    }

    private static vlans(device: Device, at: string, pseudowire: Pseudowire, report: Report): void {
        const written = PseudowireChecks.MEMBERSHIP.filter((field) => pseudowire[field] !== undefined);
        if (!written.length) report(`${at} has no VLAN. Write access_vlan, trunk_vlans, or qinq_vlan.`);
        if (written.length > 1) report(`${at} has ${written.join(" and ")}. Write only one of them.`);

        const trunk = pseudowire.trunk_vlans;
        if (trunk && !trunk.length) report(`${at}.trunk_vlans is empty. Write the VLANs of the pseudowire, or write access_vlan.`);
        for (const [index, vlan] of (trunk ?? []).entries())
            if (trunk!.indexOf(vlan) !== index) report(`${at}.trunk_vlans has ${vlan} two times. Remove one of them.`);

        const vlans = device.switching?.vlans ?? {};
        for (const vlan of trunk ?? [])
            if (vlans[vlan]?.private_vlan)
                report(
                    `${at}.trunk_vlans ${vlan} is a secondary VLAN, but only access ports can be in a secondary VLAN. Write its primary VLAN.`
                );

        const qinq = pseudowire.qinq_vlan;
        if (qinq && (vlans[qinq]?.private_vlan || Object.values(vlans).some((other) => other?.private_vlan?.primary === qinq)))
            report(`${at}.qinq_vlan ${qinq} is in a private VLAN. Give the QinQ pseudowire a different VLAN.`);
    }
}
