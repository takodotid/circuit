import { Address } from "../../core/address";
import type { Device, Neighbor as BgpNeighbor } from "../../model";
import type { BgpLogLine, BgpSession, ReadSession } from "../platform";

type SummaryPeer = {
    peerState?: string;
    peerStateIdleReason?: string;
    prefixReceived?: number;
    upDownTime?: number;
};

type SummaryAnswer = { vrfs?: Record<string, { peers?: Record<string, SummaryPeer> }> };

type VersionAnswer = { bootupTimestamp?: number; uptime?: number };

type Peer = {
    vrf: string;
    address: string;
    state: string;
    idleReason?: string;
    received: number;
    since: number;
};

type LogLine = { at: string; time: number; message: string };

export class EosTools {
    private static readonly VERSION = "show version | json";
    private static readonly CLOCK = "show clock";

    private static readonly SUMMARY = { ipv4: "show ip bgp summary vrf all | json", ipv6: "show ipv6 bgp summary vrf all | json" } as const;

    private static readonly BGP_LOG = "show logging | include BGP-";

    private static readonly DEFAULT_VRF = "default";
    private static readonly ESTABLISHED = "Established";

    private static readonly LIMIT_REASONS: readonly string[] = ["MaxPath", "PfxRcd"];

    private static readonly LIMIT_LINE =
        /^%BGP-\S+: Peer (\S+) \(AS \S+\) has exceeded its configured maximum total number of routes \((\d+)\); Put into idle state/;

    private static readonly LOG_LINE = /^([A-Z][a-z]{2})\s+(\d{1,2}) (\d\d):(\d\d):(\d\d) \S+ [^\s:]+: (%BGP-.*)$/;

