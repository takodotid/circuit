import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import { BgpWait } from "../../src/platforms/bgp-wait";
import type { BgpSession } from "../../src/platforms/platform";
import { circuit, copyOf, removeFolders } from "./terminal";

const routeros = Platforms.get("routeros");
const junos = Platforms.get("junos");
const everySeconds = BgpWait.COMMAND.every;

const up = (neighbor: string): BgpSession => ({
    neighbor,
    remote: "192.0.2.1 AS64501",
    established: true,
    prefixes: "1200",
    uptime: "3d",
});
const down = (neighbor: string, more: Partial<BgpSession> = {}): BgpSession => ({
    ...up(neighbor),
    established: false,
    prefixes: "0",
    uptime: "",
    ...more,
});
const LIMIT = "prefix limit exceeded";
const closed = (neighbor: string, stoppedAt: number) =>
    down(neighbor, { reason: LIMIT, limit: { max: 1000, stopped: "10:00:00", stoppedAt } });

const close = mock(() => {});

function deviceSays(...answers: BgpSession[][]) {
    let reads = 0;
    return spyOn(routeros, "bgpSessions").mockImplementation(async () => answers[Math.min(reads++, answers.length - 1)]!);
}

const bgp = (...args: string[]) => circuit(copyOf("edge-router"), ["bgp", ...args]);

beforeEach(() => {
    close.mockClear();
    for (const platform of [routeros, junos]) spyOn(platform, "session").mockResolvedValue({ run: async () => "", close });
    Object.assign(BgpWait.COMMAND, { every: 0.001 });
});
afterEach(() => {
    mock.restore();
    Object.assign(BgpWait.COMMAND, { every: everySeconds });
});
afterAll(removeFolders);

test("bgp shows each neighbor with its state, and the number of sessions that are up", async () => {
    deviceSays([up("hurricane-electric"), down("de-cix-rs-v4"), up("not-in-the-file")]);
    const { output, exitCode } = await bgp("edge-01");
    expect(output).toMatch(/│ hurricane-electric │ up +│ +1200 │ 3d +│ 192\.0\.2\.1 AS64501 │/);
    expect(output).toMatch(/│ de-cix-rs-v4 +│ DOWN +│ +0 │/);
    expect(output).not.toContain("not-in-the-file");
    expect(output).toContain("\n1/2 up\n");
    expect(output).not.toContain("Cause");
    expect(exitCode).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
});

test("if prefix limits closed two sessions together, bgp tells you to look for a route leak", async () => {
    deviceSays([closed("hurricane-electric", 0), closed("de-cix-rs-v4", 30_000)]);
    const { output } = await bgp("edge-01");
    expect(output).toContain("prefix limit exceeded: more than 1000 prefixes, closed 10:00:00");
    expect(output).toContain(
        "hurricane-electric and de-cix-rs-v4 closed because of their prefix limits in 30 s, from 10:00:00. The usual cause is a route leak upstream"
    );
});

test("`--neighbors` selects the neighbors, and an expression without a match shows all names", async () => {
    deviceSays([up("hurricane-electric"), up("de-cix-rs-v4")]);
    const some = await bgp("edge-01", "--neighbors", "v4$");
    expect(some.output).toContain("\n1/1 up\n");
    expect(some.output).not.toContain("hurricane-electric");

    const none = await bgp("edge-01", "--neighbors", "telia");
    expect(none.output).toContain("No BGP neighbor of edge-01 matches /telia/. Its neighbors are: ");
    expect(none.exitCode).toBe(1);

    const incorrect = await bgp("edge-01", "--neighbors", "(");
    expect(incorrect.output).toContain("( is not a regular expression: ");
    expect(incorrect.exitCode).toBe(1);
});

test("`--wait` reads the sessions again until the number of them is up", async () => {
    const reads = deviceSays([down("hurricane-electric"), down("de-cix-rs-v4")], [up("hurricane-electric"), down("de-cix-rs-v4")]);
    const { output, exitCode } = await bgp("edge-01", "--wait", "1");
    expect(output).toContain(": 0/1 up. Circuit will read again in 0.001 s.");
    expect(output).toContain("\n1/2 up\n");
    expect(exitCode).toBe(0);
    expect(reads).toHaveBeenCalledTimes(2);
});

