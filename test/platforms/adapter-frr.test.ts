import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Secrets } from "../../src/core/secrets";
import type { Device, IP } from "../../src/model";
import { Platforms } from "../../src/platforms";
import type { ApplyOptions, Plan, Platform } from "../../src/platforms/platform";
import { ConsoleShell } from "../../src/transport/console";
import { Fixtures } from "../fixtures";

const [host = "", port = ""] = (process.env.CIRCUIT_TEST_FRR ?? "").split(":");
const OPTIONS: ApplyOptions = { secrets: false, rollback: 10 };
const PASSWORD = "lab-pass";
const TIMEOUT_MS = 180_000;
const SHORT_WAIT_MS = 100;

/** The example `route-server` on a real FRRouting, which the workflow `adapters` starts. */
describe.skipIf(!host)("the adapter of the example on FRRouting", () => {
    let frr: Platform;
    let device: Device;
    const settle = ConsoleShell.SETTLE;
    const secrets = spyOn(Secrets, "valueOf").mockReturnValue(PASSWORD);

    const planFor = async (target: Device, options = OPTIONS): Promise<Plan> =>
        frr.plan(frr.render(target), await frr.read(target, [target]), options);

    const send = async (lines: readonly string[]) => {
        const session = await frr.session(device);
        const answers: string[] = [];
        for (const line of ["configure terminal", ...lines.map((each) => Secrets.substitute(each)), "end"]) {
            const answer = await session.run(line);
            if (answer.trim()) answers.push(`${line}: ${answer.trim()}`);
        }
        session.close();
        return answers;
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
        Object.assign(ConsoleShell, { SETTLE: SHORT_WAIT_MS });
        const written = (await Fixtures.example("route-server"))["rs-01"]!;
        frr = Platforms.get("frr");
        device = { ...written, connection: { ...written.connection, host: host as IP, port: Number(port) } };
    });
    afterAll(() => {
        Object.assign(ConsoleShell, { SETTLE: settle });
        secrets.mockRestore();
    });

    test.each([
        ["the full config on an empty server", () => device],
        ["a config without a member", () => without(device, "google")],
        ["the same member again", () => device],
    ])(
        "the commands of the plan give %s, and the next plan is empty",
        async (_, target) => {
            const plan = await planFor(target());
            expect(plan.problems).toEqual([]);
            expect(plan.steps).not.toEqual([]);

            expect(await send(plan.steps.flatMap((step) => step.send))).toEqual([]);
            const live = await frr.read(device, [device]);
            expect(await planFor(target()), live).toEqual({ steps: [], problems: [] });
        },
        TIMEOUT_MS
    );

    test(
        "a line that the adapter does not know stops the plan, and stays with --experimental",
        async () => {
            await send(["router bgp 64500", "timers bgp 3 9", "exit"]);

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
            const session = await frr.session(device);
            const summary = await session.run("show bgp ipv4 unicast summary");
            session.close();

            expect(summary).toContain("203.0.113.11");
            expect(summary).toContain("203.0.113.12");
            expect(await frr.read(device, [device])).not.toContain(PASSWORD);
        },
        TIMEOUT_MS
    );
});
