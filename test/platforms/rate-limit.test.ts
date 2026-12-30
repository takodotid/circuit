import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { Migrate } from "../../src/cli/migrate";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

const options = { secrets: false, rollback: 10 };

function device(platform: string, model: string, interfaces: object, more: object = {}): Device {
    const written = {
        name: "edge-01",
        site: "lab",
        platform,
        model,
        connection: { host: "192.0.2.10", user: "netops" },
        system: { users: { root: { role: "admin", password: { secret: "ROOT" } } } },
        switching: { vlans: { hosts: { id: 10 } } },
        interfaces,
        ...more,
    };
    return written as Device;
}

const rateLimits = (found: string[]) => found.filter((field) => field.includes("rate"));

function menu(text: string, name: string): string[] {
    const start = text.indexOf(`${name}\n`);
    return text
        .slice(start, text.indexOf("\n/", start + 1))
        .split("\n")
        .slice(1);
}

const renders = (platform: string, sample: Device) => {
    const adapter = Platforms.get(platform);
    const text = adapter.render(sample);
    expect(adapter.plan(text, text, options).steps).toEqual([]);
    return text;
};

test("RouterOS writes the rate limit of a routed port or a VLAN interface in `/queue simple`, with the input first", () => {
    const sample = device("routeros", "CHR", {
        ethernet: {
            "virtual-2": { addresses: ["192.0.2.1/30"], rate_limit: { input: { cir: "200M", bc: 250_000 }, output: "1.5G" } },
            "virtual-3": { access_vlan: "hosts" },
        },
        vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/30"], rate_limit: { output: "64k" } } },
    });

    expect(rateLimits(Platforms.get("routeros").unsupported(sample))).toEqual([]);
    const text = renders("routeros", sample);
    expect(text).toContain("add bucket-size=0.01/0.1 max-limit=200M/1500M name=ether2-rate-limit target=ether2");
    expect(text).toContain("add max-limit=0/64k name=hosts-rate-limit target=hosts");
});

test("RouterOS rejects a queue that traffic bypasses, and a burst that its bucket cannot contain", () => {
    const sample = device(
        "routeros",
        "CHR",
        {
            ethernet: {
                "virtual-2": { addresses: ["192.0.2.1/30"], rate_limit: { input: { cir: "200M", bc: 1000 } } },
                "virtual-3": { access_vlan: "hosts", rate_limit: { input: "200M" } },
            },
        },
        {
            system: { users: {}, hardware_offload: true },
            firewall: { filter: { forward: { rules: [{ then: "accept", fast_path: true }] } } },
            switching: { vlans: { hosts: { id: 10 } }, acls: { edge: [{ then: "accept", rate: { cir: "1G", bc: 1000 } }] } },
        }
    );

    expect(rateLimits(Platforms.get("routeros").unsupported(sample))).toEqual([
        "interfaces.ethernet.virtual-2.rate_limit with a fast_path rule: The flows of that rule skip the queue. Remove fast_path.",
        "interfaces.ethernet.virtual-2.rate_limit with system.hardware_offload: The traffic that the switch chip routes skips the queue. Limit a VLAN interface with hardware_offload: false.",
        "interfaces.ethernet.virtual-2.rate_limit.input.bc 1000: The burst of RouterOS is a share of the rate in thousandths, up to 10 times the rate. At 200M, write a burst in steps of 25000 bytes, up to 250000000.",
        "interfaces.ethernet.virtual-3.rate_limit on a switched port or LAG: Its queue does not see the traffic that the router routes. Limit the VLAN interface.",
        "interfaces.ethernet.virtual-3.rate_limit with a fast_path rule: The flows of that rule skip the queue. Remove fast_path.",
        "interfaces.ethernet.virtual-3.rate_limit with system.hardware_offload: The traffic that the switch chip routes skips the queue. Limit a VLAN interface with hardware_offload: false.",
        "switching.acls.edge[0].rate.bc: A switch rule accepts a rate, but no burst. Write only the rate.",
    ]);
});

