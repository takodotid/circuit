import { spawn } from "node:child_process";
import { isIPv6 } from "node:net";

export type PathMeasure = { sent: number; times: number[] };

export type PathVerdict = { refuse: boolean; summary: string };

export class PathCheck {
    static readonly PINGS = 20;

    private static readonly RUNS = 4;

    static readonly MAX_LOSS_PERCENT = 5;

    static readonly MAX_AVERAGE_MS = 300;

    private static readonly LIMIT_MS = 15_000;

    private static readonly PERCENT = 100;

    static parse(output: string): number[] {
        const times: number[] = [];

        for (const line of output.split(/\r?\n/)) {
            const found = [...line.matchAll(/[=<]\s*(\d+(?:[.,]\d+)?)\s*ms\b/gi)];
            if (found.length === 1) times.push(Number(found[0]![1]!.replace(",", ".")));
        }

        return times;
    }

    static verdict(host: string, measure: PathMeasure): PathVerdict {
        const received = Math.min(measure.times.length, measure.sent);

        if (!received) return { refuse: false, summary: `${host} does not reply to a ping, thus Circuit did not measure the path to it` };

        const lost = measure.sent - received;
        const lossPercent = Math.round((lost / measure.sent) * PathCheck.PERCENT);
        const average = Math.round(measure.times.reduce((sum, time) => sum + time, 0) / measure.times.length);
        const summary = `${host}: ${lost} of ${measure.sent} pings had no reply (${lossPercent}%), and the average time is ${average} ms`;

        const refuse = lossPercent > PathCheck.MAX_LOSS_PERCENT || average > PathCheck.MAX_AVERAGE_MS;
        return { refuse, summary };
    }

    static async measure(host: string): Promise<PathMeasure | undefined> {
        const count = PathCheck.PINGS / PathCheck.RUNS;
        const outputs = await Promise.all(Array.from({ length: PathCheck.RUNS }, () => PathCheck.ping(host, count)));
        if (outputs.some((output) => output === undefined)) return undefined;

        const times = outputs.flatMap((output) => PathCheck.parse(output!).slice(0, count));
        return { sent: PathCheck.PINGS, times };
    }

    private static ping(host: string, count: number): Promise<string | undefined> {
        const windows = process.platform === "win32";
        const program = !windows && process.platform === "darwin" && isIPv6(host) ? "ping6" : "ping";
        const args = windows ? ["-n", String(count), "-w", "1000", host] : ["-c", String(count), host];

        return new Promise((done) => {
            const child = spawn(program, args, { windowsHide: true });
            let output = "";

            const limit = setTimeout(() => child.kill(), PathCheck.LIMIT_MS);

            child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
            child.on("error", () => {
                clearTimeout(limit);
                done(undefined);
            });
            child.on("close", () => {
                clearTimeout(limit);
                done(output);
            });
        });
    }
}
