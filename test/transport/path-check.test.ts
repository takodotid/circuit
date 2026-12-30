import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PathCheck } from "../../src/transport/path-check";

const windows = [
    "Pinging 192.0.2.1 with 32 bytes of data:",
    "Reply from 192.0.2.1: bytes=32 time=12ms TTL=60",
    "Request timed out.",
    "Reply from 192.0.2.1: bytes=32 time<1ms TTL=60",
    "Reply from 192.0.2.9: Destination host unreachable.",
    "",
    "Ping statistics for 192.0.2.1:",
    "    Packets: Sent = 4, Received = 3, Lost = 1 (25% loss),",
    "Approximate round trip times in milli-seconds:",
    "    Minimum = 0ms, Maximum = 12ms, Average = 6ms",
].join("\r\n");

const windowsIpv6 = [
    "Pinging 2001:db8::1 with 32 bytes of data:",
    "Reply from 2001:db8::1: time=3ms",
    "Reply from 2001:db8::1: time=5ms",
].join("\r\n");

const linux = [
    "PING 192.0.2.1 (192.0.2.1) 56(84) bytes of data.",
    "64 bytes from 192.0.2.1: icmp_seq=1 ttl=60 time=10.4 ms",
    "64 bytes from 192.0.2.1: icmp_seq=2 ttl=60 time=11.6 ms",
    "",
    "--- 192.0.2.1 ping statistics ---",
    "3 packets transmitted, 2 received, 33.3333% packet loss, time 2003ms",
    "rtt min/avg/max/mdev = 10.400/11.000/11.600/0.600 ms",
].join("\n");

test("a reply is a line with one time in milliseconds, not a summary or an unreachable line", () => {
    expect(PathCheck.parse(windows)).toEqual([12, 1]);
    expect(PathCheck.parse(windowsIpv6)).toEqual([3, 5]);
    expect(PathCheck.parse(linux)).toEqual([10.4, 11.6]);
});

const measured = (received: number, ms: number) => ({ sent: 20, times: Array.from({ length: received }, () => ms) });

test("Circuit accepts a fast path that has no reply to one ping of 20", () => {
    expect(PathCheck.verdict("192.0.2.1", measured(20, 12))).toEqual({
        refuse: false,
        summary: "192.0.2.1: 0 of 20 pings had no reply (0%), and the average time is 12 ms",
    });
    expect(PathCheck.verdict("192.0.2.1", measured(19, 12)).refuse).toBe(false);
});

test("Circuit rejects a slow path, and a path with no reply to two pings of 20", () => {
    expect(PathCheck.verdict("192.0.2.1", measured(18, 12))).toEqual({
        refuse: true,
        summary: "192.0.2.1: 2 of 20 pings had no reply (10%), and the average time is 12 ms",
    });
    expect(PathCheck.verdict("192.0.2.1", measured(20, PathCheck.MAX_AVERAGE_MS + 1)).refuse).toBe(true);
});

test("Circuit accepts a device that does not reply to a ping", () => {
    expect(PathCheck.verdict("192.0.2.1", measured(0, 0))).toEqual({
        refuse: false,
        summary: "192.0.2.1 does not reply to a ping, thus Circuit did not measure the path to it",
    });
});

describe.skipIf(process.platform === "win32")("Circuit measures the path with the ping program", () => {
    const folder = mkdtempSync(join(tmpdir(), "circuit-ping-"));
    const path = process.env.PATH;
    const install = (name: string, script: string) => {
        writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
        chmodSync(join(folder, name), 0o755);
    };
    const reply = 'for reply in $(seq 1 "$2"); do echo "64 bytes from $3: icmp_seq=$reply ttl=60 time=10.5 ms"; done';

    beforeAll(() => {
        process.env.PATH = `${folder}${delimiter}${path}`;
    });
    afterAll(() => {
        process.env.PATH = path;
        rmSync(folder, { recursive: true, force: true });
    });

    test("four programs together send 20 pings to an IPv4 or an IPv6 address", async () => {
        install("ping", reply);
        install("ping6", reply);

        for (const host of ["192.0.2.1", "2001:db8::1"]) {
            const measure = await PathCheck.measure(host);
            expect(measure).toEqual({ sent: 20, times: Array.from({ length: 20 }, () => 10.5) });
        }
    });

    test("Circuit stops a ping program that does not end, and uses the replies that it has", async () => {
        const limit = Reflect.get(PathCheck, "LIMIT_MS");
        install("ping", 'echo "64 bytes from $3: icmp_seq=1 ttl=60 time=10.5 ms"; exec sleep 30');
        Object.assign(PathCheck, { LIMIT_MS: 500 });

        try {
            expect(await PathCheck.measure("192.0.2.1")).toEqual({ sent: 20, times: [10.5, 10.5, 10.5, 10.5] });
        } finally {
            Object.assign(PathCheck, { LIMIT_MS: limit });
        }
    });

    test("without a ping program, Circuit has no measure", async () => {
        process.env.PATH = join(folder, "empty");
        try {
            expect(await PathCheck.measure("192.0.2.1")).toBeUndefined();
        } finally {
            process.env.PATH = `${folder}${delimiter}${path}`;
        }
    });
});