test("RouterOS gives each prefix a rate with a PCQ queue type, by source for input and by destination for output, and the plan is empty", () => {
    const sample = device("routeros", "CHR", {
        ethernet: {
            "virtual-2": { addresses: ["192.0.2.1/30"], rate_limit: { per_prefix: { ipv4: 30, ipv6: 56, output: "1.5M" } } },
            "virtual-3": { access_vlan: "hosts" },
        },
        vlan_interface: {
            hosts: {
                vlan: "hosts",
                addresses: ["198.51.100.1/24"],
                rate_limit: { output: "150k", per_prefix: { ipv4: 32, ipv6: 64, input: "100k", output: "100k" } },
            },
        },
    });

    expect(rateLimits(Platforms.get("routeros").unsupported(sample))).toEqual([]);
    const text = renders("routeros", sample);
    expect(menu(text, "/queue type")).toEqual([
        "add kind=pcq name=ether2-rate-limit-output pcq-classifier=dst-address pcq-rate=1500k pcq-dst-address-mask=30 pcq-dst-address6-mask=56",
        "add kind=pcq name=hosts-rate-limit-input pcq-classifier=src-address pcq-rate=100k pcq-src-address-mask=32 pcq-src-address6-mask=64",
        "add kind=pcq name=hosts-rate-limit-output pcq-classifier=dst-address pcq-rate=100k pcq-dst-address-mask=32 pcq-dst-address6-mask=64",
    ]);
    expect(menu(text, "/queue simple")).toEqual([
        "add name=ether2-rate-limit queue=default-small/ether2-rate-limit-output target=ether2",
        "add max-limit=0/150k name=hosts-rate-limit queue=hosts-rate-limit-input/hosts-rate-limit-output target=hosts",
    ]);

    const printed = `/queue type
add kind=pcq name=ether2-rate-limit-output pcq-classifier=dst-address pcq-dst-address-mask=30 pcq-dst-address6-mask=56 pcq-rate=1500k
add kind=pcq name=hosts-rate-limit-input pcq-classifier=src-address pcq-rate=100k pcq-src-address6-mask=64
add kind=pcq name=hosts-rate-limit-output pcq-classifier=dst-address pcq-dst-address6-mask=64 pcq-rate=100k
/queue simple
add name=ether2-rate-limit queue=default-small/ether2-rate-limit-output target=ether2
add max-limit=0/150k name=hosts-rate-limit queue=hosts-rate-limit-input/hosts-rate-limit-output target=hosts
`;
    const read = text.replace(/\/queue type\n(?:add .*\n)+\/queue simple\n(?:add .*\n)+/, printed);
    expect(read).not.toBe(text);
    expect(Platforms.get("routeros").plan(text, read, options).steps).toEqual([]);
});

test("the other platforms reject `per_prefix`", () => {
    for (const [platform, model, port] of [["raisecom-ros", "RAX721-C-6C48", "10g-1"]] as const) {
        const sample = device(platform, model, {
            ethernet: { [port]: { access_vlan: "hosts", rate_limit: { per_prefix: { ipv4: 32, ipv6: 64, output: "20M" } } } },
        });
        expect(Platforms.get(platform).unsupported(sample)).toContain(
            `interfaces.ethernet.${port}.rate_limit.per_prefix: Circuit does not have this for this platform. Remove it.`
        );
    }
});

test("VRP rejects `per_prefix`, because the CE6855 has no rate for each address", () => {
    const sample = device("vrp", "CE6855-48S6Q-HI", {
        ethernet: { "10g-3": { access_vlan: "hosts", rate_limit: { per_prefix: { ipv4: 32, ipv6: 64, output: "20M" } } } },
    });
    expect(Platforms.get("vrp").unsupported(sample)).toContain(
        "interfaces.ethernet.10g-3.rate_limit.per_prefix: The CE6855 has no rate for each address. Its CAR has one rate for all traffic of a port or of a traffic class. Remove per_prefix."
    );
});

test("Junos polices the input of a switched port, with the numbers that the switch prints", () => {
    const sample = device("junos", "QFX5100-48S-6Q", {
        ethernet: { "10g-3": { access_vlan: "hosts", rate_limit: { input: { cir: "1500M", bc: 250_000 } } } },
    });

    expect(rateLimits(Platforms.get("junos").unsupported(sample))).toEqual([]);
    const text = renders("junos", sample);
    for (const line of [
        "set firewall policer circuit-rate-limit-xe-0-0-2 if-exceeding bandwidth-limit 1500000000",
        "set firewall policer circuit-rate-limit-xe-0-0-2 if-exceeding burst-size-limit 250k",
        "set firewall policer circuit-rate-limit-xe-0-0-2 then discard",
        "set firewall family ethernet-switching filter circuit-rate-limit-xe-0-0-2 term limit then policer circuit-rate-limit-xe-0-0-2",
        "set firewall family ethernet-switching filter circuit-rate-limit-xe-0-0-2 term limit then accept",
        "set interfaces xe-0/0/2 unit 0 family ethernet-switching filter input circuit-rate-limit-xe-0-0-2",
    ])
        expect(text).toContain(line);
});

