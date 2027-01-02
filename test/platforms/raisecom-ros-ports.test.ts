import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, Lag, Port } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("raisecom-ros");
const coreSwitch = Fixtures.device("platforms--example-core-switch");
const options = { secrets: false, rollback: 0 };

const PORT = "interface tengigabitethernet 1/3/12";
const LAG = "interface port-channel 8";

const BEFORE = `${PORT}
portswitch
shutdown
speed auto
duplex auto
!
`;

const PRINTED_1 = `${PORT}
portswitch
description proof
shutdown
switchport access vlan 3999
rate-limit ingress cir 10000
rate-limit egress cir 20000 cbs 100
ip dhcp snooping trust
lldp disable
spanning-tree rootguard enable
spanning-tree edged-port force-true
spanning-tree instance 0 priority 64
speed auto
duplex auto
storm-control mode pps
storm-control broadcast pps 500
storm-control dlf pps 300
!
${LAG}
rate-limit ingress cir 10000
rate-limit egress cir 20000 cbs 100
!
`;

const PRINTED_2 = `${PORT}
portswitch
description proof
shutdown
switchport access vlan 3999
rate-limit ingress cir 10000
rate-limit egress cir 30000
ip dhcp snooping trust
lldp disable
spanning-tree rootguard enable
spanning-tree edged-port force-false
spanning-tree instance 0 priority 32
dot1q-tunnel
speed auto
duplex auto
storm-control mode pps
storm-control broadcast pps 400
!
${LAG}
rate-limit ingress cir 5000
!
`;

const ROUND_1: Port = {
    description: "proof",
    access_vlan: "proof",
    lldp: false,
    stp: { edge: true, priority: 64, guard: "root" },
    storm_control: { broadcast: { pps: 500 }, unknown_unicast: { pps: 300 } },
    rate_limit: { input: "10M", output: { cir: "20M", bc: 100_000 } },
    dhcp_trusted: true,
};
const LAG_1: Lag = { id: 8, rate_limit: { input: "10M", output: { cir: "20M", bc: 100_000 } } };

const ROUND_2: Port = {
    description: "proof",
    qinq_vlan: "proof",
    lldp: false,
    stp: { edge: false, priority: 32, guard: "root" },
    storm_control: { broadcast: { pps: 400 } },
    rate_limit: { input: { cir: "10M", bc: 1_250_000 }, output: "30M" },
    dhcp_trusted: true,
};
const LAG_2: Lag = { id: 8, rate_limit: { input: "5M" } };

function device(ports: Record<string, Port>, lags: Record<string, Lag> = {}, switching: Device["switching"] = {}): Device {
    return {
        ...coreSwitch,
        switching: { ...coreSwitch.switching, vlans: { ...coreSwitch.switching?.vlans, proof: { id: 3999 } }, ...switching },
        interfaces: { ...coreSwitch.interfaces, ethernet: ports, lag: lags },
    } as Device;
}

function blocks(config: string): string {
    const lines = config.split("\n");
    const block = (header: string) => {
        const at = lines.indexOf(header);
        return at === -1 ? [] : lines.slice(at, lines.indexOf("!", at) + 1);
    };
    const port = block(PORT);
    if (!port.includes("shutdown")) port.splice(1, 0, "shutdown");
    return `${[...port, ...block(LAG)].join("\n")}\n`;
}

const sent = (desired: string, current: string) => platform.plan(desired, current, options).steps.flatMap((step) => step.send);

test("each port setting agrees with the output of the switch, and the next plan is empty", () => {
    const first = device({ "sfp-12": ROUND_1 }, { proof: LAG_1 });
    expect(platform.unsupported(first)).toEqual([]);
    expect(sent(blocks(platform.render(first)), PRINTED_1)).toEqual([]);

    const second = device({ "sfp-12": ROUND_2 }, { proof: LAG_2 });
    expect(platform.unsupported(second)).toEqual([]);
    expect(sent(blocks(platform.render(second)), PRINTED_2)).toEqual([]);
});

test("the plan adds port settings, changes them, and removes all of them", () => {
    expect(sent(blocks(platform.render(device({ "sfp-12": ROUND_1 }, { proof: LAG_1 }))), BEFORE)).toEqual([
        LAG,
        "rate-limit ingress cir 10000",
        "rate-limit egress cir 20000 cbs 100",
        "exit",
        PORT,
        "portswitch",
        "description proof",
        "switchport access vlan 3999",
        "lldp disable",
        "spanning-tree edged-port force-true",
        "spanning-tree instance 0 priority 64",
        "spanning-tree rootguard enable",
        "storm-control mode pps",
        "storm-control broadcast pps 500",
        "storm-control dlf pps 300",
        "rate-limit ingress cir 10000",
        "rate-limit egress cir 20000 cbs 100",
        "ip dhcp snooping trust",
        "exit",
    ]);

    expect(sent(blocks(platform.render(device({ "sfp-12": ROUND_2 }, { proof: LAG_2 }))), PRINTED_1)).toEqual([
        LAG,
        "no rate-limit egress",
        "rate-limit ingress cir 5000",
        "exit",
        PORT,
        "no storm-control dlf",
        "no rate-limit egress",
        "dot1q-tunnel",
        "spanning-tree edged-port force-false",
        "spanning-tree instance 0 priority 32",
        "storm-control broadcast pps 400",
        "rate-limit egress cir 30000",
        "exit",
    ]);

    expect(sent(`${PORT}\nshutdown\n!\n`, PRINTED_2)).toEqual([
        PORT,
        "no storm-control broadcast",
        "storm-control mode kbps",
        "no dot1q-tunnel",
        "no spanning-tree instance 0 priority",
        "spanning-tree edged-port auto",
        "spanning-tree rootguard disable",
        "lldp enable",
        "no ip dhcp snooping trust",
        "no rate-limit egress",
        "no rate-limit ingress",
        "no switchport access vlan",
        "no description",
        "exit",
        "no interface port-channel 8",
    ]);
});

