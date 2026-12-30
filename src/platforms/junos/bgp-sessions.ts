import { Address } from "../../core/address";
import type { Device } from "../../model";
import type { BgpSession, ReadSession } from "../platform";
import { JunosBgp } from "./bgp";

type JsonElement = { data?: string } & Record<string, unknown>;

type Peer = {
    address: string;
    group: string;
    instance: string;
    state: string;
    flags: string[];
    elapsed: string;
    ribs: { name: string; received: number }[];
};

export class JunosBgpSessions {
    static readonly NEIGHBORS = "show bgp neighbor | display json | no-more";

    static readonly SUMMARY = "show bgp summary | display json | no-more";

    private static readonly NOT_RUNNING = "BGP is not running";

    private static readonly ESTABLISHED = "Established";

    private static readonly LIMIT_FLAG = "PrefixLimitIdle";

    private static readonly MAIN_INSTANCE = "master";

    private static readonly ROUTING_ENGINE_LINE = /^\{[\w-]+(?::[\w-]+)?\}$/gm;

    private static readonly QUOTE_CHARS = 300;

    static async read(device: Device, session: ReadSession): Promise<BgpSession[]> {
        const peers = JunosBgpSessions.peers(await session.run(JunosBgpSessions.NEIGHBORS));
        const summary = JunosBgpSessions.peers(await session.run(JunosBgpSessions.SUMMARY));

        return Object.entries(device.routing?.bgp?.neighbors ?? {}).map(([name, neighbor]): BgpSession => {
            const instance = JunosBgp.settingsOf(device, neighbor).vrf ?? JunosBgpSessions.MAIN_INSTANCE;
            const address = Address.canonical(neighbor.address);
            const inInstance = peers.filter((peer) => peer.instance === instance);
            const found = inInstance.find((peer) => peer.address === address) ?? inInstance.find((peer) => peer.group === name);

            if (!found) return { neighbor: name, remote: "-", established: false, prefixes: "-", uptime: "no session" };

            const up = found.state === JunosBgpSessions.ESTABLISHED;
            const limited = found.flags.includes(JunosBgpSessions.LIMIT_FLAG);
            const sameAddress = summary.filter((peer) => peer.address === found.address);
            const timed =
                sameAddress.find((peer) => peer.ribs.some((rib) => JunosBgpSessions.instanceOf(rib.name) === instance)) ?? sameAddress[0];
            const received = found.ribs.reduce((sum, rib) => sum + rib.received, 0);

            return {
                neighbor: name,
                remote: found.address,
                established: up,
                prefixes: up && found.ribs.length ? String(received) : "-",
                uptime: up ? timed?.elapsed || "-" : "-",
                ...(up ? {} : { reason: limited ? "limit exceeded" : found.state || "not established" }),
                ...(limited ? { limit: {} } : {}),
            };
        });
    }

    static peers(answer: string): Peer[] {
        const json = JunosBgpSessions.json(answer);
        const [information] = JunosBgpSessions.children(json, "bgp-information");

        if (!information) {
            const [output] = JunosBgpSessions.children(json, "output");
            if (output?.data?.trim() === JunosBgpSessions.NOT_RUNNING) return [];
            throw new Error(`The device did not list its BGP peers: ${answer.slice(0, JunosBgpSessions.QUOTE_CHARS)}`);
        }

        return JunosBgpSessions.children(information, "bgp-peer").map((peer) => ({
            address: Address.canonical(JunosBgpSessions.text(peer, "peer-address").replace(/\+\d+$/, "")),
            group: JunosBgpSessions.text(peer, "peer-group"),
            instance: JunosBgpSessions.text(peer, "peer-cfg-rti") || JunosBgpSessions.MAIN_INSTANCE,
            state: JunosBgpSessions.text(peer, "peer-state"),
            flags: JunosBgpSessions.text(peer, "peer-flags").split(/\s+/).filter(Boolean),
            elapsed: JunosBgpSessions.text(peer, "elapsed-time"),
            ribs: JunosBgpSessions.children(peer, "bgp-rib").map((rib) => ({
                name: JunosBgpSessions.text(rib, "name"),
                received: Number(JunosBgpSessions.text(rib, "received-prefix-count")) || 0,
            })),
        }));
    }

    private static instanceOf(rib: string): string {
        return /^(.+)\.inet6?\.\d+$/.exec(rib)?.[1] ?? JunosBgpSessions.MAIN_INSTANCE;
    }

    private static json(answer: string): JsonElement {
        const text = answer.replace(JunosBgpSessions.ROUTING_ENGINE_LINE, "");
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");

        try {
            if (start === -1 || end < start) throw new Error("The answer has no JSON.");
            return JSON.parse(text.slice(start, end + 1)) as JsonElement;
        } catch {
            throw new Error(`The device did not answer with JSON: ${answer.slice(0, JunosBgpSessions.QUOTE_CHARS)}`);
        }
    }

    private static children(element: JsonElement | undefined, name: string): JsonElement[] {
        const value = element?.[name];
        return Array.isArray(value) ? (value as JsonElement[]) : [];
    }

    private static text(element: JsonElement, name: string): string {
        return (JunosBgpSessions.children(element, name)[0]?.data ?? "").trim();
    }
}
