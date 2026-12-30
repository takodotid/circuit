import type { Check } from "circuit";

export const importsFiltered: Check = (network) =>
    network.devices.flatMap((device) =>
        Object.entries(device.routing?.bgp?.neighbors ?? {})
            .filter(([, neighbor]) => !neighbor.import_policy)
            .map(([name]) => ({
                device: device.name,
                path: `routing.bgp.neighbors.${name}`,
                message: "has no import_policy, thus the router accepts no route from it. Write an import_policy.",
            }))
    );
