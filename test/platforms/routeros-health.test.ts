import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import type { Device, Port } from "../../src/model";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";
import { RouterOsExport } from "../../src/platforms/routeros/export";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };
const quick = { bgp: { seconds: 0.5, every: 0.05 } };

const COUNT_INVALID = "/interface ethernet switch rule print count-only where invalid";

const edge = Fixtures.device("edge-router--edge-01");

const withPort = (device: Device, name: string, port: Port): Device => ({
    ...device,
    interfaces: { ...device.interfaces, ethernet: { ...device.interfaces?.ethernet, [name]: port } },
});

const desired: Device = { ...edge, connection: { host: "127.0.0.1", user: "operator" } };
const before: Device = withPort(desired, "sfp-2", { description: "SGIX", access_vlan: "ix" });

let running: string;
let invalid: string;
let sessionReads: string[][];
let advertisementReads: string[][];

const fake = new FakeSshDevice(["operator", "operator+ct300w"], (command) => {
    if (command === ":put [/system resource get version]") return "7.23.5\n";
    if (command === RouterOsExport.READ) return `# 2026-10-23 10:00:00 by RouterOS 7.23.5\n${running}${RouterOsExport.END}\n`;
    if (
        command === "/user export" ||
        command.startsWith(":foreach c in=[/certificate find]") ||
        command.startsWith(":foreach k in=[/user ssh-keys find]")
    )
        return "";
    if (command.startsWith(":put [:parse ")) return "(evaluate)\n";
    if (/^\/system (backup|scheduler)|^\/file remove/.test(command)) return "";
    if (command === COUNT_INVALID) return `${invalid}\n`;

    if (command.startsWith(":foreach a in=[/routing bgp advertisements print as-value where ")) {
        const lines = advertisementReads.length > 1 ? advertisementReads.shift()! : advertisementReads[0]!;
        return lines.map((line) => `${line}\n`).join("");
    }

    if (command.startsWith(":foreach s in=[/routing bgp session find]")) {
        const sessions = sessionReads.length > 1 ? sessionReads.shift()! : sessionReads[0]!;
        return `${sessions.join("\n")}\n`;
    }

    running = platform.render(desired);
    return "";
});

const UP = ["hurricane-electric-1|203.0.113.1|true|987654|1w2d", "sgix-rs-v4-1|192.0.2.1|true|1200|1w2d"];
const SGIX_DOWN = ["hurricane-electric-1|203.0.113.1|true|987654|1w2d", "sgix-rs-v4-1|192.0.2.1|false||"];

let device: Device;

beforeAll(async () => {
    process.env.EDGE_01_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...desired, connection: { ...desired.connection, port: await fake.listen() } };
});

beforeEach(() => {
    running = platform.render(before);
    invalid = "0";
    sessionReads = [UP];
    advertisementReads = [[]];
});

afterAll(() => {
    delete process.env.EDGE_01_PASSWORD;
    fake.close();
});

async function applyAndCheck(target: Device = device): Promise<string[]> {
    const plan = platform.plan(platform.render(target), await platform.read(target, [target]), options);
    const health = await platform.health!(target, plan, quick);

    await platform.apply(target, [target], plan, options);
    return health.run();
}

test("An apply that adds switch rules and keeps BGP up has no problems", async () => {
    const count = fake.commands.length;

    expect(await applyAndCheck()).toEqual([]);
    expect(fake.commands.slice(count)).toContain(COUNT_INVALID);
});

test("If a switch rule is invalid, the check fails and tells the user how to fix it", async () => {
    invalid = "3";

    const [problem, ...rest] = await applyAndCheck();
    expect(rest).toEqual([]);
    expect(problem).toStartWith("3 switch rule(s) are invalid");
    expect(problem).toContain("Use fewer different port ranges");
});

test("A session that comes back in time is not a problem, and the check gives the name of a session that does not", async () => {
    sessionReads = [UP, SGIX_DOWN, SGIX_DOWN, UP];
    expect(await applyAndCheck()).toEqual([]);

    running = platform.render(before);
    sessionReads = [UP, SGIX_DOWN];
    const problems = await applyAndCheck();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith("BGP session sgix-rs-v4 was established before the apply and is not 0.5 s after it (connecting)");
});

