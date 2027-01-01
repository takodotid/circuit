import type { AnyDevice, RenderTools } from "circuit";

const FAMILIES = literal(["ipv4", "ipv6"]);

type Neighbor = NonNullable<NonNullable<NonNullable<AnyDevice["routing"]>["bgp"]>["neighbors"]>[string];

const session = ({ address, remote_as, description, password }: Neighbor, secretText: RenderTools["secretText"]) => [
    ` neighbor ${address} remote-as ${remote_as}`,
    ...(description ? [` neighbor ${address} description ${description}`] : []),
    ...(password ? [` neighbor ${address} password ${secretText(password)}`] : []),
];

const routes = ({ address, import_policy, export_policy, max_prefixes }: Neighbor, isClient: boolean) => [
    `  neighbor ${address} activate`,
    ...(isClient ? [`  neighbor ${address} route-server-client`, `  neighbor ${address} attribute-unchanged next-hop`] : []),
    ...(import_policy ? [`  neighbor ${address} route-map ${import_policy} in`] : []),
    ...(export_policy ? [`  neighbor ${address} route-map ${export_policy} out`] : []),
    ...(typeof max_prefixes === "number" ? [`  neighbor ${address} maximum-prefix ${max_prefixes}`] : []),
];

export function bgp(device: AnyDevice, clients: readonly string[], secretText: RenderTools["secretText"]): string[] {
    const settings = device.routing?.bgp;
    if (!settings) return [];

    const neighbors = Object.entries(settings.neighbors ?? {});
    const families = FAMILIES.flatMap((family) => {
        const members = neighbors.filter(([, { address }]) => address.includes(":") === (family === "ipv6"));
        if (!members.length) return [];

        const inside = members.flatMap(([name, neighbor]) => routes(neighbor, clients.includes(name)));
        return [` address-family ${family} unicast`, ...inside, " exit-address-family"];
    });

    return [
        `router bgp ${settings.asn}`,
        ...(device.routing?.router_id ? [` bgp router-id ${device.routing.router_id}`] : []),
        " no bgp default ipv4-unicast",
        ...neighbors.flatMap(([, neighbor]) => session(neighbor, secretText)),
        ...families,
        "exit",
    ];
}
