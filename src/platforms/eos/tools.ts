// What Circuit reads from an EOS switch for `circuit bgp` and the checks after an apply. Every command is a `show`, except the `clear` that opens a session closed on its prefix limit. The LLDP neighbors wait for a switch with a neighbor to prove their form.

import { Address } from "../../core/address";
import type { Device, Neighbor as BgpNeighbor } from "../../model";
import type { BgpLogLine, BgpSession, ReadSession } from "../platform";

/** One peer of `show ip bgp summary vrf all | json`, or its IPv6 twin, as the switch prints it. */
type SummaryPeer = {
    peerState?: string;
    /** Why a session in `Idle` is idle, as the CLI prints it in brackets: `Idle(MaxPath)`. */
    peerStateIdleReason?: string;
    prefixReceived?: number;
    /** When the session last changed state, in seconds since the epoch. */
    upDownTime?: number;
};

type SummaryAnswer = { vrfs?: Record<string, { peers?: Record<string, SummaryPeer> }> };

type VersionAnswer = { bootupTimestamp?: number; uptime?: number };

/** A peer in a VRF, from the summary. */
type Peer = {
    vrf: string;
    address: string;
    state: string;
    idleReason?: string;
    received: number;
    since: number;
};

/** A BGP line of the log, with its time on the switch's clock read as UTC, so two lines compare. */
type LogLine = { at: string; time: number; message: string };

export class EosTools {
    private static readonly VERSION = "show version | json";
    private static readonly CLOCK = "show clock";

    /** The summary of each family's sessions. In EOS the IPv4 summary holds the sessions over IPv4, and the IPv6 one those over IPv6. */
    private static readonly SUMMARY = { ipv4: "show ip bgp summary vrf all | json", ipv6: "show ipv6 bgp summary vrf all | json" } as const;

    /** Every BGP line the log still holds, to find when a session closed on its limit. */
    private static readonly BGP_LOG = "show logging | include BGP-";

    private static readonly DEFAULT_VRF = "default";
    private static readonly ESTABLISHED = "Established";

    /** What `Idle(...)` says of a session closed on its route limit: `MaxPath` in Arista's troubleshooting article, `PfxRcd` in the manual's `show ip bgp summary` page. */
    private static readonly LIMIT_REASONS: readonly string[] = ["MaxPath", "PfxRcd"];

    /** The log line of a session closed on its limit: it gives the limit, and `warning-only` has no such line. */
    private static readonly LIMIT_LINE =
        /^%BGP-\S+: Peer (\S+) \(AS \S+\) has exceeded its configured maximum total number of routes \((\d+)\); Put into idle state/;

    /** A BGP line of the log: `Dec 20 01:54:31 lab-7060 Rib: %BGP-5-CONVERGED: ...`. The log has no year, and the process may carry a VRF and a number. */
    private static readonly LOG_LINE = /^([A-Z][a-z]{2})\s+(\d{1,2}) (\d\d):(\d\d):(\d\d) \S+ [^\s:]+: (%BGP-.*)$/;