test("The check does not wait for a session that was down before the apply, and does not count switch rules without a change to them", async () => {
    running = platform.render(withPort(desired, "sfp-1", { ...desired.interfaces!.ethernet!["sfp-1"]!, description: "Old" }));
    sessionReads = [SGIX_DOWN];
    const count = fake.commands.length;

    expect(await applyAndCheck()).toEqual([]);
    expect(fake.commands.slice(count)).not.toContain(COUNT_INVALID);
});

const ANNOUNCED = ["ADV|hurricane-electric-1|198.51.100.0/24", "ADV|sgix-rs-v4-1|198.51.100.0/24"];

test("If a session stays up but does not announce an originated prefix, the check gives its name. If it announces the prefix again in time, the check does not", async () => {
    advertisementReads = [ANNOUNCED, [ANNOUNCED[0]!], ANNOUNCED];
    expect(await applyAndCheck()).toEqual([]);
    expect(fake.commands).toContain(
        ':foreach a in=[/routing bgp advertisements print as-value where dst=198.51.100.0/24 or dst=2001:db8:100::/48] do={ :put ("ADV|" . ($a->"peer") . "|" . ($a->"dst")) }'
    );

    running = platform.render(before);
    advertisementReads = [ANNOUNCED, [ANNOUNCED[0]!]];
    const problems = await applyAndCheck();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith(
        "BGP session sgix-rs-v4 announced 198.51.100.0/24 before the apply, but not 0.5 s after it. The config tells the session to announce the prefix"
    );
    expect(problems[0]).toContain("circuit exec edge-01 '/routing bgp advertisements print'");
});

test("The check does not wait for an announcement that the config stops, but it waits for a default route of the config", async () => {
    const routing = device.routing!;
    const bgp = routing.bgp!;
    const defaultOnly: Device = {
        ...device,
        routing: {
            ...routing,
            policies: { ...routing.policies, NOTHING: [{ then: "reject" }] },
            bgp: {
                ...bgp,
                neighbors: {
                    ...bgp.neighbors,
                    "hurricane-electric": { ...bgp.neighbors!["hurricane-electric"]!, export_policy: "NOTHING", send_default_route: true },
                },
            },
        },
    };
    const heDefault = "ADV|hurricane-electric-1|0.0.0.0/0";

    advertisementReads = [[...ANNOUNCED, heDefault], [ANNOUNCED[1]!]];
    const problems = await applyAndCheck(defaultOnly);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith("BGP session hurricane-electric announced 0.0.0.0/0 before the apply, but not 0.5 s after it");
    expect(fake.commands).toContain(
        ':foreach a in=[/routing bgp advertisements print as-value where dst=0.0.0.0/0 or dst=198.51.100.0/24 or dst=2001:db8:100::/48] do={ :put ("ADV|" . ($a->"peer") . "|" . ($a->"dst")) }'
    );
});

test("If the plan changes no switch rule and no BGP session was up, the check reads nothing, and its output tells that", async () => {
    running = platform.render(withPort(desired, "sfp-1", { ...desired.interfaces!.ethernet!["sfp-1"]!, description: "Old" }));
    sessionReads = [[]];
    const plan = platform.plan(platform.render(device), await platform.read(device, [device]), options);
    const health = await platform.health!(device, plan, quick);
    const count = fake.commands.length;
    const log = spyOn(console, "log").mockImplementation(() => {});

    try {
        expect(await health.run()).toEqual([]);
        expect(log.mock.calls).toEqual([
            ["  Circuit has no check to run. The plan changed no switch rule, and no BGP session was established before it"],
        ]);
    } finally {
        log.mockRestore();
    }
    expect(fake.commands).toHaveLength(count);
});

test("If the device does not count its switch rules, the check fails with the answer of the device", async () => {
    invalid = "bad command name rule (line 1 column 28)";

    expect(await applyAndCheck()).toEqual(["Circuit could not count the invalid switch rules: bad command name rule (line 1 column 28)"]);
});

test("The BGP log stops if the device does not give its time, because Circuit selects the lines by time", async () => {
    const session = { run: async () => "failure: clock is not set\n", close: () => {} };

    await expect(platform.bgpLog!(session, 10)).rejects.toThrow(
        "Circuit could not read the clock of the device: failure: clock is not set"
    );
});
