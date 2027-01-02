import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, FloodLimitRule } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";
import { FortiOsDos } from "../../src/platforms/fortios/dos";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10 };

function firewall(rules: FloodLimitRule[]): Device {
    return {
        name: "fw-01",
        site: "lab",
        platform: "fortios",
        model: "FG-3700D",
        connection: { host: "127.0.0.1", user: "netops" },
        system: { users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } } },
        interfaces: { ethernet: { "sfp-5": { description: "Upstream", addresses: ["203.0.113.2/30"] } } },
        firewall: { flood_limits: rules },
    };
}

const TENANTS: FloodLimitRule = {
    description: "Every tenant",
    if: { in_interface: "sfp-5", dst: "198.51.100.0/24" },
    limits: {
        tcp_syn: { pps: 2000, then: "drop" },
        sessions_to_destination: { max: 50000, then: "log" },
    },
};

function section(text: string, name: string): string {
    const start = text.indexOf(`config ${name}\n`);
    return text.slice(start, text.indexOf("\nend\n", start) + 5);
}

const UNUSED = [
    ["tcp_port_scan", 1000],
    ["tcp_src_session", 5000],
    ["tcp_dst_session", 5000],
    ["udp_flood", 2000],
    ["udp_scan", 2000],
    ["udp_src_session", 5000],
    ["udp_dst_session", 5000],
    ["icmp_flood", 250],
    ["icmp_sweep", 100],
    ["icmp_src_session", 300],
    ["icmp_dst_session", 1000],
    ["ip_src_session", 5000],
] as const;

const SHOWN = [
    "config firewall DoS-policy",
    "    edit 1",
    '        set comments "Every tenant"',
    '        set interface "port5"',
    '        set srcaddr "all"',
    '        set dstaddr "198.51.100.0/24"',
    '        set service "ALL"',
    "        config anomaly",
    '            edit "tcp_syn_flood"',
    "                set status enable",
    "                set log enable",
    "                set action block",
    "                set threshold 2000",
    "            next",
    ...UNUSED.flatMap(([name, threshold]) => [
        `            edit "${name}"`,
        `                set threshold ${threshold}`,
        "            next",
    ]),
    '            edit "ip_dst_session"',
    "                set status enable",
    "                set log enable",
    "                set threshold 50000",
    "            next",
    ...[
        ["sctp_flood", 2000],
        ["sctp_scan", 1000],
        ["sctp_src_session", 5000],
        ["sctp_dst_session", 5000],
    ].flatMap(([name, threshold]) => [`            edit "${name}"`, `                set threshold ${threshold}`, "            next"]),
    "        end",
    "    next",
    "end",
].join("\n");

test("a rule becomes a DoS policy with each anomaly that the device shows, and the plan is then empty", () => {
    const rendered = platform.render(firewall([TENANTS]));
    const policy = section(rendered, "firewall DoS-policy");

    expect(policy).toContain('        set interface "port5"\n        set srcaddr "all"\n        set dstaddr "198.51.100.0/24"');
    expect(policy.match(/^ {12}edit "/gm)).toHaveLength(18);
    expect(policy).toContain(
        'edit "tcp_syn_flood"\n                set status enable\n                set log enable\n                set action block'
    );
    expect(section(rendered, "firewall DoS-policy6")).toBe("config firewall DoS-policy6\nend\n");

    const current = rendered.replace(policy, `${SHOWN}\n`);
    expect(platform.plan(rendered, current, options).steps).toEqual([]);
});

test("when a limit changes from log to drop, the plan changes only its action", () => {
    const logging = firewall([{ ...TENANTS, limits: { ...TENANTS.limits, tcp_syn: { pps: 2000, then: "log" } } }]);
    const current = platform
        .render(logging)
        .replace(section(platform.render(logging), "firewall DoS-policy"), `${SHOWN.replace("set action block", "set action pass")}\n`);
    const steps = platform.plan(platform.render(firewall([TENANTS])), current, options).steps;

    expect(steps.map((step) => step.send)).toEqual([
        [
            "config firewall DoS-policy",
            "edit 1",
            "config anomaly",
            'edit "tcp_syn_flood"',
            "set action block",
            "next",
            "end",
            "next",
            "end",
        ],
    ]);
});

test("a rule without addresses applies to IPv4 and IPv6, with its SYN proxy and its source block", () => {
    const rendered = platform.render(
        firewall([
            {
                if: { in_interface: "sfp-5" },
                limits: { tcp_syn: { pps: 3000, then: "syn_proxy" }, udp: { pps: 20000, then: "drop", block_source_minutes: 65 } },
            },
        ])
    );

    for (const family of ["firewall DoS-policy", "firewall DoS-policy6"]) {
        const policy = section(rendered, family);
        expect(policy).toContain(
            'edit "tcp_syn_flood"\n                set status enable\n                set log enable\n                set action proxy'
        );
        expect(policy).toContain(
            'edit "udp_flood"\n                set status enable\n                set log enable\n                set action block\n                set quarantine attacker\n                set quarantine-expiry 1h5m\n                set quarantine-log enable\n                set threshold 20000'
        );
    }
    expect(
        platform.experimental(firewall([{ if: { in_interface: "sfp-5" }, limits: { tcp_syn: { pps: 3000, then: "syn_proxy" } } }]))
    ).toContain("firewall.flood_limits[0].limits.tcp_syn.then syn_proxy");
});

test("Circuit writes the time of a quarantine as the device shows it", () => {
    expect([7, 65, 120, 1440, 1445, 1500, 525_599].map(FortiOsDos.expiry)).toEqual([
        "7m",
        "1h5m",
        "2h",
        "1d",
        "1d5m",
        "1d1h",
        "364d23h59m",
    ]);
});

test("Circuit rejects a rule without an interface, and a limit that is too large for the device", () => {
    const device = firewall([
        { if: { dst: "198.51.100.0/24" }, limits: { udp: { pps: 3_000_000_000, then: "drop", block_source_minutes: 600_000 } } },
    ]);

    expect(platform.unsupported(device)).toEqual([
        "firewall.flood_limits[0].if.in_interface: A FortiOS DoS policy must have one interface, and does not accept all interfaces. Write the interface.",
        "firewall.flood_limits[0].limits.udp 3000000000: The maximum on FortiOS is 2147483647. Write a smaller number.",
        "firewall.flood_limits[0].limits.udp.block_source_minutes 600000: The maximum on FortiOS is 525599. Write a smaller number.",
    ]);
});

test("with hardware offload, each rule gives a warning that the CPU forwards its traffic", () => {
    const device = firewall([TENANTS]);

    expect(
        platform.checks({ ...device, system: { ...device.system, hardware_offload: true } }).map((finding) => finding.message)
    ).toContain(
        "firewall.flood_limits[0]: The NP6 chips do not offload a session that a DoS policy matches. Thus the CPU forwards all the traffic of this rule. Match only the traffic to which the limits apply."
    );
    expect(platform.checks(device).filter((finding) => finding.message.startsWith("firewall.flood_limits"))).toEqual([]);
});

test("in a flood limit, Circuit rejects the number of a protocol that has a name", () => {
    const device = firewall([{ if: { in_interface: "sfp-5", protocol: 6 }, limits: { udp: { pps: 20000, then: "drop" } } }]);

    expect(Checks.run([device], undefined).map((finding) => finding.message)).toContain(
        'firewall.flood_limits[0].if.protocol 6 is tcp. Write protocol: "tcp".'
    );
});