    /** `show clock`: `Sun Dec 20 02:22:10 2026`. */
    private static readonly CLOCK_LINE = /\b([A-Z][a-z]{2})\s+(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})\b/;

    private static readonly MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

    private static readonly TIMEOUT_MS = 30_000;
    private static readonly SECOND_MS = 1000;
    private static readonly MINUTE_SECONDS = 60;
    private static readonly HOUR_SECONDS = 3600;
    private static readonly DAY_SECONDS = 86_400;

    /** How much of an answer an error quotes. */
    private static readonly QUOTE_CHARS = 300;

    /**
     * Each configured neighbor in its order, matched to its peer by address in its VRF. A session in `Idle` on its route limit says so, with the limit and the time from the log.
     */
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
            // The CLI takes a session's VRF after its address: `clear ip bgp <remote>` opens it.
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

    /** The BGP lines of the last `minutes`, by the switch's own clock. */
    static async bgpLog(session: ReadSession, minutes: number): Promise<BgpLogLine[]> {
        const now = await EosTools.clock(session);
        const log = await session.run(`show logging last ${minutes} minutes`, EosTools.TIMEOUT_MS);

        return EosTools.lines(log, now).map(({ at, message }) => ({ at, message }));
    }

    /** Opens again the sessions that are still closed on their limit, each with `clear ip bgp`, which takes both families. A session that is not closed on its limit now is left alone. */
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
            if (refused) throw new Error(`could not clear ${bgp.neighbor}: ${refused[0].slice(0, EosTools.QUOTE_CHARS)}`);
        }
    }

    /** The peers of every VRF, in the summaries of the families the addresses are in. */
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

    /** The VRF a neighbor is in: its own, or its group's, or the main table's. */
    private static vrfOf(device: Device, neighbor: BgpNeighbor): string {
        const group = neighbor.neighbor_group ? device.routing?.bgp?.neighbor_groups?.[neighbor.neighbor_group] : undefined;
        return neighbor.vrf ?? group?.vrf ?? EosTools.DEFAULT_VRF;
    }

    /** Each time the log says a session closed on its limit, oldest first. */
    private static async limitEvents(session: ReadSession): Promise<{ address: string; max: number; at: string; time: number }[]> {
        const now = await EosTools.clock(session);
        const log = await session.run(EosTools.BGP_LOG, EosTools.TIMEOUT_MS);

        return EosTools.lines(log, now).flatMap(({ at, time, message }) => {
            const [, address, max] = EosTools.LIMIT_LINE.exec(message) ?? [];
            return address && max ? [{ address: Address.canonical(address), max: Number(max), at, time }] : [];
        });
    }

    /** The BGP lines in a log, oldest first as the switch prints them, with `now` placing each in a year. A line from a date ahead of `now` is from last year. */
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

    /** The switch's clock from `show clock`, which prints the local time, read as UTC. */
    private static async clock(session: ReadSession): Promise<number> {
        const answer = await session.run(EosTools.CLOCK, EosTools.TIMEOUT_MS);
        const [, month, day, hour, minute, second, year] = EosTools.CLOCK_LINE.exec(answer) ?? [];
        const index = EosTools.MONTHS.findIndex((name) => name === month);
        if (index === -1) throw new Error(`could not read the device's clock: ${answer.trim().slice(0, EosTools.QUOTE_CHARS)}`);

        return Date.UTC(Number(year), index, Number(day), Number(hour), Number(minute), Number(second));
    }

    /** The switch's time as the epoch in seconds, the same clock `upDownTime` is on: its boot time and its uptime. */
    private static async epoch(session: ReadSession): Promise<number> {
        const answer = EosTools.json<VersionAnswer>(await session.run(EosTools.VERSION, EosTools.TIMEOUT_MS), EosTools.VERSION);
        return (answer.bootupTimestamp ?? 0) + (answer.uptime ?? 0);
    }

    /** Seconds as the CLI shows an uptime: `00:26:35`, and `3d04h` from a day on. */
    private static elapsed(seconds: number): string {
        const whole = Math.max(0, Math.floor(seconds));
        const pad = (value: number) => String(value).padStart(2, "0");
        const days = Math.floor(whole / EosTools.DAY_SECONDS);
        const hours = Math.floor((whole % EosTools.DAY_SECONDS) / EosTools.HOUR_SECONDS);
        if (days) return `${days}d${pad(hours)}h`;

        const minutes = Math.floor((whole % EosTools.HOUR_SECONDS) / EosTools.MINUTE_SECONDS);
        return `${pad(hours)}:${pad(minutes)}:${pad(whole % EosTools.MINUTE_SECONDS)}`;
    }

    /** The JSON in an answer, with anything printed around it left out. The switch says `errors` for a command it can't run as JSON. */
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
