import { Address } from "../core/address";
import { Topology } from "../core/topology";
import type { Device, Routed } from "../model";
import type { SyncChange, SyncNetwork, SyncPlan, SyncTarget } from "./sync";

type NetIxLan = {
    id: number;
    net_id: number;
    ixlan_id: number;
    name: string;
    speed: number;
    ipaddr4: string | null;
    ipaddr6: string | null;
    is_rs_peer: boolean;
    operational: boolean;
};

type Wanted = {
    where: string;
    name: string;
    ixlan_id: number;
    speed: number;
    ipaddr4: string | null;
    ipaddr6: string | null;
    is_rs_peer: boolean;
};

type Send = { what: string; id?: number; body: Record<string, unknown> };

export type PeeringDbPlan = SyncPlan & { sends: Send[] };

export class PeeringDb implements SyncTarget<PeeringDbPlan> {
    static readonly API = "https://www.peeringdb.com/api";

    private static readonly TIMEOUT_MS = 30_000;
    private static readonly REASON_CHARS = 300;

    static publishable: (address: string) => boolean = Address.isGlobal;

    readonly name = "PeeringDB";
    readonly heading: string;
    readonly where: string;

    private readonly asn: number;
    private readonly networks: readonly SyncNetwork[];

    constructor(networks: readonly SyncNetwork[]) {
        const [first] = networks;
        if (!first?.integrations.peeringdb) throw new Error("No network has `integrations.peeringdb`.");
        if (first.asn === undefined)
            throw new Error(`${first.name}: \`asn\` in \`circuit.ts\` is necessary for \`integrations.peeringdb\`.`);

        this.asn = first.asn;
        this.networks = networks;
        this.heading = `PeeringDB (AS${this.asn})`;
        this.where = `PeeringDB for AS${this.asn}`;
    }

    async plan(): Promise<PeeringDbPlan> {
        const existing = await PeeringDb.read<NetIxLan>(`netixlan?asn=${this.asn}`);
        const leftAlone: string[] = [];
        const desired = this.wanted(leftAlone);

        const taken = new Set<number>();
        const sends: Send[] = [];
        const changes: SyncChange[] = [];
        let netId = existing[0]?.net_id;

        for (const record of desired) {
            const sameLan = existing.filter((candidate) => candidate.ixlan_id === record.ixlan_id && !taken.has(candidate.id));
            const current =
                sameLan.find(
                    (candidate) =>
                        (record.ipaddr4 !== null && PeeringDb.same(candidate.ipaddr4, record.ipaddr4)) ||
                        (record.ipaddr6 !== null && PeeringDb.same(candidate.ipaddr6, record.ipaddr6))
                ) ?? sameLan[0];
            if (current) taken.add(current.id);

            if (record.ipaddr4 === null && record.ipaddr6 === null) {
                leftAlone.push(
                    `${record.where}: Circuit does not send ${record.name} to PeeringDB, because the interface has no global address.`
                );
                continue;
            }

            const body: Record<string, unknown> = {
                ixlan_id: record.ixlan_id,
                asn: this.asn,
                speed: record.speed,
                ipaddr4: record.ipaddr4,
                ipaddr6: record.ipaddr6,
                is_rs_peer: record.is_rs_peer,
                operational: current?.operational ?? true,
            };

            if (!current) {
                netId ??= (await PeeringDb.read<{ id: number }>(`net?asn=${this.asn}`))[0]?.id;
                if (netId === undefined)
                    throw new Error(`PeeringDB has no network record for AS${this.asn}. First create the record at peeringdb.com.`);

                const what = `${record.name}: ${record.speed} Mbit/s, route server ${record.is_rs_peer ? "yes" : "no"}, ${PeeringDb.addresses(record)}`;
                sends.push({ what, body: { net_id: netId, ...body } });
                changes.push({ sign: "+", what, details: [] });
                continue;
            }

            const details = [
                ...PeeringDb.differs("ipaddr4", current.ipaddr4, record.ipaddr4),
                ...PeeringDb.differs("ipaddr6", current.ipaddr6, record.ipaddr6),
                ...(current.speed !== record.speed ? [`speed: ${current.speed} to ${record.speed} Mbit/s`] : []),
                ...(current.is_rs_peer !== record.is_rs_peer
                    ? [`route server: ${current.is_rs_peer ? "yes" : "no"} to ${record.is_rs_peer ? "yes" : "no"}`]
                    : []),
            ];
            if (!details.length) continue;

            sends.push({ what: record.name, id: current.id, body: { net_id: current.net_id, ...body } });
            changes.push({ sign: "~", what: `${record.name} (${record.where})`, details });
        }

        for (const record of existing.filter((candidate) => !taken.has(candidate.id)))
            leftAlone.push(
                `${record.name} (${PeeringDb.addresses(record)}) is on PeeringDB, but not in the project. If you do not use this exchange, remove the record there manually.`
            );

        return { changes, summary: [], leftAlone, sends };
    }

