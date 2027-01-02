import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import type { ExecContext } from "../../src/platforms/platform";
import { FortiOs } from "../../src/platforms/fortios";
import { FortiOsCli } from "../../src/platforms/fortios/cli";
import { FortiOsVdoms } from "../../src/platforms/fortios/vdoms";
import { Checks } from "../../src/checks";
import { FakeSshDevice } from "./fake-ssh";
import { shortWaits } from "./short-waits";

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
                interfaces: ["mgmt-1"],
                static_routes: [{ prefix: "0.0.0.0/0", next_hop: "192.0.2.1", description: "The firewall's own traffic out" }],
            },
        },
    },
    management: { allow: ["192.0.2.0/24"], ssh: {}, https: {} },
    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Out-of-band", addresses: ["192.0.2.4/24"] },
            "sfp-5": { description: "Upstream", addresses: ["203.0.113.2/30"] },
            "sfp-6": { description: "Tenants", addresses: ["198.51.100.1/24"] },
        },
    },
    routing: { static_routes: [{ prefix: "0.0.0.0/0", next_hop: "203.0.113.1", description: "Routed traffic out" }] },
};

test("the management VDOM must not be root, and must have correct interfaces and routes", () => {
    expect(platform.unsupported(firewall)).toEqual([]);
    expect(platform.checks(firewall)).toEqual([]);

    const wrong: Device = {
        ...firewall,
        system: {
            ...firewall.system,
            vdoms: { management: { name: "root", interfaces: ["mgmt-1"], static_routes: [{ prefix: "10.0.0.0/8", interface: "sfp-5" }] } },
        },
    };
    expect(platform.checks(wrong).map((finding) => `${finding.level} ${finding.device}: ${finding.message}`)).toEqual([
        "error fw-01: system.vdoms.management.name: The name is root, but root is the VDOM of all the other configuration. Write a different name.",
        "error fw-01: system.vdoms.management.static_routes 10.0.0.0/8: This route goes through sfp-5, but that interface is not in this VDOM. Write an interface of the VDOM.",
    ]);
});

test("the management VDOM contains the LAG and not its port, and each of its routes has a next hop", () => {
    const wrong = {
        ...firewall,
        system: {
            ...firewall.system,
            vdoms: { management: { name: "mgmt", interfaces: ["mgmt-1"], static_routes: [{ prefix: "10.0.0.0/8" }] } },
        },
        interfaces: { ethernet: { ...firewall.interfaces?.ethernet, "mgmt-1": { in_lag: "office" } }, lag: { office: {} } },
    } as unknown as Device;

    expect(platform.checks(wrong).map((finding) => finding.message)).toEqual([
        "system.vdoms.management.interfaces mgmt-1: This port is in LAG office. Write the name of the LAG, not of the port.",
        "system.vdoms.management.static_routes 10.0.0.0/8: This route has no next hop. Write next_hop, interface, or blackhole.",
    ]);
});

test("circuit validate accepts the management VDOM without the option --experimental", () => {
    const found = Checks.run([firewall], undefined, {}).filter((finding) => finding.message.startsWith("system.vdoms"));
    expect(found).toEqual([]);
});

test("the render puts each interface in its VDOM, and gives the management VDOM its sections", () => {
    const rendered = platform.render(firewall);

    expect(rendered).toContain('    set vdom-mode multi-vdom\n    set management-vdom "mgmt"\nend');
    expect(rendered).toMatch(/edit "mgmt1"\n {8}set vdom "mgmt"/);
    expect(rendered).toMatch(/edit "port5"\n {8}set vdom "root"/);
    expect(rendered).toContain("config @mgmt router static\n    edit 1\n        set gateway 192.0.2.1");
    expect(rendered).toContain("config @mgmt firewall local-in-policy\n    edit 1");
    expect(rendered).toContain("config router static\n    edit 1\n        set gateway 203.0.113.1");
});