test("Junos rejects a rate without the burst for its policer, and the limits that have no position in its config", () => {
    const sample = device(
        "junos",
        "QFX5100-48S-6Q",
        {
            ethernet: {
                "10g-3": { access_vlan: "hosts", ingress_acl: "edge", rate_limit: { input: "200M", output: { cir: "200M", bc: 250_000 } } },
                "10g-4": { addresses: ["192.0.2.1/30"], rate_limit: { input: { cir: "200M", bc: 250_000 } } },
            },
            vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/30"], rate_limit: { output: "200M" } } },
        },
        { switching: { vlans: { hosts: { id: 10 } }, acls: { edge: [{ then: "accept", rate: "1G" }] } } }
    );

    expect(rateLimits(Platforms.get("junos").unsupported(sample))).toEqual([
        "interfaces.ethernet.10g-3.rate_limit.input: The port also has ingress_acl, and Junos accepts one filter on a port. Write only one of them.",
        'interfaces.ethernet.10g-3.rate_limit.input: The limit has no bc, and a Junos policer needs a burst. Write { cir: "200M", bc: 250000 }, which is 10 ms at the rate, or use a different burst.',
        "interfaces.ethernet.10g-3.rate_limit.output: On a QFX5100, Junos ignores the shaping-rate of a port. Limit the traffic on its input port, or on the device at the other end.",
        "interfaces.ethernet.10g-4.rate_limit.input: The port or LAG switches no VLAN, and Circuit does not build this there at this time. Remove it.",
        "interfaces.vlan_interface.hosts.rate_limit.output: On a QFX5100, Junos ignores the shaping-rate of a port. Limit the traffic on its input port, or on the device at the other end.",
        'switching.acls.edge[0].rate: The limit has no bc, and a Junos policer needs a burst. Write { cir: "1G", bc: 1250000 }, which is 10 ms at the rate, or use a different burst.',
    ]);
});

test("FortiOS shapes each interface with shared shapers and four shaping policies, as a FG-3700D printed them", () => {
    const sample = device("fortios", "FG-3700D", {
        ethernet: { "10g-28": { addresses: ["192.0.2.1/30"], rate_limit: { input: "200M", output: "1500M" } } },
    });

    expect(rateLimits(Platforms.get("fortios").unsupported(sample))).toEqual([]);
    const printed = `config firewall shaper traffic-shaper
    edit "rate-limit-port32-in"
        set maximum-bandwidth 200
        set bandwidth-unit mbps
    next
    edit "rate-limit-port32-out"
        set maximum-bandwidth 1500
        set bandwidth-unit mbps
    next
end
config firewall shaping-policy
    edit 1
        set name "rate-limit-port32-from"
        set service "ALL"
        set srcintf "port32"
        set dstintf "any"
        set traffic-shaper "rate-limit-port32-in"
        set traffic-shaper-reverse "rate-limit-port32-out"
        set srcaddr "all"
        set dstaddr "all"
    next
    edit 2
        set name "rate-limit-port32-to"
        set service "ALL"
        set srcintf "any"
        set dstintf "port32"
        set traffic-shaper "rate-limit-port32-out"
        set traffic-shaper-reverse "rate-limit-port32-in"
        set srcaddr "all"
        set dstaddr "all"
    next
    edit 3
        set name "rate-limit-port32-from-v6"
        set ip-version 6
        set service "ALL"
        set srcintf "port32"
        set dstintf "any"
        set traffic-shaper "rate-limit-port32-in"
        set traffic-shaper-reverse "rate-limit-port32-out"
        set srcaddr6 "all"
        set dstaddr6 "all"
    next
    edit 4
        set name "rate-limit-port32-to-v6"
        set ip-version 6
        set service "ALL"
        set srcintf "any"
        set dstintf "port32"
        set traffic-shaper "rate-limit-port32-out"
        set traffic-shaper-reverse "rate-limit-port32-in"
        set srcaddr6 "all"
        set dstaddr6 "all"
    next
end
`;
    const fortios = Platforms.get("fortios");
    const text = renders("fortios", sample);
    const sections = (all: string) =>
        all.slice(all.indexOf("config firewall shaper traffic-shaper"), all.indexOf("config firewall local-in-policy"));
    const read = text.replace(sections(text), printed);
    expect(fortios.plan(text, read, options).steps).toEqual([]);

    const factory = `config firewall shaper traffic-shaper
    edit "shared-1M-pipe"
        set maximum-bandwidth 1024
    next
end
`;
    const without = fortios.render({ ...sample, interfaces: { ethernet: { "10g-28": { addresses: ["192.0.2.1/30"] } } } } as Device);
    const removals = fortios
        .plan(without, without.replace(sections(without), printed + factory), options)
        .steps.flatMap((step) => step.send);
    expect(removals.filter((line) => line.startsWith("delete"))).toEqual([
        "delete 1",
        "delete 2",
        "delete 3",
        "delete 4",
        'delete "rate-limit-port32-in"',
        'delete "rate-limit-port32-out"',
    ]);
});

