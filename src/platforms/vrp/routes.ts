import { Address } from "../../core/address";
import type { Device } from "../../model";
import type { Group } from "../line-diff";
import type { Step } from "../platform";
import { VrpRender } from "./render";

export class VrpRoutes {
    private static readonly THROUGH_INTERFACE =
        /^ip(?:v6)? route-static (?:vpn-instance \S+ )?\S+ \S+ (?:Vlanif|LoopBack|Tunnel|Eth-Trunk|\d+GE)\S+/;

    static unsupported(device: Device): string[] {
        const found: string[] = [];
        const routes = device.routing?.static_routes ?? [];

        for (const route of routes) {
            if (!route.bfd) continue;

            const where = `routing.static_routes ${route.prefix} bfd`;
            const nextHop = route.next_hop && Address.host(route.next_hop);
            if (route.vrf) found.push(`${where} in a VRF: This is not tested on a switch. Remove bfd.`);
            else if (route.interface) found.push(`${where} with interface: This is not tested on a switch. Remove one of the two.`);
            else if (!nextHop || Address.family(nextHop) !== "ipv4")
                found.push(`${where}: On the switch, a route with BFD must have an IPv4 next hop. Write an IPv4 next_hop, or remove bfd.`);
            else if (!VrpRender.localAddressTo(device, nextHop))
                found.push(
                    `${where}: The device has no address on the network of ${nextHop}. Write a next hop on a network of the device, or remove bfd.`
                );
        }

        for (const [index, route] of routes.entries()) {
            if (route.description && Address.family(Address.split(route.prefix).addr) === "ipv6")
                found.push(
                    `routing.static_routes[${index}].description: Circuit writes this on VRP only for an IPv4 route. Remove description.`
                );
        }

        return found;
    }

    static throughInterfaces(top: Group | undefined): { add: string[]; remove: string[] } {
        if (!top) return { add: [], remove: [] };

        const through = (line: string) => VrpRoutes.THROUGH_INTERFACE.test(line);
        const taken = { add: top.add.filter(through), remove: top.remove.filter(through) };
        top.add = top.add.filter((line) => !through(line));
        top.remove = top.remove.filter((line) => !through(line));
        return taken;
    }

    static place(
        planned: Step[],
        through: { add: string[]; remove: string[] },
        undo: (line: string) => string,
        title = "Static routes through interfaces"
    ): void {
        if (through.remove.length)
            planned.unshift({
                title: `${title}, removed`,
                show: through.remove.map((line) => `- ${line}`),
                send: through.remove.map((line) => undo(line)),
            });

        if (!through.add.length) return;

        const interfaces = planned.findLastIndex((step) => step.title.startsWith("interface "));
        const after = interfaces === -1 ? planned.findIndex((step) => step.title === "(top level)") : interfaces;
        const show = through.add.map((line) => `+ ${line}`);
        planned.splice(after + 1, 0, { title, show, send: through.add });
    }
}