test("a rate is in full kbit/s to the port speed, and a burst is in full kB to 4096 kB", () => {
    const limited = device({
        "sfp-1": { access_vlan: "servers", rate_limit: { input: { cir: "1G", bc: 4_096_000 }, output: { cir: "1G", bc: 2_000_000 } } },
    });
    expect(platform.render(limited)).toContain("rate-limit ingress cir 1000000\nrate-limit egress cir 1000000 cbs 2000\n");

    const wrong = device({
        "sfp-1": { access_vlan: "servers", rate_limit: { input: "1500.5k", output: "20G" } },
        "sfp-2": { access_vlan: "servers", rate_limit: { input: { cir: "1G", bc: 1500 }, output: { cir: "1G", bc: 5_000_000 } } },
    });
    expect(platform.unsupported(wrong)).toEqual([
        "interfaces.ethernet.sfp-1.rate_limit.input: The rate must be an integer in kbit/s. Write a different rate.",
        "interfaces.ethernet.sfp-1.rate_limit.output 20G: The platform rejects a rate above the speed of the port. Write a lower rate.",
        "interfaces.ethernet.sfp-2.rate_limit.input.bc 1500: The burst must be in steps of 1000 bytes, from 1000 to 4096000. Write a value in this range.",
        "interfaces.ethernet.sfp-2.rate_limit.output.bc 5000000: The burst must be in steps of 1000 bytes, from 1000 to 4096000. Write a value in this range.",
    ]);

    const onVlan = { ...coreSwitch.interfaces?.vlan_interface?.["management"], vlan: "management", rate_limit: { input: "10M" } };
    const vlanLimited = { ...limited, interfaces: { ...limited.interfaces, vlan_interface: { management: onVlan } } } as Device;
    expect(platform.unsupported(vlanLimited)).toContain(
        "interfaces.vlan_interface.management.rate_limit: A rate limit on this platform is only for ports and LAGs. Remove rate_limit."
    );
});

test("storm control accepts broadcast and unknown unicast from 1 to 262143 pps", () => {
    const stormy = device({
        "sfp-1": { access_vlan: "servers", storm_control: { broadcast: { percent: 1 }, unknown_unicast: { pps: 262_144 } } },
        "sfp-2": { access_vlan: "servers", storm_control: { multicast: { pps: 1000 } } },
    });
    expect(platform.unsupported(stormy)).toEqual([
        "interfaces.ethernet.sfp-1.storm_control.broadcast.percent: The platform accepts only pps. Write pps.",
        "interfaces.ethernet.sfp-1.storm_control.unknown_unicast 262144 pps: The platform accepts 1 to 262143. Write a value in this range.",
        "interfaces.ethernet.sfp-2.storm_control.multicast: It is not known if the platform limits all multicast or only unknown groups. Remove multicast.",
    ]);
});

test("LLDP runs on the ports and LAGs of the list, and Circuit disables it on the other ports", () => {
    const listed = device(
        {
            "sfp-1": { access_vlan: "servers" },
            "sfp-2": { access_vlan: "servers" },
            "sfp-25": { in_lag: "uplink" },
            "sfp-26": { in_lag: "uplink", description: "second" },
        },
        { uplink: { trunk_vlans: ["servers"] } },
        { lldp: { interfaces: ["sfp-1", "uplink"] } }
    );
    const rendered = platform.render(listed);

    expect(platform.unsupported(listed)).toEqual([]);
    expect(rendered).toContain("\nlldp enable\n");
    expect(rendered).toContain("interface tengigabitethernet 1/3/1\nswitchport access vlan 20\n!");
    expect(rendered).toContain("interface tengigabitethernet 1/3/2\nswitchport access vlan 20\nlldp disable\n!");
    expect(rendered).toContain("interface twenty-fivegige 1/2/2\ndescription second\nport-channel 1\n!");

    const alone = device({ "sfp-1": { access_vlan: "servers", lldp: true }, "sfp-2": { access_vlan: "servers" } }, {}, { lldp: undefined });
    expect(platform.render(alone)).toContain("\nlldp enable\n");
    expect(platform.render(alone)).toContain("interface tengigabitethernet 1/3/2\nswitchport access vlan 20\nlldp disable\n!");

    const onVlan = device({}, {}, { lldp: { interfaces: ["management"] } });
    expect(platform.unsupported(onVlan)).toContain(
        "switching.lldp.interfaces management: LLDP runs only on ports and LAGs on this platform. Remove this interface."
    );
});

