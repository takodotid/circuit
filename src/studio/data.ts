import { basename } from "node:path";
import { Checks } from "../checks";
import { speedsOf, spell } from "../config/models";
import { Address } from "../core/address";
import { AddressSpace } from "../core/address-space";
import type { OwnedPrefixes } from "../core/address-space";
import { Secrets } from "../core/secrets";
import { Topology } from "../core/topology";
import type { Device, Finding } from "../model";
import { Platforms } from "../platforms";
import { Catalog } from "../core/catalog";
import { Derive } from "../core/derive";
import { ProjectError, Project } from "../project";
import type { ProjectRead } from "../project";
import type { AddressRow, Cable, Session, StudioData, StudioError } from "./types";

export class StudioDataReader {
    static async gather(root: string): Promise<StudioData | StudioError> {
        let read: ProjectRead;
        try {
            read = await Project.read(root);
        } catch (error) {
            if (error instanceof ProjectError) return { error: error.lines.join("\n") };
            return { error: (error as Error).message };
        }

        return StudioDataReader.build(basename(root), read);
    }

    private static attempt<T>(work: () => T, otherwise: (error: Error) => T): T {
        try {
            return work();
        } catch (error) {
            return otherwise(error as Error);
        }
    }

    static build(project: string, read: ProjectRead): StudioData {
        const devices = read.networks.flatMap((network) => Object.values(network.devices));
        const findings: Finding[] = [
            ...read.warnings.map((warning) => ({ level: "warning" as const, ...warning })),
            ...read.networks.flatMap((network) =>
                Checks.run(Object.values(network.devices), network.settings.checks, { experimental: "show" })
            ),
        ];

        return {
            project,
            networks: read.networks.map((network) => ({
                name: network.name,
                ...(network.asn !== undefined ? { asn: network.asn } : {}),
                sites: network.settings.sites ?? {},
                devices: Object.keys(network.devices),
                secretsFile: Project.secretsFile(network),
                secrets: [...Secrets.referencesIn([network.devices, network.settings.integrations])]
                    .filter((name) => !name.startsWith("file:"))
                    .sort(),
            })),
            devices,
            files: Object.fromEntries(read.networks.flatMap((network) => Object.entries(network.files))),
            ports: Object.fromEntries(
                devices.map((device) => [
                    device.name,
                    StudioDataReader.attempt(
                        () => Catalog.devicePorts(device),
                        () => []
                    ),
                ])
            ),
            portNamesOnDevice: Object.fromEntries(
                devices.map((device) => [
                    device.name,
                    Object.fromEntries(
                        StudioDataReader.attempt(
                            () => Catalog.devicePorts(device),
                            () => []
                        ).map((port) => [port, spell(device.platform, device.model, port)])
                    ),
                ])
            ),
            portSpeeds: Object.fromEntries(
                devices.map((device) => [
                    device.name,
                    Object.fromEntries(
                        StudioDataReader.attempt(
                            () => Catalog.devicePorts(device),
                            () => []
                        ).map((port) => [port, speedsOf(device.platform, device.model, port)])
                    ),
                ])
            ),
            rendered: Object.fromEntries(
                devices.map((device) => [
                    device.name,
                    StudioDataReader.attempt(
                        () =>
                            Platforms.find(device.platform)?.render(device) ??
                            `Circuit cannot render this device. There is no platform ${device.platform}.`,
                        (error) => `Circuit cannot render this device: ${error.message}`
                    ),
                ])
            ),
            findings,
            graph: Topology.of(devices),
            addresses: StudioDataReader.addressesOf(devices),
            addressSpace: AddressSpace.report(devices, StudioDataReader.ownedOf(read)),
            sessions: StudioDataReader.sessionsOf(devices),
            cables: StudioDataReader.cablesOf(devices),
            secrets: [...Secrets.referencesIn(read.networks.map((network) => [network.devices, network.settings.integrations]))]
                .filter((name) => !name.startsWith("file:"))
                .sort(),
        };
    }

    private static ownedOf(read: ProjectRead): OwnedPrefixes {
        const owned: Record<string, Record<string, string>> = {};

        for (const network of read.networks) {
            const prefixes = (network.settings.prefixes ?? {}) as Record<string, Record<string, string>>;
            const named = (group: string) => (read.networks.length > 1 ? `${network.name}.${group}` : group);
            for (const [group, members] of Object.entries(prefixes)) owned[named(group)] = { ...members };
        }

        return owned;
    }

    private static addressesOf(devices: readonly Device[]): AddressRow[] {
        return Topology.holders(devices).map((holder) => ({
            device: holder.device.name,
            holder: holder.name,
            address: holder.address,
            prefix: Address.prefixOf(holder.address),
            family: Address.family(holder.address),
            ...(holder.peer ? { peer: holder.peer } : {}),
            ...(holder.vrf ? { vrf: holder.vrf } : {}),
        }));
    }

    private static sessionsOf(devices: readonly Device[]): Session[] {
        const owners = Topology.owners(Topology.holders(devices));
        const all = Topology.sessionsOf(devices);
        const ownerOf = (address: string) => owners.get(Topology.keyOf(address) ?? "")?.device;

        return all.map(({ device, ownAs: _ownAs, ...session }) => {
            const base: Session = {
                device: device.name,
                name: session.name,
                address: session.address,
                ...(session.group ? { group: session.group } : {}),
                ...(session.remoteAs !== undefined ? { remoteAs: session.remoteAs } : {}),
                ...(session.role ? { role: session.role } : {}),
                ...(session.import ? { import: session.import } : {}),
                ...(session.export ? { export: session.export } : {}),
                ...(session.description ? { description: session.description } : {}),
            };
            const far = ownerOf(session.address);

            if (far && far !== device) {
                const hasSessionBack = all.some(
                    (other) =>
                        other.device === far &&
                        ownerOf(other.address) === device &&
                        Address.family(other.address) === Address.family(session.address)
                );
                return { ...base, far: far.name, ...(hasSessionBack ? {} : { oneSided: true as const }) };
            }

            return { ...base, ...(session.remoteAs ? { far: `AS${session.remoteAs}` } : {}) };
        });
    }

    private static cablesOf(devices: readonly Device[]): Cable[] {
        const byName = new Map(devices.map((device) => [device.name, device]));
        const drawn = new Set<string>();
        const cables: Cable[] = [];

        for (const device of devices) {
            for (const [portName, port] of Derive.ports(device)) {
                const settings = {
                    device: device.name,
                    port: portName,
                    ...(port.in_lag ? { lag: port.in_lag } : {}),
                    ...(port.description ? { description: port.description } : {}),
                    vlans: Topology.carriedBy(device, Topology.carrierOf(device, port)).map((vlan) => `${vlan.name} (${vlan.id})`),
                };
                if (port.link?.outside) cables.push({ ...settings, farDevice: port.link.outside });

                const link = Derive.cable(port);
                if (!link) continue;

                const here = `${device.name} ${portName}`;
                const there = `${link.device} ${link.port}`;
                if (drawn.has(`${there}|${here}`)) continue;
                drawn.add(`${here}|${there}`);

                const farPort = byName.get(link.device)?.interfaces?.ethernet?.[link.port];
                const linksBack = farPort?.link?.device === device.name && farPort.link.port === portName;

                cables.push({
                    ...settings,
                    farDevice: link.device,
                    farPort: link.port,
                    ...(farPort?.in_lag ? { farLag: farPort.in_lag } : {}),
                    ...(link.through ? { through: link.through } : {}),
                    ...(linksBack ? {} : { oneSided: true as const }),
                });
            }
        }

        return cables;
    }
}