test("the exit code of `--wait` is 1 if the sessions are not up at the end of the time", async () => {
    deviceSays([up("hurricane-electric"), down("de-cix-rs-v4")]);
    Object.assign(BgpWait.COMMAND, { every: 10 });
    let now = 0;
    spyOn(Date, "now").mockImplementation(() => (now += 1000));

    const { output, exitCode } = await bgp("edge-01", "--wait", "--neighbors", "hurricane|v4", "--max", "1");
    expect(output).toContain("\n1/2 up\n");
    expect(exitCode).toBe(1);
});

test("`--log` writes equal messages one time, with their number", async () => {
    deviceSays([up("hurricane-electric")]);
    const log = spyOn(routeros, "bgpLog").mockResolvedValue([
        { at: "2026-10-23 10:00:00", message: "de-cix-rs-v4: hold timer expired" },
        { at: "2026-10-23 10:01:00", message: "de-cix-rs-v4: connection refused" },
        { at: "2026-10-23 10:02:00", message: "de-cix-rs-v4: hold timer expired" },
    ]);
    const { output } = await bgp("edge-01", "--log");
    expect(log.mock.calls[0]![1]).toBe(5);
    expect(output).toEndWith(
        [
            "--- BGP log, last 5 min",
            "2026-10-23 10:00:00..10:02:00 x2  de-cix-rs-v4: hold timer expired",
            "2026-10-23 10:01:00  de-cix-rs-v4: connection refused",
            "",
        ].join("\n")
    );

    log.mockResolvedValue([]);
    expect((await bgp("edge-01", "--log", "30")).output).toEndWith("--- BGP log, last 30 min\n(empty)\n");
});

test("`--clear-limit` clears only the sessions that their prefix limit closed", async () => {
    deviceSays([up("hurricane-electric"), closed("de-cix-rs-v4", 0)], [up("hurricane-electric"), up("de-cix-rs-v4")]);
    const clear = spyOn(routeros, "bgpClearLimit").mockResolvedValue(undefined);
    const { output, exitCode } = await bgp("edge-01", "--clear-limit");
    expect(clear.mock.calls[0]![1].map((session) => session.neighbor)).toEqual(["de-cix-rs-v4"]);
    expect(output).toContain("hurricane-electric: its prefix limit did not close it, and Circuit does not clear it");
    expect(output).toContain("Circuit cleared de-cix-rs-v4. If a neighbor continues to send too many prefixes, its session closes again.");
    expect(output).toContain("\n2/2 up\n");
    expect(exitCode).toBe(0);
});

test("without a session to clear, `--clear-limit` sends nothing and the exit code is 1", async () => {
    deviceSays([down("de-cix-rs-v4")]);
    const clear = spyOn(routeros, "bgpClearLimit").mockResolvedValue(undefined);
    const { output, exitCode } = await bgp("edge-01", "--clear-limit");
    expect(output).toContain("No session closed because of its prefix limit. Circuit did not clear a session.");
    expect(clear).not.toHaveBeenCalled();
    expect(exitCode).toBe(1);
});

test("bgp rejects options that the platform does not have, or that you cannot use together", async () => {
    const both = await bgp("edge-01", "--clear-limit", "--wait");
    expect(both.output).toContain("You cannot use `--clear-limit` and `--wait` together.");
    expect(both.exitCode).toBe(1);

    const log = await bgp("edge-02", "--log", "--experimental");
    expect(log.output).toContain("`circuit bgp --log` is not available for junos.");

    const limit = await bgp("edge-02", "--clear-limit", "--experimental");
    expect(limit.output).toContain("`circuit bgp --clear-limit` is not available for junos.");
});

test("bgp uses the only device with BGP neighbors, and tells you if there is none", async () => {
    const none = await circuit(copyOf("single-site"), ["bgp"]);
    expect(none.output).toContain("No device in the project has BGP neighbors.");
    expect(none.exitCode).toBe(1);

    const named = await circuit(copyOf("single-site"), ["bgp", "router"]);
    expect(named.output).toContain("router has no BGP neighbors in its config.");
});

test("if more than one device has BGP neighbors, you must select one of them", async () => {
    deviceSays([up("hurricane-electric")]);
    const script = await bgp();
    expect(script.output).toMatch(/More than one device has BGP neighbors\. Give one of these: .*edge-01/);
    expect(script.exitCode).toBe(1);

    const terminal = await circuit(copyOf("edge-router"), ["bgp"], { answers: ["edge-01"] });
    expect(terminal.output).toContain("? Select a device.\n");
    expect(terminal.output).not.toContain("  cpe-01 (routeros)\n");
    expect(terminal.output).toContain("\n1/1 up\n");
});