test("a plan sends each step in the global settings or in the VDOM of the step", () => {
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

test("the plan changes the ports of a deleted LAG only after it deletes the LAG", () => {
    const withLag: Device = {
        ...firewall,
        interfaces: {
            ethernet: { ...firewall.interfaces?.ethernet, "sfp-7": { in_lag: "uplink" }, "sfp-8": { in_lag: "uplink" } },
            lag: { uplink: { mode: "lacp", trunk_vlans: ["office"] } },
            vlan_interface: { "office-lan": { vlan: "office", addresses: ["198.51.100.129/30"] } },
        },
        switching: { vlans: { office: { id: 3999 } } },
        routing: {
            static_routes: [...firewall.routing!.static_routes!, { prefix: "192.0.2.128/25", next_hop: "198.51.100.130" }],
        },
    };
    const plan = platform.plan(platform.render(firewall), platform.render(withLag), options);
    const sent = plan.steps.flatMap((step) => step.send);

    expect(plan.problems).toEqual([]);
    expect(sent).toContain('delete "uplink"');
    expect(sent.indexOf('edit "port7"')).toBeGreaterThan(sent.indexOf('delete "uplink"'));
    expect(plan.steps.at(-1)!.title).toBe("system interface, ports of a deleted LAG");
});

test("Circuit does not enable multi-VDOM mode, and does not move an interface to a different VDOM", () => {
    const desired = platform.render(firewall);
    const oneVdom = platform.render({ ...firewall, system: { ...firewall.system, vdoms: undefined } });

    expect(platform.plan(desired, oneVdom, options)).toEqual({
        steps: [],
        problems: [
            "The config has system.vdoms, but the device has only one VDOM. Enable multi-VDOM mode manually: `config system global`, `set vdom-mode multi-vdom`, `end`, then `y`. This moves all the configuration into root and closes all login sessions. The traffic does not stop.",
        ],
    });
    expect(platform.plan(oneVdom, desired, options).problems).toEqual([
        "The device has more than one VDOM, but the config has no system.vdoms. Write system.vdoms.management, or disable multi-VDOM mode manually.",
    ]);

    const notMoved = desired.replace(/(edit "mgmt1"\n {8}set vdom )"mgmt"/, '$1"root"');
    expect(platform.plan(desired, notMoved, options).problems).toEqual([
        "mgmt1 from root to mgmt: Move an interface to a different VDOM manually, because your login session can use that interface. Use the console, or a session on a different interface.",
    ]);
});

test("the plan does not change the links between VDOMs that the device makes", () => {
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

test("the plan sends certificates and disk log settings in a VDOM", () => {
    for (const section of ["vpn certificate local", "vpn certificate ca", "log disk setting"])
        expect(FortiOsVdoms.GLOBAL.has(section)).toBe(false);
    for (const section of ["system global", "system interface", "system dns", "log syslogd setting", "system session-helper"])
        expect(FortiOsVdoms.GLOBAL.has(section)).toBe(true);
});

test("with a management VDOM, Circuit rejects tunnels, bridges, and other routes through its interfaces", () => {
    const device: Device = {
        ...firewall,
        interfaces: { ...firewall.interfaces, gre: { tunnel: { local_address: "203.0.113.2", remote_address: "198.51.100.200" } } },
        routing: { static_routes: [{ prefix: "10.0.0.0/8", interface: "mgmt-1" }] },
    };

    expect(FortiOsVdoms.gaps(device)).toEqual([
        "system.vdoms with GRE or VXLAN tunnels (tunnel): FortiOS keeps these tunnels in a VDOM, and Circuit does not build that at this time. Remove the tunnels.",
        "routing.static_routes 10.0.0.0/8 through mgmt-1, in system.vdoms.management: Write this route in system.vdoms.management.static_routes.",
    ]);
});

test("Circuit rejects a rule with an interface of the management VDOM, because all rules are in root", () => {
    const device: Device = {
        ...firewall,
        firewall: {
            filter: { forward: { rules: [{ if: { in_interface: "mgmt-1" }, then: "drop" }] } },
            flood_limits: [{ if: { in_interface: "mgmt-1" }, limits: { icmp: { pps: 1000, then: "drop" } } }],
        },
        routing: { policy_routing: [{ match: { in_interface: "mgmt-1" }, routing_table: "main" }] },
    };

    expect(FortiOsVdoms.gaps(device)).toEqual([
        "firewall.filter.forward.rules[0].if.in_interface mgmt-1, in system.vdoms.management: Circuit writes this rule in root. Write an interface of root.",
        "firewall.flood_limits[0].if.in_interface mgmt-1, in system.vdoms.management: Circuit writes this rule in root. Write an interface of root.",
        "routing.policy_routing[0].match.in_interface mgmt-1, in system.vdoms.management: Circuit writes this rule in root. Write an interface of root.",
    ]);
});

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
let restoreWaits = () => {};

beforeAll(async () => {
    restoreWaits = shortWaits(FortiOsCli, { SETTLE_MS: 20 });
    process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...firewall, connection: { host: "127.0.0.1", port: await fake.listen(), user: "netops" } };
});

afterAll(() => {
    restoreWaits();
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    fake.close();
});

test("a read of a multi-VDOM device gets each section in its scope, and the plan is empty", async () => {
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

test("circuit exec accepts --global and --vdom only on a device with VDOMs, and only the name of a VDOM", () => {
    expect(platform.contextProblem({ ...firewall, system: { ...firewall.system, vdoms: undefined } }, { global: true })).toBe(
        "The config of fw-01 has no system.vdoms. Thus the device has one VDOM, and each command runs in it. Remove --vdom and --global."
    );
    expect(platform.contextProblem(firewall, { vdom: "root\nconfig system global" })).toBe(
        '--vdom "root\\nconfig system global": This is not the name of a VDOM. Write a name such as root, with only letters, digits, - and _.'
    );
    expect(platform.contextProblem(firewall, { vdom: "mgmt" })).toBeUndefined();
    expect(platform.contextProblem(firewall, { global: true })).toBeUndefined();
});

test("circuit exec goes into the global settings or the VDOM before the first command", async () => {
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

test("circuit exec rejects a VDOM that the device does not show, because `edit` makes a VDOM", async () => {
    const count = fake.commands.length;

    await expect(platform.session(device, { context: { vdom: "ctest" } })).rejects.toThrow(
        "fw-01 has no VDOM ctest. The device lists root, mgmt."
    );
    expect(fake.commands.slice(count)).not.toContain("edit ctest");
}, 30_000);
