// Tested on a FG-3700D running FortiOS 6.2.2. The fake device answers as it did.

import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import type { ExecContext } from "../../src/platforms/platform";
import { FortiOs } from "../../src/platforms/fortios";
import { FortiOsVdoms } from "../../src/platforms/fortios/vdoms";
import { Checks } from "../../src/checks";
import { FakeSshDevice } from "./fake-ssh";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10 };

const firewall: Device = {
    name: "fw-01",
    site: "lab",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "127.0.0.1", user: "netops" },
    system: {
        users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } },
        vdoms: {
            management: {
                name: "mgmt",
                interfaces: ["1g-1"],
                static_routes: [{ prefix: "0.0.0.0/0", next_hop: "192.0.2.1", description: "The firewall's own traffic out" }],
            },
        },
    },
    management: { allow: ["192.0.2.0/24"], ssh: {}, https: {} },
    interfaces: {
        ethernet: {
            "1g-1": { description: "Out-of-band", addresses: ["192.0.2.4/24"] },
            "10g-1": { description: "Upstream", addresses: ["203.0.113.2/30"] },
            "10g-2": { description: "Tenants", addresses: ["198.51.100.1/24"] },
        },
    },
    routing: { static_routes: [{ prefix: "0.0.0.0/0", next_hop: "203.0.113.1", description: "Routed traffic out" }] },
};

test("a management VDOM is not root, and has its own interfaces and routes", () => {
    expect(platform.unsupported(firewall)).toEqual([]);
    expect(platform.checks(firewall)).toEqual([]);

    const wrong: Device = {
        ...firewall,
        system: {
            ...firewall.system,
            vdoms: { management: { name: "root", interfaces: ["1g-1"], static_routes: [{ prefix: "10.0.0.0/8", interface: "10g-1" }] } },
        },
    };
    expect(platform.checks(wrong).map((finding) => `${finding.level} ${finding.device}: ${finding.message}`)).toEqual([
        "error fw-01: system.vdoms.management.name is root, the VDOM everything else is in; give it a name of its own",
        "error fw-01: system.vdoms.management.static_routes 10.0.0.0/8 leaves through 10g-1, which is not in the VDOM",
    ]);
});

// Tested on tako-fwl-01 (FG-3700D, 6.2.2): multi-VDOM on and the management interface moved by hand, then the config applied and an empty second plan.
test("validate takes the management VDOM without --experimental", () => {
    const found = Checks.run([firewall], undefined, {}).filter((finding) => finding.message.startsWith("system.vdoms"));
    expect(found).toEqual([]);
});

test("the render puts each interface in its VDOM, and the management VDOM's routes and guards in sections of its own", () => {
    const rendered = platform.render(firewall);

    expect(rendered).toContain('    set vdom-mode multi-vdom\n    set management-vdom "mgmt"\nend');
    expect(rendered).toMatch(/edit "mgmt1"\n {8}set vdom "mgmt"/);
    expect(rendered).toMatch(/edit "port5"\n {8}set vdom "root"/);
    expect(rendered).toContain("config @mgmt router static\n    edit 1\n        set gateway 192.0.2.1");
    expect(rendered).toContain("config @mgmt firewall local-in-policy\n    edit 1");
    // The routed traffic's default route stays in root.
    expect(rendered).toContain("config router static\n    edit 1\n        set gateway 203.0.113.1");
});

test("a plan sends each step in its scope: the device's own settings in global, the rest in its VDOM", () => {
    const desired = platform.render(firewall);
    const current = desired
        .replace("set gateway 192.0.2.1", "set gateway 192.0.2.254")
        .replace('set hostname "fw-01"', 'set hostname "old"');
    const plan = platform.plan(desired, current, options);

    expect(plan.problems).toEqual([]);
    expect(plan.steps.map((step) => step.title)).toEqual(["system global", "mgmt: router static"]);
    expect(plan.steps[0]!.send).toEqual(["config global", "config system global", 'set hostname "fw-01"', "end", "end"]);
    expect(plan.steps[1]!.send).toEqual([
        "config vdom",
        "edit mgmt",
        // A static route is written again whole, as on a device with one VDOM.
        "config router static",
        "delete 1",
        "edit 1",
        "set gateway 192.0.2.1",
        'set device "mgmt1"',
        `set comment "The firewall's own traffic out"`,
        "next",
        "end",
        "next",
        "end",
    ]);
    expect(platform.plan(desired, desired, options).steps).toEqual([]);
});

