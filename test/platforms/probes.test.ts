import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, Probe } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

function probing(fixture: string, probes: Record<string, Probe>): Device {
    const device = Fixtures.device(fixture);
    return { ...device, monitoring: { ...device.monitoring, probes } };
}

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

const PROBES: Record<string, Probe> = {
    "to-b": { target: "192.0.2.2", interval: 5 },
    "from-src": { target: "192.0.2.2", interval: 90, source_address: "192.0.2.1" },
    "in-vrf": { target: "192.0.2.6", interval: 3600, vrf: "lab" },
    v6: { target: "2001:0db8:0:1:0:0:0:2", interval: 10, source_address: "2001:db8:0:1::1" },
};

test("a probe pings an address from an address of the same family, at an interval in full seconds", () => {
    const device = probing("platforms--example-router", {
        half: { target: "192.0.2.2", interval: 1.5 },
        none: { target: "192.0.2.256", interval: 0 },
        mixed: { target: "2001:db8::2", interval: 10, source_address: "192.0.2.1" },
    });
    const found = Checks.run([device], undefined)
        .map((finding) => finding.message)
        .filter((message) => message.startsWith("monitoring.probes"));

    expect(found).toEqual([
        "monitoring.probes.half.interval 1.5 is not an integer of 1 or more, in seconds.",
        "monitoring.probes.none.target: '192.0.2.256' is not an address.",
        "monitoring.probes.none.interval 0 is not an integer of 1 or more, in seconds.",
        "monitoring.probes.mixed.source_address 192.0.2.1 and target 2001:db8::2 are of different families. Write two IPv4 addresses or two IPv6 addresses.",
    ]);
});

test("RouterOS writes each probe as a Netwatch ICMP probe, and the plan against the config that a CHR printed is empty", () => {
    const routeros = Platforms.get("routeros");
    const device = probing("platforms--example-router", PROBES);
    const desired = routeros.render(device);

    expect(desired).toContain(
        [
            "/tool netwatch",
            "add host=192.0.2.2 interval=5s name=to-b type=icmp",
            "add host=192.0.2.2 interval=1m30s name=from-src src-address=192.0.2.1 type=icmp",
            "add host=192.0.2.6@lab interval=1h name=in-vrf type=icmp",
            "add host=2001:db8:0:1::2 interval=10s name=v6 src-address=2001:db8:0:1::1 type=icmp",
        ].join("\n")
    );
    expect(routeros.unsupported(device)).toEqual(routeros.unsupported(Fixtures.device("platforms--example-router")));

    const waiting = "# Warning: probe waiting startup-delay=5m; 4m33s remaining";
    const printed = desired.replace(/^(add host=.* type=icmp)$/gm, `${waiting}\n$1`);
    expect(sent("routeros", desired, printed)).toEqual([]);

    const sourced = desired.replace(
        "add host=192.0.2.2 interval=5s name=to-b",
        "add host=192.0.2.2 interval=5s name=to-b src-address=192.0.2.9"
    );
    expect(sent("routeros", desired, sourced)).toEqual(["/tool netwatch unset [ find name=to-b ] src-address"]);

    const gone = routeros.render(Fixtures.device("platforms--example-router"));
    expect(sent("routeros", gone, desired).filter((line) => line.startsWith("/tool netwatch"))).toEqual([
        "/tool netwatch remove [ find name=to-b ]",
        "/tool netwatch remove [ find name=from-src ]",
        "/tool netwatch remove [ find name=in-vrf ]",
        "/tool netwatch remove [ find name=v6 ]",
    ]);
});