test("FortiOS rejects a burst, and a rate that is not an integer in kbit/s", () => {
    const sample = device("fortios", "FG-3700D", {
        ethernet: { "10g-28": { addresses: ["192.0.2.1/30"], rate_limit: { input: { cir: "200M", bc: 250_000 }, output: "1.5k" } } },
    });

    expect(rateLimits(Platforms.get("fortios").unsupported(sample))).toEqual([
        "interfaces.ethernet.10g-28.rate_limit.input.bc: The shaper of a FortiGate has no burst setting. Write only the rate.",
        "interfaces.ethernet.10g-28.rate_limit.output: FortiOS accepts only an integer rate in kbit/s. Write a different rate.",
    ]);
});

test("VRP polices a port through a CAR profile, only with `--experimental`", () => {
    const vrp = device("vrp", "CE6855-48S6Q-HI", {
        ethernet: { "10g-3": { access_vlan: "hosts", rate_limit: { input: { cir: "200M", bc: 250_000 }, output: "1.5G" } } },
        vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/30"], rate_limit: { input: "200M" } } },
    });

    expect(rateLimits(Platforms.get("vrp").unsupported(vrp))).toEqual([
        "interfaces.vlan_interface.hosts.rate_limit on a VLAN interface: Circuit cannot do this on VRP at this time. Remove rate_limit.",
    ]);
    expect(Platforms.get("vrp").experimental?.(vrp)).toEqual(["interfaces.ethernet.10g-3.rate_limit"]);
    const text = Platforms.get("vrp").render(vrp);
    expect(text).toContain("qos car rate-limit-10g-3 cir 200000 kbps cbs 250000 bytes");
    expect(text).toContain(
        "interface 10GE1/0/3\n port default vlan 10\n qos lr cir 1500000 kbps outbound\n qos car inbound rate-limit-10g-3\n#"
    );
});

test("VRP writes a burst in bytes as the switch prints it, and replaces a CAR profile without its removal", () => {
    const limited = (rateLimit: object) =>
        Platforms.get("vrp").render(device("vrp", "CE6855-48S6Q-HI", { ethernet: { "10g-48": { rate_limit: rateLimit } } }));
    const burst = limited({ input: { cir: "200M", bc: 250_000 }, output: { cir: "100M", bc: 125_000 } });
    const rate = limited({ input: "200M", output: "100M" });

    expect(burst).toContain("qos car rate-limit-10g-48 cir 200000 kbps cbs 250000 bytes\n");
    expect(burst).toContain(" qos lr cir 100000 kbps cbs 125000 bytes outbound\n qos car inbound rate-limit-10g-48\n");
    expect(rate).toContain("qos car rate-limit-10g-48 cir 200000 kbps\n");
    const change = Platforms.get("vrp").plan(rate, burst, options).steps;
    expect(change.flatMap((step) => step.send)).toEqual([
        "qos car rate-limit-10g-48 cir 200000 kbps",
        "interface 10GE1/0/48",
        "undo qos lr outbound",
        "qos lr cir 100000 kbps outbound",
        "quit",
    ]);
});

test("VRP removes a CAR profile only after the port releases it", () => {
    const render = (port: object) => Platforms.get("vrp").render(device("vrp", "CE6855-48S6Q-HI", { ethernet: { "10g-48": port } }));
    const steps = Platforms.get("vrp").plan(render({ description: "Spare" }), render({ rate_limit: { input: "200M" } }), options).steps;
    const titles = steps.map((step) => step.title);

    expect(titles.indexOf("CAR profiles no longer used")).toBeGreaterThan(titles.indexOf("interface 10GE1/0/48"));
    expect(steps.find((step) => step.title === "interface 10GE1/0/48")!.send).toContain("undo qos car inbound");
    expect(steps.find((step) => step.title === "CAR profiles no longer used")!.send).toEqual(["undo qos car rate-limit-10g-48"]);
    expect(steps.filter((step) => step.title !== "CAR profiles no longer used").flatMap((step) => step.send)).not.toContain(
        "undo qos car rate-limit-10g-48"
    );
});