test("turning multi-VDOM mode on, and moving an interface into another VDOM, are left to an operator", () => {
    const desired = platform.render(firewall);
    const oneVdom = platform.render({ ...firewall, system: { ...firewall.system, vdoms: undefined } });

    expect(platform.plan(desired, oneVdom, options)).toEqual({
        steps: [],
        problems: [
            "the config has vdoms and the device runs one VDOM. Turn multi-VDOM mode on by hand: `config system global`, `set vdom-mode multi-vdom`, `end`, then `y`. It moves everything into root and logs every session out; the traffic keeps flowing",
        ],
    });
    expect(platform.plan(oneVdom, desired, options).problems).toEqual([
        "the device runs several VDOMs and the config has no vdoms. Write system.vdoms.management, or turn multi-VDOM mode off by hand",
    ]);

    const notMoved = desired.replace(/(edit "mgmt1"\n {8}set vdom )"mgmt"/, '$1"root"');
    expect(platform.plan(desired, notMoved, options).problems).toEqual([
        "mgmt1 from root to mgmt: move an interface into another VDOM by hand, from a session on another interface or the console, since it may carry the way in",
    ]);
});

// As tako-fwl-01 showed it in multi-VDOM mode: two links between VDOMs for each NP6 chip, which nobody wrote and nobody can delete.
test("the links between VDOMs the device makes are left alone", () => {
    const desired = platform.render(firewall);
    const links = [0, 1, 2, 3]
        .flatMap((chip) =>
            [0, 1].map((link) => `    edit "npu${chip}_vlink${link}"\n        set vdom "root"\n        set type physical\n    next`)
        )
        .join("\n");
    const current = desired.replace("config system interface\n", `config system interface\n${links}\n`);

    expect(current).toContain("npu3_vlink1");
    expect(platform.plan(desired, current, options).steps).toEqual([]);
});

test("certificates and disk logging belong to a VDOM, not to the device", () => {
    for (const section of ["vpn certificate local", "vpn certificate ca", "log disk setting"])
        expect(FortiOsVdoms.GLOBAL.has(section)).toBe(false);
    for (const section of ["system global", "system interface", "system dns", "log syslogd setting", "system session-helper"])
        expect(FortiOsVdoms.GLOBAL.has(section)).toBe(true);
});

test("tunnels and bridges are refused beside a management VDOM, and so is a route through its interface outside it", () => {
    const device: Device = {
        ...firewall,
        interfaces: { ...firewall.interfaces, gre: { tunnel: { local_address: "203.0.113.2", remote_address: "198.51.100.200" } } },
        routing: { static_routes: [{ prefix: "10.0.0.0/8", interface: "1g-1" }] },
    };

    expect(FortiOsVdoms.gaps(device)).toEqual([
        "system.vdoms with GRE or VXLAN tunnels (tunnel), whose tables belong to a VDOM",
        "routing.static_routes 10.0.0.0/8 leaves through 1g-1, in system.vdoms.management; write it in its static_routes",
    ]);
});

test("a rule that names an interface of the management VDOM is refused, since every rule goes in root", () => {
    const device: Device = {
        ...firewall,
        firewall: {
            filter: { forward: { rules: [{ if: { in_interface: "1g-1" }, then: "drop" }] } },
            flood_limits: [{ if: { in_interface: "1g-1" }, limits: { icmp: { pps: 1000, then: "drop" } } }],
        },
        routing: { policy_routing: [{ match: { in_interface: "1g-1" }, routing_table: "main" }] },
    };

    expect(FortiOsVdoms.gaps(device)).toEqual([
        "firewall.filter.forward.rules[0].if.in_interface 1g-1, in system.vdoms.management: a rule goes in root, so it names an interface of root",
        "firewall.flood_limits[0].if.in_interface 1g-1, in system.vdoms.management: a rule goes in root, so it names an interface of root",
        "routing.policy_routing[0].match.in_interface 1g-1, in system.vdoms.management: a rule goes in root, so it names an interface of root",
    ]);
});