    async send(plan: PeeringDbPlan): Promise<void> {
        const [first] = this.networks;
        const key = first!.reveal(first!.integrations.peeringdb!.api_key);

        for (const change of plan.sends) {
            const response = await fetch(`${PeeringDb.API}/netixlan${change.id ? `/${change.id}` : ""}`, {
                method: change.id ? "PUT" : "POST",
                headers: { Authorization: `Api-Key ${key}`, "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify(change.body),
                signal: AbortSignal.timeout(PeeringDb.TIMEOUT_MS),
            });

            if (!response.ok) {
                const reason = (await response.text()).slice(0, PeeringDb.REASON_CHARS);
                throw new Error(`${change.what}: PeeringDB sent the status ${response.status}: ${reason}`);
            }
        }
    }

    private static async read<T>(query: string): Promise<T[]> {
        const response = await fetch(`${PeeringDb.API}/${query}`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(PeeringDb.TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`PeeringDB sent the status ${response.status} for ${query}`);

        return ((await response.json()) as { data?: T[] }).data ?? [];
    }

    private wanted(leftAlone: string[]): Wanted[] {
        const records: Wanted[] = [];

        for (const network of this.networks) {
            for (const device of network.devices) {
                for (const [name, settings] of Topology.routedOf(device)) {
                    const exchange = settings.exchange;
                    if (!exchange) continue;

                    const where = `${device.name} ${name}`;
                    if (exchange.peeringdb_ixlan === undefined) {
                        leftAlone.push(
                            `${where}: Circuit does not send ${exchange.name} to PeeringDB, because it has no \`exchange.peeringdb_ixlan\`.`
                        );
                        continue;
                    }

                    const hosts = PeeringDb.addressesOf(settings).map(Address.host);
                    for (const address of hosts.filter((host) => !PeeringDb.publishable(host)))
                        leftAlone.push(`${where}: Circuit does not publish ${address}, because it is not a global address.`);

                    const published = hosts.filter((host) => PeeringDb.publishable(host));
                    records.push({
                        where,
                        name: exchange.name,
                        ixlan_id: exchange.peeringdb_ixlan,
                        speed: exchange.speed,
                        ipaddr4: published.find((address) => Address.family(address) === "ipv4") ?? null,
                        ipaddr6: published.find((address) => Address.family(address) === "ipv6") ?? null,
                        is_rs_peer: PeeringDb.peersWithRouteServer(device, settings),
                    });
                }
            }
        }

        return records;
    }

    private static addressesOf(settings: Routed): string[] {
        return (settings.addresses ?? []).map((entry) => (typeof entry === "string" ? entry : entry.address));
    }

    private static peersWithRouteServer(device: Device, settings: Routed): boolean {
        const bgp = device.routing?.bgp;
        const subnets = PeeringDb.addressesOf(settings).filter(Address.isCidr);

        return Object.values(bgp?.neighbors ?? {}).some((neighbor) => {
            if (!neighbor) return false;
            const group = neighbor.neighbor_group ? bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
            const role = neighbor.role ?? group?.role;
            return role === "rs" && subnets.some((subnet) => Address.contains(Address.prefixOf(subnet), neighbor.address));
        });
    }

    private static same(a: string | null, b: string | null): boolean {
        return (a === null ? null : Address.canonical(a)) === (b === null ? null : Address.canonical(b));
    }

    private static differs(field: string, before: string | null, after: string | null): string[] {
        return PeeringDb.same(before, after) ? [] : [`${field}: ${before ?? "none"} to ${after ?? "none"}`];
    }

    private static addresses(record: { ipaddr4: string | null; ipaddr6: string | null }): string {
        return [record.ipaddr4, record.ipaddr6].filter(Boolean).join(", ") || "no address";
    }
}
