import type { Check } from "circuit";

export const membersDescribed: Check = (network) =>
    network.devices.flatMap((device) =>
        Object.entries(device.interfaces?.ethernet ?? {})
            .filter(([, port]) => port?.access_vlan === "peering" && !port.description)
            .map(([name]) => ({
                device: device.name,
                path: `interfaces.ethernet.${name}`,
                message: "is on the peering LAN, but has no name of a member. Write a description.",
            }))
    );
