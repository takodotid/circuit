import { Address } from "../core/address";
import { Derive } from "../core/derive";
import type { Device, PppoeClient } from "../model";
import { ServicesChecks } from "./services";

type Report = (message: string) => void;
type Delegation = NonNullable<PppoeClient["prefix_delegation"]>;

export class PppoeClientChecks {
    private static readonly INTERFACE_ID_BITS = 64n;

    static check(device: Device, report: Report): void {
        const delegatedTo = new Map<string, string>();

        for (const [name, client] of Object.entries(device.interfaces?.pppoe_client ?? {})) {
            if (!client) continue;
            const where = `interfaces.pppoe_client.${name}`;

            if (!client.user.trim()) report(`${where}.user is empty. Write the user name that the provider gave you.`);
            PppoeClientChecks.carrier(device, where, client.interface, report);
            PppoeClientChecks.routes(device, name, client.vrf, report);

            const { mtu } = client;
            if (mtu !== undefined && (!Number.isInteger(mtu) || mtu < ServicesChecks.MIN_MTU || mtu > ServicesChecks.PPPOE_MTU))
                report(
                    `${where}.mtu ${mtu} is not an integer from ${ServicesChecks.MIN_MTU} to ${ServicesChecks.PPPOE_MTU}, which is the maximum of RFC 2516.`
                );

            const delegation = client.prefix_delegation;
            if (!delegation) continue;
            const at = `${where}.prefix_delegation.interfaces`;
            const lans = Object.entries(delegation.interfaces);
            if (!lans.length) report(`${at} is empty. Write the interfaces that get a /64 of the prefix, such as { home: "::1" }.`);
            PppoeClientChecks.request(`${where}.prefix_delegation`, delegation, lans.length, report);

            for (const [lan, address] of lans) {
                if (lan === name || lan === client.interface)
                    report(`${at}.${lan} is the connection to the provider. Give the prefix to an interface that connects to your hosts.`);
                else if (device.interfaces?.ethernet?.[lan]?.in_lag)
                    report(`${at}.${lan} is in LAG ${device.interfaces.ethernet[lan]?.in_lag}. Give the prefix to the LAG.`);
                else if (PppoeClientChecks.isSwitched(device, lan))
                    report(`${at}.${lan} has VLANs, thus it cannot have an address. Give the prefix to the VLAN interface of its VLAN.`);
                else if (Derive.settings(device, lan)?.vrf !== client.vrf)
                    report(
                        `${at}.${lan} is in ${Derive.settings(device, lan)?.vrf ?? "the main routing table"}, but the session and its routes are in ${client.vrf ?? "the main routing table"}. Put the interface and the client in the same VRF.`
                    );
                const other = delegatedTo.get(lan);
                if (other) report(`${at}.${lan} also gets a prefix from interfaces.pppoe_client.${other}. Remove it from one of the two.`);
                delegatedTo.set(lan, name);

                if (address === undefined || !PppoeClientChecks.isInterfaceId(address))
                    report(
                        `${at}.${lan}: '${address}' is not the last 64 bits of an address. Write only these bits, such as ::1. The first 64 bits come from the prefix.`
                    );
            }
        }
    }

    private static request(at: string, delegation: Delegation, interfaces: number, report: Report): void {
        const { prefix, prefix_length } = delegation;
        PppoeClientChecks.hint(`${at}.prefix_length`, prefix_length, interfaces, report);
        if (prefix === undefined) return;

        if (prefix_length !== undefined)
            report(`${at} has prefix and prefix_length. Remove prefix_length, because prefix contains its length.`);
        if (!Address.isCidr(prefix) || Address.family(prefix) !== "ipv6") {
            report(`${at}.prefix '${prefix}' is not an IPv6 prefix with its length, such as 2001:db8:100:a500::/56.`);
            return;
        }
        if (Address.prefixOf(prefix) !== Address.canonical(prefix))
            report(`${at}.prefix ${prefix} has bits after its length. Write ${Address.prefixOf(prefix)}.`);
        PppoeClientChecks.hint(`${at}.prefix`, Address.split(prefix).len, interfaces, report, prefix);
    }

    private static hint(where: string, length: number | undefined, interfaces: number, report: Report, prefix?: string): void {
        if (length === undefined) return;
        const most = Number(PppoeClientChecks.INTERFACE_ID_BITS) - Math.ceil(Math.log2(Math.max(interfaces, 1)));
        if (Number.isInteger(length) && length >= 1 && length <= most) return;

        const why = "The prefix must contain a /64 for each interface.";
        report(
            prefix
                ? `${where} ${prefix} is a /${length}. Write a prefix from /1 to /${most}. ${why}`
                : `${where} ${length} is not an integer from 1 to ${most}. ${why}`
        );
    }

    private static carrier(device: Device, where: string, carrier: string, report: Report): void {
        const port = device.interfaces?.ethernet?.[carrier];
        if (port?.in_lag) report(`${where}.interface ${carrier} is in LAG ${port.in_lag}. Write the LAG, not the port.`);
        else if (PppoeClientChecks.isSwitched(device, carrier))
            report(
                `${where}.interface ${carrier} has VLANs, thus the client cannot run on it. Write a port without VLANs, or a VLAN interface of the VLAN that connects to the provider.`
            );
    }

    private static routes(device: Device, name: string, vrf: string | undefined, report: Report): void {
        for (const route of device.routing?.static_routes ?? []) {
            if (route.interface !== name || route.vrf === vrf) continue;
            const where = `routing.static_routes ${route.prefix}`;
            report(
                vrf
                    ? `${where} uses interfaces.pppoe_client.${name}, which is in VRF ${vrf}. Write vrf: "${vrf}" on the route.`
                    : `${where} is in VRF ${route.vrf}, but interfaces.pppoe_client.${name} is in the main routing table. Write vrf: "${route.vrf}" on the client, or remove vrf from the route.`
            );
        }
    }

    private static isSwitched(device: Device, name: string): boolean {
        const holder = device.interfaces?.ethernet?.[name] ?? device.interfaces?.lag?.[name];
        return Boolean(holder?.access_vlan || holder?.trunk_vlans || holder?.qinq_vlan);
    }

    private static isInterfaceId(address: string): boolean {
        if (!Address.isValid(address) || Address.family(address) !== "ipv6" || address.includes("/")) return false;
        const value = Address.toNumber(address);
        return value !== null && value > 0n && value >> PppoeClientChecks.INTERFACE_ID_BITS === 0n;
    }
}