    private static readonly CLOCK_LINE = /\b([A-Z][a-z]{2})\s+(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})\b/;

    private static readonly MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

    private static readonly TIMEOUT_MS = 30_000;
    private static readonly SECOND_MS = 1000;
    private static readonly MINUTE_SECONDS = 60;
    private static readonly HOUR_SECONDS = 3600;
    private static readonly DAY_SECONDS = 86_400;

    private static readonly QUOTE_CHARS = 300;

    static async bgpSessions(device: Device, session: ReadSession): Promise<BgpSession[]> {
        const wanted = Object.entries(device.routing?.bgp?.neighbors ?? {}).flatMap(([name, own]) =>
            own ? [{ name, address: Address.canonical(own.address), vrf: EosTools.vrfOf(device, own) }] : []
        );
        const peers = await EosTools.peers(
            session,
            wanted.map(({ address }) => address)
        );
        const found = wanted.map((neighbor) => ({
            ...neighbor,
            peer: peers.find((peer) => peer.vrf === neighbor.vrf && peer.address === neighbor.address),
        }));

        const now = found.some(({ peer }) => peer?.state === EosTools.ESTABLISHED) ? await EosTools.epoch(session) : 0;
        const closed = found.filter(({ peer }) => peer && EosTools.limited(peer));
        const events = closed.length ? await EosTools.limitEvents(session) : [];

        return found.map(({ name, address, vrf, peer }): BgpSession => {
            const remote = vrf === EosTools.DEFAULT_VRF ? address : `${address} vrf ${vrf}`;
            if (!peer) return { neighbor: name, remote: "-", established: false, prefixes: "-", uptime: "no session" };

            if (peer.state === EosTools.ESTABLISHED)
                return {
                    neighbor: name,
                    remote,
                    established: true,
                    prefixes: String(peer.received),
                    uptime: EosTools.elapsed(now - peer.since),
                };

            const limited = EosTools.limited(peer);
            const event = limited ? events.findLast((found) => found.address === address) : undefined;
            const reason = limited ? "limit exceeded" : peer.idleReason ? `${peer.state}(${peer.idleReason})` : peer.state;

            return {
                neighbor: name,
                remote,
                established: false,
                prefixes: "-",
                uptime: "-",
                reason: reason || "not established",
                ...(limited ? { limit: event ? { max: event.max, stopped: event.at, stoppedAt: event.time } : {} } : {}),
            };
        });
    }

    static async bgpLog(session: ReadSession, minutes: number): Promise<BgpLogLine[]> {
        const now = await EosTools.clock(session);
        const log = await session.run(`show logging last ${minutes} minutes`, EosTools.TIMEOUT_MS);

        return EosTools.lines(log, now).map(({ at, message }) => ({ at, message }));
    }

    static async bgpClearLimit(session: ReadSession, sessions: readonly BgpSession[]): Promise<void> {
        const peers = await EosTools.peers(
            session,
            sessions.map(({ remote }) => remote.split(" ")[0]!)
        );

        for (const bgp of sessions) {
            const [address = "", , vrf = EosTools.DEFAULT_VRF] = bgp.remote.split(" ");
            const peer = peers.find((found) => found.vrf === vrf && found.address === address);
            if (!peer || !EosTools.limited(peer)) continue;

            const answer = await session.run(`clear ip bgp ${bgp.remote}`, EosTools.TIMEOUT_MS);
            const refused = /^% .*/m.exec(answer);
            if (refused) throw new Error(`Circuit cannot clear ${bgp.neighbor}: ${refused[0].slice(0, EosTools.QUOTE_CHARS)}`);
        }
    }

    private static async peers(session: ReadSession, addresses: readonly string[]): Promise<Peer[]> {
        const families = new Set(addresses.map((address) => Address.family(address)));
        const peers: Peer[] = [];

        for (const family of families) {
            const command = EosTools.SUMMARY[family];
            const answer = EosTools.json<SummaryAnswer>(await session.run(command, EosTools.TIMEOUT_MS), command);

            for (const [vrf, entry] of Object.entries(answer.vrfs ?? {}))
                for (const [address, peer] of Object.entries(entry.peers ?? {}))
                    peers.push({
                        vrf,
                        address: Address.canonical(address),
                        state: peer.peerState ?? "",
                        ...(peer.peerStateIdleReason ? { idleReason: peer.peerStateIdleReason } : {}),
                        received: peer.prefixReceived ?? 0,
                        since: peer.upDownTime ?? 0,
                    });
        }

        return peers;
    }

    private static limited(peer: Peer): boolean {
        return peer.state === "Idle" && peer.idleReason !== undefined && EosTools.LIMIT_REASONS.includes(peer.idleReason);
    }

    private static vrfOf(device: Device, neighbor: BgpNeighbor): string {
        const group = neighbor.neighbor_group ? device.routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
        return neighbor.vrf ?? group?.vrf ?? EosTools.DEFAULT_VRF;
    }

    private static async limitEvents(session: ReadSession): Promise<{ address: string; max: number; at: string; time: number }[]> {
        const now = await EosTools.clock(session);
        const log = await session.run(EosTools.BGP_LOG, EosTools.TIMEOUT_MS);

        return EosTools.lines(log, now).flatMap(({ at, time, message }) => {
            const [, address, max] = EosTools.LIMIT_LINE.exec(message) ?? [];
            return address && max ? [{ address: Address.canonical(address), max: Number(max), at, time }] : [];
        });
    }

    private static lines(log: string, now: number): LogLine[] {
        const year = new Date(now).getUTCFullYear();

        return log.split(/\r?\n/).flatMap((line) => {
            const [, month, day, hour, minute, second, message] = EosTools.LOG_LINE.exec(line.trim()) ?? [];
            const index = EosTools.MONTHS.findIndex((name) => name === month);
            if (index === -1 || !message) return [];

            const stamp = (of: number) => Date.UTC(of, index, Number(day), Number(hour), Number(minute), Number(second));
            const time = stamp(year) > now + EosTools.DAY_SECONDS * EosTools.SECOND_MS ? stamp(year - 1) : stamp(year);

            return [
                {
                    at: new Date(time)
                        .toISOString()
                        .replace("T", " ")
                        .replace(/\.\d+Z$/, ""),
                    time,
                    message,
                },
            ];
        });
    }

    private static async clock(session: ReadSession): Promise<number> {
        const answer = await session.run(EosTools.CLOCK, EosTools.TIMEOUT_MS);
        const [, month, day, hour, minute, second, year] = EosTools.CLOCK_LINE.exec(answer) ?? [];
        const index = EosTools.MONTHS.findIndex((name) => name === month);
        if (index === -1) throw new Error(`Circuit cannot read the clock of the device: ${answer.trim().slice(0, EosTools.QUOTE_CHARS)}`);

        return Date.UTC(Number(year), index, Number(day), Number(hour), Number(minute), Number(second));
    }

    private static async epoch(session: ReadSession): Promise<number> {
        const answer = EosTools.json<VersionAnswer>(await session.run(EosTools.VERSION, EosTools.TIMEOUT_MS), EosTools.VERSION);
        return (answer.bootupTimestamp ?? 0) + (answer.uptime ?? 0);
    }

    private static elapsed(seconds: number): string {
        const whole = Math.max(0, Math.floor(seconds));
        const pad = (value: number) => String(value).padStart(2, "0");
        const days = Math.floor(whole / EosTools.DAY_SECONDS);
        const hours = Math.floor((whole % EosTools.DAY_SECONDS) / EosTools.HOUR_SECONDS);
        if (days) return `${days}d${pad(hours)}h`;

        const minutes = Math.floor((whole % EosTools.HOUR_SECONDS) / EosTools.MINUTE_SECONDS);
        return `${pad(hours)}:${pad(minutes)}:${pad(whole % EosTools.MINUTE_SECONDS)}`;
    }

    private static json<T>(answer: string, command: string): T {
        const text = answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1);
        let parsed: (T & { errors?: unknown }) | undefined;

        try {
            parsed = JSON.parse(text) as T & { errors?: unknown };
        } catch {
            parsed = undefined;
        }

        if (!parsed || parsed.errors)
            throw new Error(`${command} did not answer with JSON: ${answer.trim().slice(0, EosTools.QUOTE_CHARS)}`);
        return parsed;
    }
}