test("Junos writes each probe as an RPM test with the owner circuit, with `--experimental`, and the plan against the candidate is empty", () => {
    const junos = Platforms.get("junos");
    const device = probing("platforms--example-aggregation-switch", PROBES);
    const desired = junos.render(device);
    const tests = desired.split("\n").filter((line) => line.startsWith("set services rpm "));

    expect(tests).toEqual([
        "set services rpm probe circuit test to-b probe-type icmp-ping",
        "set services rpm probe circuit test to-b target address 192.0.2.2",
        "set services rpm probe circuit test to-b test-interval 5",
        "set services rpm probe circuit test from-src probe-type icmp-ping",
        "set services rpm probe circuit test from-src target address 192.0.2.2",
        "set services rpm probe circuit test from-src test-interval 90",
        "set services rpm probe circuit test from-src source-address 192.0.2.1",
        "set services rpm probe circuit test in-vrf probe-type icmp-ping",
        "set services rpm probe circuit test in-vrf target address 192.0.2.6",
        "set services rpm probe circuit test in-vrf test-interval 3600",
        "set services rpm probe circuit test in-vrf routing-instance lab",
        "set services rpm probe circuit test v6 probe-type icmp6-ping",
        "set services rpm probe circuit test v6 target inet6-address 2001:db8:0:1::2",
        "set services rpm probe circuit test v6 test-interval 10",
        "set services rpm probe circuit test v6 inet6-options source-address 2001:db8:0:1::1",
    ]);
    expect(junos.experimental!(device)).toEqual(expect.arrayContaining(Object.keys(PROBES).map((name) => `monitoring.probes.${name}`)));
    expect(sent("junos", desired, desired)).toEqual([]);

    const plain = probing("platforms--example-aggregation-switch", { ...PROBES, "from-src": { target: "192.0.2.2", interval: 90 } });
    expect(sent("junos", junos.render(plain), desired)).toEqual(["delete services rpm probe circuit test from-src source-address"]);

    const long = "a-test-name-of-thirty-three-chars";
    expect(junos.unsupported(probing("platforms--example-aggregation-switch", { [long]: PROBES["to-b"]! }))).toContain(
        `monitoring.probes.${long}: Junos accepts a test name of a maximum of 32 characters. Write a shorter name.`
    );
});

test("FortiOS writes each probe as a link monitor that obeys the routing table and changes no route when it gets no answer", () => {
    const fortios = Platforms.get("fortios");
    const { "in-vrf": _inVrf, ...probes } = PROBES;
    const device = probing("platforms--example-firewall", probes);
    const desired = fortios.render(device);

    expect(desired).toContain(`config system link-monitor
    edit "to-b"
        set server "192.0.2.2"
        set interval 5000
        set update-cascade-interface disable
        set update-static-route disable
    next
    edit "from-src"
        set server "192.0.2.2"
        set source-ip 192.0.2.1
        set interval 90000
        set update-cascade-interface disable
        set update-static-route disable
    next
    edit "v6"
        set addr-mode ipv6
        set server "2001:db8:0:1::2"
        set protocol ping6
        set source-ip6 2001:db8:0:1::1
        set interval 10000
        set update-cascade-interface disable
        set update-static-route disable
    next
end`);
    expect(fortios.unsupported(device)).toEqual(fortios.unsupported(Fixtures.device("platforms--example-firewall")));

    const printed = desired.replace(
        "        set source-ip6 2001:db8:0:1::1\n        set interval 10000\n        set update-cascade-interface disable\n        set update-static-route disable\n",
        "        set interval 10000\n        set update-cascade-interface disable\n        set update-static-route disable\n        set source-ip6 2001:db8:0:1::1\n"
    );
    expect(printed).not.toEqual(desired);
    expect(sent("fortios", desired, printed)).toEqual([]);

    const refused = fortios.unsupported(
        probing("platforms--example-firewall", {
            "in-vrf": PROBES["in-vrf"]!,
            "a-link-monitor-name-of-36-characters": { target: "192.0.2.2", interval: 3601 },
        })
    );
    expect(refused.filter((gap) => gap.startsWith("monitoring.probes"))).toEqual([
        "monitoring.probes.in-vrf.vrf: A FortiOS link monitor has no VRF setting, and uses the default routing table. Remove vrf.",
        "monitoring.probes.a-link-monitor-name-of-36-characters: The name of a FortiOS link monitor has a maximum of 35 characters. Write a shorter name.",
        "monitoring.probes.a-link-monitor-name-of-36-characters.interval 3601: FortiOS accepts 1 to 3600 seconds. Write a number in that range.",
    ]);
});

