import { setTimeout as sleep } from "node:timers/promises";
import type { BgpSession } from "./platform";

export type WaitLimits = { seconds: number; every: number };

export class BgpWait {
    static readonly COMMAND: WaitLimits = { seconds: 600, every: 15 };

    static readonly AFTER_APPLY: WaitLimits = { seconds: 180, every: 10 };

    static readonly BURST_MINUTES = 5;

    static readonly SECOND_MS = 1000;
    private static readonly MINUTE_MS = 60_000;

    static async until<T>(
        read: () => Promise<T>,
        enough: (value: T) => boolean,
        limits: WaitLimits,
        waiting: (value: T) => void = () => {}
    ): Promise<T> {
        const deadline = Date.now() + limits.seconds * BgpWait.SECOND_MS;
        let value = await read();

        while (!enough(value) && Date.now() < deadline) {
            waiting(value);
            await sleep(Math.min(limits.every * BgpWait.SECOND_MS, Math.max(0, deadline - Date.now())));
            value = await read();
        }

        return value;
    }

    static upCount(sessions: readonly BgpSession[]): number {
        return sessions.filter((session) => session.established).length;
    }

    static limitBursts(sessions: readonly BgpSession[]): BgpSession[][] {
        const closed = sessions
            .filter((session) => session.limit?.stoppedAt !== undefined && !Number.isNaN(session.limit.stoppedAt))
            .sort((a, b) => a.limit!.stoppedAt! - b.limit!.stoppedAt!);

        const bursts: BgpSession[][] = [];
        for (const session of closed) {
            const last = bursts.at(-1);
            const previous = last?.at(-1);
            if (last && previous && session.limit!.stoppedAt! - previous.limit!.stoppedAt! <= BgpWait.BURST_MINUTES * BgpWait.MINUTE_MS)
                last.push(session);
            else bursts.push([session]);
        }

        return bursts.filter((burst) => burst.length > 1);
    }
}