/** Where the fake device's shell is: the top, `config global`, `config vdom`, or one VDOM. */
let context = "top";

const fake = new FakeSshDevice(
    "netops",
    (command) => {
        if (command === "get system status")
            return "Version: FortiGate-3700D v6.2.2,build1010,191008 (GA)\r\nVirtual domain configuration: multiple\r\n";
        if (command === "config global") context = "global";
        else if (command === "config vdom") context = "vdom";
        else if (context === "vdom" && command.startsWith("edit ")) context = command.slice(5);
        else if (command === "end") context = "top";
        else if (command === "diagnose sys vd list")
            return "list virtual firewall info:\r\nname=root/root index=0\r\nname=mgmt/mgmt index=1\r\n";

        const section = /^show (?:full-configuration )?(.+)$/.exec(command)?.[1];
        if (!section) return "";

        // The render names a management VDOM's section `@mgmt <section>`, and the device prints it plain.
        const header = context === "mgmt" ? `config @mgmt ${section}` : `config ${section}`;
        const lines = platform.render(firewall).split("\n");
        const start = lines.indexOf(header);
        if (start === -1) return "";
        const end = lines.indexOf("end", start);
        return `${[`config ${section}`, ...lines.slice(start + 1, end + 1)].join("\r\n")}\r\n`;
    },
    { banner: "fw-01 # ", prompt: () => (context === "top" ? "fw-01 # " : `fw-01 (${context}) # `) }
);

let device: Device;

beforeAll(async () => {
    process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...firewall, connection: { host: "127.0.0.1", port: await fake.listen(), user: "netops" } };
});

afterAll(() => {
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    fake.close();
});

test("a read of a multi-VDOM device shows each section where it lives, and plans nothing against the render", async () => {
    const current = await platform.read(device, [device]);
    const order = fake.commands.filter((command) => !command.startsWith("show "));

    expect(order).toEqual([
        "get system status",
        "config global",
        "diagnose sys vd list",
        "end",
        "config vdom",
        "edit root",
        "end",
        "config vdom",
        "edit mgmt",
        "end",
    ]);
    expect(fake.commands).toContain("show system interface");
    expect(current).toContain("config @mgmt router static");
    expect(platform.plan(platform.render(firewall), current, options).steps).toEqual([]);
}, 60_000);

test("exec runs in the global settings or a VDOM only on a device with VDOMs, and takes a VDOM's name alone", () => {
    expect(platform.contextProblem({ ...firewall, system: { ...firewall.system, vdoms: undefined } }, { global: true })).toBe(
        "fw-01's config has no system.vdoms, so the device runs one VDOM and every command already runs in it: leave out --vdom and --global"
    );
    expect(platform.contextProblem(firewall, { vdom: "root\nconfig system global" })).toBe(
        '--vdom "root\\nconfig system global" is not a VDOM\'s name: give one such as root, made of letters, digits, - and _'
    );
    expect(platform.contextProblem(firewall, { vdom: "mgmt" })).toBeUndefined();
    expect(platform.contextProblem(firewall, { global: true })).toBeUndefined();
});

test("exec enters the global settings, or a VDOM the device lists, before the first command", async () => {
    const commandsOf = async (context: ExecContext, command: string) => {
        const count = fake.commands.length;
        const session = await platform.session(device, { context });
        try {
            await session.run(command);
        } finally {
            session.close();
        }
        return fake.commands.slice(count, count + fake.commands.slice(count).indexOf(command) + 1);
    };

    expect(await commandsOf({ global: true }, "show system np6")).toEqual(["config global", "show system np6"]);
    expect(await commandsOf({ vdom: "mgmt" }, "show firewall DoS-policy")).toEqual([
        "config global",
        "diagnose sys vd list",
        "end",
        "config vdom",
        "edit mgmt",
        "show firewall DoS-policy",
    ]);
}, 60_000);

test("exec never edits a VDOM the device doesn't list, since that would create it", async () => {
    const count = fake.commands.length;

    await expect(platform.session(device, { context: { vdom: "ctest" } })).rejects.toThrow("fw-01 has no VDOM ctest. It has root, mgmt.");
    expect(fake.commands.slice(count)).not.toContain("edit ctest");
}, 30_000);
