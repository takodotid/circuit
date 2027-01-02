import { Catalog } from "./catalog";
import { Derive } from "./derive";
import type { Device, Finding } from "../model";

export type Neighbor = {
    port: string;
    system: string;
    remote_port: string;
};

export class Cabling {
    static runsAnywhere(device: Device): boolean {
        return Boolean(device.switching?.lldp) || Object.values(device.interfaces?.ethernet ?? {}).some((port) => port?.lldp === true);
    }

    static runsOn(device: Device, port: string): boolean {
        const own = device.interfaces?.ethernet?.[port]?.lldp;
        if (own !== undefined) return own;

        const lldp = device.switching?.lldp;
        return lldp === true || (typeof lldp === "object" && (lldp.interfaces as readonly string[]).includes(port));
    }

    static compare(devices: readonly Device[], neighbors: ReadonlyMap<string, readonly Neighbor[]>): Finding[] {
        const findings: Finding[] = [];

        for (const device of devices) {
            const seen = neighbors.get(device.name);
            if (!seen) continue;

            const warn = (message: string) => findings.push({ level: "warning", device: device.name, message });
            const linked = Object.entries(device.interfaces?.ethernet ?? {}).filter(([, port]) => port?.link);
            const ports = new Set([...linked.map(([name]) => name), ...seen.map((neighbor) => neighbor.port)]);

            for (const port of ports) {
                if (!Cabling.runsOn(device, port)) continue;

                const here = seen.filter((neighbor) => neighbor.port === port);
                const link = Derive.cable(device.interfaces?.ethernet?.[port]);

                if (!link) {
                    const outside = device.interfaces?.ethernet?.[port]?.link?.outside;
                    const problem = outside ? `link gives ${outside}, outside the project. Correct` : "the port has no link. Write";
                    for (const far of Cabling.ours(devices, here))
                        warn(`port ${port}: LLDP finds ${far.name} ${far.port}, but ${problem} link on the port.`);
                    continue;
                }

                if (link.through) continue;

                const far = devices.find((candidate) => candidate.name === link.device);
                if (!far || !Cabling.runsOn(far, link.port)) continue;

                const named = `${link.device} ${link.port}`;

                if (!here.length) {
                    warn(
                        `port ${port}: link gives ${named}, but LLDP finds no device. Make sure that the cable is connected and that the port is up.`
                    );
                } else if (
                    !here.some(
                        (neighbor) => Cabling.isDevice(neighbor.system, far.name) && Cabling.isPort(far, link.port, neighbor.remote_port)
                    )
                ) {
                    const what = here.map((neighbor) => `${neighbor.system} ${neighbor.remote_port}`).join(" and ");
                    warn(`port ${port}: LLDP finds ${what}, but link gives ${named}. Correct the cable or the link.`);
                }
            }
        }

        return findings;
    }

    private static ours(devices: readonly Device[], neighbors: readonly Neighbor[]): { name: string; port: string }[] {
        return neighbors.flatMap((neighbor) => {
            const far = Cabling.deviceOf(devices, neighbor.system);
            if (!far) return [];

            const port = Cabling.portOf(far, neighbor.remote_port);
            return Cabling.runsOn(far, port) ? [{ name: far.name, port }] : [];
        });
    }

    private static isDevice(system: string, name: string): boolean {
        return system === name || system.startsWith(`${name}.`);
    }

    private static deviceOf(devices: readonly Device[], system: string): Device | undefined {
        return devices.find((device) => Cabling.isDevice(system, device.name));
    }

    private static isPort(device: Device, port: string, reported: string): boolean {
        const tidy = (text: string) => text.replace(/\s+/g, "").toLowerCase();
        if (tidy(reported) === tidy(port)) return true;

        try {
            return tidy(Catalog.spell(device.platform, device.model, port)) === tidy(reported);
        } catch {
            return false;
        }
    }

    private static portOf(device: Device, reported: string): string {
        let ports: string[] = [];

        try {
            ports = Catalog.devicePorts(device);
        } catch {
            return reported;
        }

        return ports.find((port) => Cabling.isPort(device, port, reported)) ?? reported;
    }
}
