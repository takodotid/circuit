import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { Device } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";
import { FortiOsCli } from "../../src/platforms/fortios/cli";
import { FortiOsPlan } from "../../src/platforms/fortios/plan";
import { FortiOsTree } from "../../src/platforms/fortios/tree";
import { FakeFortiGate } from "./fake-fortigate";
import { FakeSshDevice } from "./fake-ssh";
import { shortWaits } from "./short-waits";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10 };

const FACTORY = [
    "config @mgmt firewall address",
    '    edit "all"',
    "    next",
    '    edit "gmail.com"',
    "        set type fqdn",
    '        set fqdn "gmail.com"',
    "    next",
    "end",
    "config @mgmt firewall addrgrp",
    '    edit "G Suite"',
    '        set member "gmail.com"',
    "    next",
    "end",
].join("\n");

let firewall: FakeFortiGate;
const fake = new FakeSshDevice("netops", (command) => firewall.run(command), {
    banner: "fw-01 # ",
    prompt: () => firewall.prompt(),
});

let device: Device;
let restoreWaits: (() => void)[] = [];
let printed: ReturnType<typeof spyOn<Console, "log">>;

const withLag = (): Device => ({
    ...device,
    interfaces: {
        ethernet: { ...device.interfaces?.ethernet, "sfp-3": { in_lag: "uplink" }, "sfp-4": { in_lag: "uplink" } },
        lag: { uplink: { mode: "lacp", trunk_vlans: ["office"] } },
        vlan_interface: { "office-lan": { vlan: "office", addresses: ["198.51.100.129/30"] } },
    },
    switching: { vlans: { office: { id: 3999 } } },
    routing: { static_routes: [...device.routing!.static_routes!, { prefix: "192.0.2.128/25", next_hop: "198.51.100.130" }] },
});

const run = async (from: Device, to: Device, rejects: (line: string, times: number) => boolean, secrets = false) => {
    const chosen = { ...options, secrets };
    const shown = platform.render(from).replace(/"<secret:[^"]+"/g, "ENC c2VjcmV0");
    firewall = new FakeFortiGate(`${shown}\n${FACTORY}`, rejects);
    const before = FortiOsPlan.clean(FortiOsTree.print(firewall.running)).replace(/ENC \S+/g, "ENC <redacted>");
    fake.commands.length = 0;

    const message = await platform.apply(to, [to], platform.plan(platform.render(to), before, chosen), chosen).then(
        () => "no error",
        (error: Error) => error.message
    );
    const left = platform.plan(before, FortiOsTree.print(firewall.running), options);
    return { message, left: left.steps };
};

beforeAll(async () => {
    process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    restoreWaits = [shortWaits(FortiOs, { RELOAD_INTERVAL_MS: 1 }), shortWaits(FortiOsCli, { SETTLE_MS: 1 })];
    device = {
        name: "fw-01",
        site: "lab",
        platform: "fortios",
        model: "FG-3700D",
        connection: { host: "127.0.0.1", port: await fake.listen(), user: "netops" },
        system: {
            users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } },
            vdoms: {
                management: { name: "mgmt", interfaces: ["mgmt-1"], static_routes: [{ prefix: "0.0.0.0/0", next_hop: "192.0.2.1" }] },
            },
        },
        interfaces: { ethernet: { "mgmt-1": { addresses: ["192.0.2.4/24"] }, "sfp-1": { addresses: ["203.0.113.2/30"] } } },
        routing: { static_routes: [{ prefix: "0.0.0.0/0", next_hop: "203.0.113.1" }] },
    };
});

beforeEach(() => {
    printed = spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    printed.mockRestore();
});

afterAll(() => {
    for (const restore of restoreWaits) restore();
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    fake.close();
});