test("Raisecom ROS rejects a probe, and the error gives the cause", () => {
    const raisecom = Platforms.get("raisecom-ros").unsupported(probing("platforms--example-core-switch", { "to-b": PROBES["to-b"]! }));
    expect(raisecom).toContain(
        "monitoring.probes.to-b: ROS 6.5.2 has no ICMP probe. Its SLA operations measure Ethernet (Y.1731), MPLS, and TWAMP. Remove this probe."
    );
});

const VRP_PROBES: Record<string, Probe> = {
    from_src: { target: "198.51.100.1", interval: 60, source_address: "192.0.2.1" },
    in_vrf: { target: "192.0.2.40", interval: 30, vrf: "lab" },
};

const VRP_PRINTED = `nqa test-instance circuit from_src
 test-type icmp
 destination-address ipv4 198.51.100.1
 source-address ipv4 192.0.2.1
 frequency 60
 start now
#
nqa test-instance circuit in_vrf
 test-type icmp
 destination-address ipv4 192.0.2.40
 vpn-instance lab
 frequency 30
 start now
#
`;

test("VRP writes an NQA test for each probe, and the plan against the config that a CE6855 printed is empty", () => {
    const vrp = Platforms.get("vrp");
    const device = probing("platforms--example-switch", VRP_PROBES);
    device.routing = { ...device.routing, vrfs: { ...device.routing?.vrfs, lab: {} } };
    const desired = vrp.render(device);

    expect(vrp.unsupported(device)).toEqual([]);
    expect(desired).toContain(VRP_PRINTED);
    expect(sent("vrp", desired, desired)).toEqual([]);
});

test("VRP stops a test before it changes it and starts it again, and it stops and deletes a removed test last", () => {
    const vrp = Platforms.get("vrp");
    const before = vrp.render(probing("platforms--example-switch", { from_src: VRP_PROBES.from_src! }));
    const changed = vrp.render(probing("platforms--example-switch", { from_src: { target: "198.51.100.3", interval: 90 } }));

    expect(sent("vrp", changed, before)).toEqual([
        "nqa test-instance circuit from_src",
        "undo start",
        "undo source-address",
        "destination-address ipv4 198.51.100.3",
        "frequency 90",
        "start now",
        "quit",
    ]);

    const steps = vrp.plan(vrp.render(Fixtures.device("platforms--example-switch")), before, options).steps;
    expect(steps.slice(-2)).toEqual([
        {
            title: "nqa test-instance circuit from_src",
            show: ["- start now"],
            send: ["nqa test-instance circuit from_src", "undo start", "quit"],
        },
        {
            title: "ICMP probes no longer used",
            show: ["- nqa test-instance circuit from_src"],
            send: ["undo nqa test-instance circuit from_src"],
        },
    ]);
});

test("VRP rejects IPv6, and a test name that the switch rejects", () => {
    const refused = Platforms.get("vrp").unsupported(probing("platforms--example-switch", { "to-b": PROBES["to-b"]!, v6: PROBES.v6! }));
    expect(refused.filter((gap) => gap.startsWith("monitoring.probes"))).toEqual([
        "monitoring.probes.to-b: The name of a test has only letters, digits, and '_', and a maximum of 32 characters. The switch rejects a '-'. Write a different name.",
        "monitoring.probes.v6.target: IPv6 is not tested on a switch. Write an IPv4 address.",
        "monitoring.probes.v6.source_address: IPv6 is not tested on a switch. Write an IPv4 address.",
    ]);
});
