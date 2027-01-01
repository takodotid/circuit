import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { Secrets } from "../../src/core/secrets";
import type { Device, IP } from "../../src/model";
import { Platforms } from "../../src/platforms";
import type { ApplyOptions, Plan, Platform } from "../../src/platforms/platform";
import { ConsoleShell } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";

const [host = "", port = ""] = (process.env.CIRCUIT_TEST_FRR ?? "").split(":");
const OPTIONS: ApplyOptions = { secrets: false, rollback: 10 };
const EMPTY = { steps: [], problems: [] };
const PASSWORD = "lab-pass";
const TIMEOUT_MS = 180_000;
const SHORT_WAIT_MS = 100;
const ROLLBACK_LIMIT_MS = 120_000;
const POLL_MS = 3000;

/** The example `route-server` on a real FRRouting, which the workflow `adapters` starts. */
describe.skipIf(!host)("the adapter of the example on FRRouting", () => {
    let frr: Platform;
    let device: Device;
    const settle = ConsoleShell.SETTLE;

    const planFor = async (target: Device, options = OPTIONS): Promise<Plan> =>
        frr.plan(frr.render(target), await frr.read(target, [target]), options);

    const run = async (command: string): Promise<string> => {
        const session = await frr.session(device);
        const answer = await session.run(command);
        session.close();
        return answer;
    };

    const without = (target: Device, neighbor: string): Device => {
        const copy = JSON.parse(JSON.stringify(target)) as any;
        delete copy.routing.bgp.neighbors[neighbor];
        delete copy.routing.prefix_sets[neighbor];
        delete copy.routing.policies[`${neighbor}-import`];
        copy.frr.route_server_clients = copy.frr.route_server_clients.filter((each: string) => each !== neighbor);
        return copy as Device;
    };

    beforeAll(async () => {
        spyOn(Secrets, "valueOf").mockReturnValue(PASSWORD);
        Object.assign(ConsoleShell, { SETTLE: SHORT_WAIT_MS });
        const written = (await Fixtures.example("route-server"))["rs-01"]!;
        frr = Platforms.get("frr");
        device = { ...written, connection: { ...written.connection, host: host as IP, port: Number(port) } };
    });
    afterAll(() => {
        Object.assign(ConsoleShell, { SETTLE: settle });
        mock.restore();
    });

    test.each([
        ["the full config on an empty server", () => device],
        ["a config without a member", () => without(device, "google")],
        ["the same member again", () => device],
    ])(
        "apply gives %s, and the next plan is empty",
        async (_, target) => {
            const plan = await planFor(target());
            expect(plan.problems).toEqual([]);
            expect(plan.steps).not.toEqual([]);

            await frr.apply(target(), [target()], plan, OPTIONS);
            expect(await planFor(target()), await frr.read(device, [device])).toEqual(EMPTY);
            expect(await run("systemctl is-active circuit-rollback.timer")).toBe("inactive");
            expect(await run("sudo cat /etc/frr/frr.conf")).toContain("neighbor 203.0.113.11 remote-as");
        },
        TIMEOUT_MS
    );

    test(
        "through the login on a serial port, apply gives the same config",
        async () => {
            const console = { port: process.env.CIRCUIT_TEST_SERIAL!, baud: 115_200 };
            const target = without(device, "google");
            const onPort = { ...target, connection: { ...target.connection, console } };
            const options = { ...OPTIONS, console: true };

            const plan = frr.plan(frr.render(onPort), await frr.read(onPort, [onPort], options), options);
            expect(plan.problems).toEqual([]);
            expect(plan.steps).not.toEqual([]);

            await frr.apply(onPort, [onPort], plan, options);
            expect(await planFor(target)).toEqual(EMPTY);
            expect(await run("systemctl is-active circuit-rollback.timer")).toBe("inactive");
            expect(await frr.read(onPort, [onPort], options)).toBe(await frr.read(target, [target]));

            await frr.apply(device, [device], await planFor(device), OPTIONS);
            expect(await planFor(device)).toEqual(EMPTY);
        },
        TIMEOUT_MS
    );

    test(
        "if a new login is not possible, the server loads the previous config",
        async () => {
            const target = without(device, "google");
            const plan = await planFor(target);
            const login = spyOn(Ssh, "retrying").mockRejectedValue(new Error("connect ETIMEDOUT"));
            const failure = await frr.apply(target, [target], plan, { ...OPTIONS, rollback: 1 }).catch((error: Error) => error.message);
            login.mockRestore();

            expect(failure).toBe("connect ETIMEDOUT\n  If the rollback is armed, the device loads the previous config after 1 minute(s).");
            expect(await planFor(target)).toEqual(EMPTY);

            const limit = Date.now() + ROLLBACK_LIMIT_MS;
            let restored = false;
            while (!restored && Date.now() < limit) {
                await Bun.sleep(POLL_MS);
                restored = await planFor(device).then(
                    (next) => !next.steps.length,
                    () => false
                );
            }
            expect(await planFor(device)).toEqual(EMPTY);
        },
        TIMEOUT_MS + ROLLBACK_LIMIT_MS
    );

    test(
        "a line that the adapter does not know stops the plan, and stays with --experimental",
        async () => {
            await run('vtysh -c "configure terminal" -c "router bgp 64500" -c "timers bgp 3 9"');

            expect((await planFor(device)).problems).toEqual([expect.stringContaining("router bgp 64500 > timers bgp 3 9")]);
            expect((await planFor(device, { ...OPTIONS, experimental: true })).steps).toEqual([
                { title: "These lines stay on the device", show: ["router bgp 64500 > timers bgp 3 9"], send: [] },
            ]);
        },
        TIMEOUT_MS
    );

    test(
        "the server shows the two sessions, and the config that Circuit reads has no password",
        async () => {
            const summary = await run('vtysh -c "show bgp ipv4 unicast summary"');
            expect(summary).toContain("203.0.113.11");
            expect(summary).toContain("203.0.113.12");
            expect(await frr.read(device, [device])).not.toContain(PASSWORD);
        },
        TIMEOUT_MS
    );
});