test("when the device rejects a line, Circuit removes the changes with commands, and the device does not reload", async () => {
    const { message, left } = await run(withLag(), device, (line, times) => line === 'delete "uplink"' && times === 1);

    expect(message).toBe(
        [
            'system interface, removed: delete "uplink"',
            "The device replied: Command fail. Return code -61",
            "Circuit removed the changes that it sent. The device has its previous config, and did not reload.",
        ].join("\n    ")
    );
    expect(left).toEqual([]);
    expect(fake.commands).not.toContain('edit "all"');
    expect(fake.commands).not.toContain("execute cfg reload");
    expect(fake.commands.lastIndexOf("execute cfg save")).toBeLessThan(fake.commands.lastIndexOf("set cfg-save automatic"));
}, 60_000);

test("when the device rejects a setting of a new entry, the entry does not stay on the device", async () => {
    const { message, left } = await run(device, withLag(), (line) => line === "set vlanid 3999");

    expect(message).toEndWith("The device has its previous config, and did not reload.");
    expect(left).toEqual([]);
    expect(fake.commands).toContain("abort");
    expect(fake.commands).not.toContain("execute cfg reload");
}, 60_000);

test("when the device also rejects the commands that remove the changes, it loads its saved configuration", async () => {
    const { message } = await run(withLag(), device, (line) => line === 'delete "uplink"' || line === "edit 2");

    expect(message).toContain("Circuit could not remove its changes with commands: edit 2: The device replied");
    expect(printed.mock.calls.flat().join("\n")).toContain("its ports can stay down until you restart it");
    expect(fake.commands).toContain("execute cfg reload");
}, 60_000);

const withOperator = (on: Device): Device => ({
    ...on,
    system: { ...on.system, users: { ...on.system!.users, noc: { role: "read-only", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } } },
});

test("Circuit removes a new user with commands, because this does not use the secret of the user", async () => {
    const { message, left } = await run(withLag(), withOperator(device), (line, times) => line === 'delete "uplink"' && times === 1);

    expect(message).toEndWith("The device has its previous config, and did not reload.");
    expect(left).toEqual([]);
}, 60_000);

test("Circuit does not know the previous secret of a deleted user, thus the device loads its saved configuration", async () => {
    const { message } = await run(withOperator(withLag()), device, (line) => line === 'delete "uplink"');

    expect(message).toContain("commands: The changes include a secret, and the device does not show the previous secret.");
    expect(fake.commands).toContain("execute cfg reload");
}, 60_000);

test("after a change of all secrets, the device loads its saved configuration", async () => {
    const { message } = await run(withLag(), device, (line) => line === 'delete "uplink"', true);

    expect(message).toContain("commands: The changes include a secret, and the device does not show the previous secret.");
    expect(fake.commands).toContain("execute cfg reload");
}, 60_000);

test("Circuit removes its changes with commands, for each setting that the device can reject", async () => {
    const ports = withLag().interfaces!.ethernet!;
    const swapped: Device = {
        ...withLag(),
        interfaces: {
            ...withLag().interfaces,
            ethernet: {
                "mgmt-1": ports["mgmt-1"]!,
                "sfp-1": ports["sfp-1"]!,
                "sfp-5": { in_lag: "uplink" },
                "sfp-6": { in_lag: "uplink" },
            },
        },
    };
    const wrong: string[] = [];
    const tried = new Set<string>();

    for (const [from, to] of [
        [device, withLag()],
        [withLag(), swapped],
        [withLag(), device],
    ] as const) {
        const changes = platform.plan(platform.render(to), platform.render(from), options);
        const lines = changes.steps.flatMap((step) => step.send).filter((line) => /^(?:set|unset|delete|edit (?!root$)) ?/.test(line));

        for (const rejected of new Set(lines)) {
            const setting = rejected.split(" ", 2).join(" ");
            if (tried.has(setting)) continue;
            tried.add(setting);

            const { message, left } = await run(from, to, (line, times) => line === rejected && times === 1);
            if (!message.endsWith("did not reload.") || left.length || fake.commands.includes("execute cfg reload"))
                wrong.push(`${rejected}: ${message}`);
        }
    }

    expect(wrong).toEqual([]);
}, 60_000);
