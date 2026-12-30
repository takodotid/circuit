// The NP6 chips' anomaly checks and host protection engine on FortiOS. The device's answers copy tako-fwl-01 (FG-3700D, 6.2.2), whose four chips were at the factory's settings.

import { expect, test } from "bun:test";
import type { CpuProtection, Device } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10 };

const CHIPS = ["np6_0", "np6_1", "np6_2", "np6_3"];

/** `show system np6` on the factory's settings: each chip, and nothing in it. */
const FACTORY = ["config system np6", ...CHIPS.flatMap((chip) => [`    edit "${chip}"`, "    next"]), "end"].join("\n");

const firewall: Device = {
    name: "fw-01",
    site: "lab",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "127.0.0.1", user: "netops" },
    system: { users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } } },
    interfaces: { ethernet: { "10g-1": { description: "Upstream", addresses: ["203.0.113.2/30"] } } },
};

/** What the device runs: the render of a firewall without either key, with its NP6 section as `show` printed it. */
function running(np6 = FACTORY): string {
    return platform.render(firewall).replace("config system np6\nend", np6);
}

/** Every kind at the engine's largest limit, so nothing is dropped. */
const UNLIMITED: CpuProtection = Object.fromEntries(
    ["tcp_syn", "tcp", "udp", "icmp", "sctp", "esp", "fragments", "other_ip", "arp", "other_l2"].map((kind) => [
        kind,
        { pps: 4_000_000_000 },
    ])
);

test("a config without either key plans nothing against the factory's chips, and never deletes a chip", () => {
    expect(platform.render(firewall)).toContain("config system np6\nend");
    expect(platform.plan(platform.render(firewall), running(), options).steps).toEqual([]);
});

test("cpu_protection writes every chip's limits, then starts the engine", () => {
    const device = {
        ...firewall,
        system: { ...firewall.system, cpu_protection: { tcp_syn: { pps: 1_000_000 }, udp: { pps: 5_000_000 } } },
    };
    const plan = platform.plan(platform.render(device), running(), options);

    expect(plan.steps.map((step) => step.send)).toEqual([
        [
            "config system np6",
            ...CHIPS.flatMap((chip) => [
                `edit "${chip}"`,
                "config hpe",
                // UDP's limit is the factory's, which the device doesn't print.
                "set tcpsyn-max 1000000",
                "set enable-shaper enable",
                "end",
                "next",
            ]),
            "end",
        ],
    ]);
});

test("a chip's settings the config doesn't hold go back to the factory's, the engine first", () => {
    const device = { ...firewall, system: { ...firewall.system, cpu_protection: UNLIMITED } };
    const held = platform.render(device).match(/config system np6\n[\s\S]*?\nend/)![0];

    // What the device printed with every limit at the largest.
    expect(platform.plan(platform.render(device), running(held), options).steps).toEqual([]);

    const back = platform.plan(platform.render(firewall), running(held), options).steps.map((step) => step.send);
    expect(back).toEqual([
        [
            "config system np6",
            ...CHIPS.flatMap((chip) => [
                `edit "${chip}"`,
                "config hpe",
                "unset enable-shaper",
                ...[
                    "l2-others-max",
                    "arp-max",
                    "ip-others-max",
                    "ip-frag-max",
                    "esp-max",
                    "sctp-max",
                    "icmp-max",
                    "udp-max",
                    "tcp-max",
                    "tcpsyn-max",
                ].map((key) => `unset ${key}`),
                "end",
                "next",
            ]),
            "end",
        ],
    ]);
});

test("an anomaly check set by hand on one chip goes back to the factory's", () => {
    const hand = FACTORY.replace(
        '    edit "np6_1"\n    next',
        '    edit "np6_1"\n        config fp-anomaly\n            set ipv6-optendpid drop\n        end\n    next'
    );

    expect(platform.plan(platform.render(firewall), running(hand), options).steps.map((step) => step.send)).toEqual([
        ["config system np6", 'edit "np6_1"', "config fp-anomaly", "unset ipv6-optendpid", "end", "next", "end"],
    ]);
});

test("malformed drops what breaks a protocol's rules, and leaves legal packets and other protocols as the factory set them", () => {
    const device = { ...firewall, firewall: { malformed: "drop" as const } };
    const sent = platform.plan(platform.render(device), running(), options).steps.flatMap((step) => step.send);
    const chip = sent.slice(sent.indexOf('edit "np6_0"'), sent.indexOf('edit "np6_1"'));

    expect(chip).toEqual([
        'edit "np6_0"',
        "config fp-anomaly",
        ...[
            "tcp-syn-fin",
            "tcp-fin-noack",
            "tcp-fin-only",
            "tcp-no-flag",
            "tcp-land",
            "udp-land",
            "icmp-land",
            "ipv4-land",
            "ipv6-land",
            "ipv6-saddr-err",
            "ipv6-daddr-err",
            "ipv6-optinvld",
            "ipv4-optlsrr",
            "ipv4-optssrr",
            "ipv4-optrr",
            "ipv4-optstream",
            "ipv4-opttimestamp",
            "ipv6-optendpid",
        ].map((anomaly) => `set ${anomaly} drop`),
        "end",
        "next",
    ]);
    for (const left of ["tcp-syn-data", "icmp-frag", "tcp-winnuke", "ipv4-proto-err", "ipv6-proto-err", "ipv4-unknopt", "ipv6-optralert"])
        expect(sent.join("\n")).not.toContain(`set ${left} `);
});

test("in multi-VDOM mode the chips are global", () => {
    const device: Device = {
        ...firewall,
        system: { ...firewall.system, cpu_protection: { arp: { pps: 100_000 } }, vdoms: { management: { name: "mgmt", interfaces: [] } } },
    };
    const current = platform
        .render({ ...device, system: { ...device.system, cpu_protection: undefined } })
        .replace("config system np6\nend", FACTORY);
    const step = platform.plan(platform.render(device), current, options).steps.find((one) => one.title === "system np6")!;

    expect(step.send.slice(0, 4)).toEqual(["config global", "config system np6", 'edit "np6_0"', "config hpe"]);
});

// Seen on tako-fwl-01: np6_3 alone starved the CPU, for a cause nobody knows.
test("cpu_protection warns that a chip may cut the CPU off, and stays experimental", () => {
    const device = { ...firewall, system: { ...firewall.system, cpu_protection: { arp: { pps: 100_000 } } } };

    expect(platform.checks(device).map(({ level, message }) => `${level} ${message}`)).toEqual([
        expect.stringMatching(/^warning system\.cpu_protection: .* The cause is unknown\./),
    ]);
    expect(platform.experimental(device)).toEqual(["system.cpu_protection"]);
    expect(platform.checks(firewall)).toEqual([]);
});

test("a limit the engine doesn't take is refused", () => {
    const device = { ...firewall, system: { ...firewall.system, cpu_protection: { icmp: { pps: 5000 }, udp: { pps: 1.5 } } } };

    expect(platform.unsupported(device)).toEqual([
        "system.cpu_protection.icmp.pps 5000, a whole number from 10000 to 4000000000",
        "system.cpu_protection.udp.pps 1.5, a whole number from 10000 to 4000000000",
    ]);
});