test("a port must have the spanning tree of the switch, and Circuit rejects its cost", () => {
    const off = device({ "sfp-1": { access_vlan: "servers", stp: { edge: true, cost: 2000 } } }, {}, { stp: undefined });
    expect(platform.unsupported(off)).toEqual([
        "interfaces.ethernet.sfp-1.stp without switching.stp: A port on this platform runs spanning tree only with switching.stp. Write switching.stp, or remove stp.",
        "interfaces.ethernet.sfp-1.stp.cost: The platform has one path cost in the MST region and a different one outside it. Remove cost.",
    ]);
});

test("BPDU guard is one experimental setting of the switch, and each spanning tree port must have the edge field", () => {
    const guarded = device(
        {
            "sfp-1": { access_vlan: "servers", stp: { edge: true, bpdu_guard: true } },
            "sfp-2": { access_vlan: "servers", stp: { edge: false } },
            "sfp-3": { trunk_vlans: ["servers"], stp: false },
        },
        {},
        { stp: {} }
    );
    expect(platform.render(guarded)).toContain("spanning-tree enable\nspanning-tree bpduguard enable\n");
    expect(platform.unsupported(guarded)).toEqual([]);
    expect(platform.experimental?.(guarded)).toEqual(["interfaces.ethernet.sfp-1.stp.bpdu_guard"]);

    const unsaid = device(
        {
            "sfp-1": { access_vlan: "servers", stp: { edge: true, bpdu_guard: true } },
            "sfp-2": { access_vlan: "servers" },
            "sfp-4": { access_vlan: "servers", stp: { edge: true } },
        },
        { uplink: { trunk_vlans: ["servers"] } },
        { stp: {} }
    );
    expect(platform.unsupported(unsaid)).toEqual([
        "interfaces.ethernet.sfp-2.stp with BPDU guard: BPDU guard disables each port that the switch finds to be an edge port. Write edge: true or edge: false.",
        "interfaces.ethernet.sfp-4.stp without bpdu_guard: The platform guards all edge ports or none of them. Write bpdu_guard on each edge port.",
        "interfaces.lag.uplink with BPDU guard: BPDU guard on this platform is for the full switch, and it disables each LAG that the switch finds to be an edge port. Circuit does not set edge on a LAG on Raisecom ROS at this time. Remove bpdu_guard from all ports.",
    ]);
});

test("DHCP snooping is experimental, and Circuit enables it after the trusted ports", () => {
    const snooping = device(
        { "sfp-1": { access_vlan: "servers" }, "sfp-2": { trunk_vlans: ["servers"], dhcp_trusted: true } },
        {},
        { dhcp_snooping: true }
    );
    expect(platform.unsupported(snooping)).toEqual([]);
    expect(platform.experimental?.(snooping)).toEqual(["switching.dhcp_snooping", "interfaces.ethernet.sfp-2.dhcp_trusted"]);

    const plain = platform.render(device({ "sfp-1": { access_vlan: "servers" }, "sfp-2": { trunk_vlans: ["servers"] } }));
    const steps = sent(platform.render(snooping), plain);
    expect(steps.indexOf("ip dhcp snooping")).toBeGreaterThan(steps.indexOf("ip dhcp snooping trust"));
    expect(steps.at(-1)).toBe("ip dhcp snooping");
});

test("services.ntp_server writes no line, and system.ntp without it gives a warning", () => {
    const serving = { ...coreSwitch, services: { ntp_server: true } } as Device;
    expect(platform.unsupported(serving)).toEqual([]);
    expect(platform.render(serving)).toBe(platform.render(coreSwitch));
    expect(Checks.run([serving], undefined).filter((finding) => finding.level === "warning")).toEqual([]);

    expect(Checks.run([coreSwitch], undefined).map((finding) => finding.message)).toContain(
        "system.ntp: the switch also replies to time queries from other hosts, and Raisecom ROS has no setting that stops this. Write services.ntp_server: true to show that you accept it"
    );

    const noClient = { ...serving, system: { ...coreSwitch.system, ntp: undefined } } as Device;
    expect(platform.unsupported(noClient)).toContain(
        "services.ntp_server without system.ntp: The switch replies to time queries only while it gets the time from servers. Write system.ntp.servers."
    );
});

test("Circuit rejects SSH keys, because the switch has no user for a key", () => {
    const keyed = {
        ...coreSwitch,
        system: {
            ...coreSwitch.system,
            users: { operator: { role: "admin", password: { secret: "P" }, ssh_keys: ["ssh-ed25519 AAAA operator"] } },
        },
    } as Device;
    expect(platform.unsupported(keyed)).toEqual([
        "system.users.operator.ssh_keys: A key on this platform belongs to no user, and one setting disables password logins for all users. Remove ssh_keys.",
    ]);
});