test("Raisecom ROS writes a rate limit in kbit/s, and uses the burst of the switch when the config has none, as a RAX721 printed them", () => {
    const raisecom = device("raisecom-ros", "RAX721-C-6C48", {
        ethernet: { "10g-1": { access_vlan: "hosts", rate_limit: { input: "200M", output: { cir: "200M", bc: 250_000 } } } },
        lag: { uplink: { trunk_vlans: ["hosts"], rate_limit: { input: "1G" } } },
        vlan_interface: { hosts: { vlan: "hosts", addresses: ["198.51.100.1/30"], rate_limit: { input: "200M" } } },
    });

    expect(rateLimits(Platforms.get("raisecom-ros").unsupported(raisecom))).toEqual([
        "interfaces.vlan_interface.hosts.rate_limit: A rate limit on this platform is only for ports and LAGs. Remove rate_limit.",
    ]);
    const text = Platforms.get("raisecom-ros").render(raisecom);
    expect(text).toContain(
        "interface tengigabitethernet 1/3/1\nswitchport access vlan 10\nrate-limit ingress cir 200000\nrate-limit egress cir 200000 cbs 250\n!"
    );
    expect(text).toContain(
        "interface port-channel 1\nswitchport trunk allowed vlan 10\nswitchport mode trunk\nrate-limit ingress cir 1000000\n!"
    );
});

test("validate finds an empty rate limit, a value out of range, a limit on a LAG member, and a limit together with shaping", () => {
    const sample = device("routeros", "CHR", {
        ethernet: {
            "virtual-2": { addresses: ["192.0.2.1/30"], rate_limit: {} },
            "virtual-3": { addresses: ["198.51.100.1/30"], rate_limit: { input: "0M", output: { cir: "1G", bc: 1.5 } } },
            "virtual-4": { addresses: ["203.0.113.1/30"], shaping: { algorithm: "cake", mbps: 100 }, rate_limit: { output: "100M" } },
            "virtual-5": { in_lag: "uplink", rate_limit: { input: "1G" } },
            "virtual-6": { addresses: ["203.0.113.9/30"], rate_limit: { per_prefix: { ipv4: 33, ipv6: 0, output: "0k" } } },
            "virtual-7": { addresses: ["203.0.113.13/30"], rate_limit: { per_prefix: { ipv4: 32, ipv6: 64 } } },
            "virtual-8": {
                addresses: ["203.0.113.17/30"],
                shaping: { algorithm: "cake", mbps: 100 },
                rate_limit: { per_prefix: { ipv4: 32, ipv6: 64, output: "20M" } },
            },
        },
        lag: { uplink: { addresses: ["203.0.113.5/30"] } },
    });

    const messages = Checks.run([sample], undefined).map((finding) => finding.message);
    expect(messages.filter((message) => message.includes("rate_limit"))).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.virtual-2.rate_limit is empty. Write one or more of input, output, and per_prefix.",
            "interfaces.ethernet.virtual-3.rate_limit.input 0M is not a rate of more than 0, such as 200M, 1.5G, or 64k.",
            "interfaces.ethernet.virtual-3.rate_limit.output.bc 1.5 is not an integer of 1 or more, in bytes.",
            "interfaces.ethernet.virtual-4.rate_limit.output is set with shaping, but each of them limits the output. Remove one of them.",
            "interfaces.ethernet.virtual-5.rate_limit is on a member of uplink. Write it on the LAG.",
            "interfaces.ethernet.virtual-6.rate_limit.per_prefix.output 0k is not a rate of more than 0, such as 200M, 1.5G, or 64k.",
            "interfaces.ethernet.virtual-6.rate_limit.per_prefix.ipv4 33 is not a prefix length from 1 to 32. To limit each address, write 32.",
            "interfaces.ethernet.virtual-6.rate_limit.per_prefix.ipv6 0 is not a prefix length from 1 to 128. To limit each address, write 128.",
            "interfaces.ethernet.virtual-7.rate_limit.per_prefix has no rate. Write one or more of input and output.",
            "interfaces.ethernet.virtual-8.rate_limit.per_prefix.output is set with shaping, but each of them limits the output. Remove one of them.",
        ])
    );
});

test("`circuit migrate` writes the burst that Circuit 0.x gave to a rate on Junos", () => {
    const rule = { action: "accept", match: { protocol: "icmp" }, rate: "2M" };
    const migrated = (platform: string) =>
        Migrate.device(
            { name: "sw-01", platform, model: "QFX5100-48S-6Q", connection: { host: "192.0.2.10" }, acls: { edge: [rule] } },
            "site-1",
            () => ""
        ).switching.acls.edge[0].rate;

    expect(migrated("junos")).toEqual({ cir: "2M", bc: 2500 });
    expect(migrated("routeros")).toBe("2M");
});
