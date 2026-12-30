import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, FlowExport, SnmpTrapTarget, SyslogServer } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const COMMUNITY = { secret: "TRAP_COMMUNITY" };
const USER = {
    auth: "sha1",
    auth_password: { secret: "SNMP_AUTH" },
    privacy: "aes128",
    privacy_password: { secret: "SNMP_PRIVACY" },
} as const;

function monitored(
    fixture: string,
    traps: readonly SnmpTrapTarget[],
    more: { community?: typeof COMMUNITY; syslog?: readonly SyslogServer[]; flow_export?: FlowExport } = {}
): Device {
    const device = Fixtures.device(fixture);
    const { syslog, flow_export, community } = more;
    const snmp = { allow: ["192.0.2.0/24" as const], users: { noc: USER }, traps, ...(community ? { community } : {}) };
    return { ...device, monitoring: { snmp, ...(syslog ? { syslog } : {}), ...(flow_export ? { flow_export } : {}) } };
}

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

const lines = (text: string, start: string) => text.split("\n").filter((line) => line.startsWith(start));

test("a trap receiver has a community or a user, and a flow timeout is an integer in seconds", () => {
    const device: Device = {
        ...monitored("platforms--example-router", [
            { address: "192.0.2.10" },
            { address: "192.0.2.11", community: COMMUNITY, user: "noc" },
        ]),
    };
    const sflow: Device = {
        ...device,
        monitoring: {
            ...device.monitoring,
            flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }], sampling: 1000, active_timeout: 1.5 },
        },
    };
    const found = Checks.run([sflow], undefined)
        .map((finding) => finding.message)
        .filter((message) => message.startsWith("monitoring."));

    expect(found).toEqual([
        "monitoring.snmp.traps[0] must have only one of community and user. For version 2c, write community. For version 3, write user.",
        "monitoring.snmp.traps[1] must have only one of community and user. For version 2c, write community. For version 3, write user.",
        "monitoring.flow_export.active_timeout 1.5 is not an integer of 1 or more, in seconds.",
        'monitoring.flow_export.active_timeout has no effect, because sFlow sends packet samples and not flows. Remove it, or write protocol: "netflow-v9" or "ipfix".',
    ]);
});

test("RouterOS sends all traps as one user, only from its `trap-generators`, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const device = monitored("edge-router--edge-01", [
        { address: "192.0.2.10", user: "noc" },
        { address: "2001:db8::10", user: "noc" },
    ]);
    const desired = routeros.render(device);
    const snmp =
        "trap-community=noc trap-generators=interfaces,start-trap,temp-exception trap-interfaces=all trap-target=192.0.2.10,2001:db8::10 trap-version=3";

    expect(routeros.unsupported(device)).toEqual(routeros.unsupported(monitored("edge-router--edge-01", [])));

    const printed = desired.replace(/^set contact="" enabled=yes location="" .*$/m, `set enabled=yes ${snmp}`);
    expect(printed).toContain(snmp);
    expect(sent("routeros", desired, printed)).toEqual([]);
    expect(sent("routeros", desired, desired.replace(/^set contact.*trap-community.*$/m, "set enabled=yes"))).toEqual([
        `/snmp set ${snmp}`,
    ]);

    expect(sent("routeros", routeros.render(monitored("edge-router--edge-01", [])), printed)).toEqual([
        '/snmp set trap-community=public trap-generators=temp-exception trap-interfaces="" trap-target="" trap-version=1',
    ]);
});

test("RouterOS sends version 2c traps with the read community, with the name that the device gives it", () => {
    const routeros = Platforms.get("routeros");
    const device = monitored("edge-router--edge-01", [{ address: "192.0.2.10", community: COMMUNITY }], { community: COMMUNITY });
    const desired = routeros.render(device);

    expect(desired).toContain('trap-community="<secret:TRAP_COMMUNITY>"');
    expect(desired).toContain("trap-version=2");

    const printed = desired.replace(/<secret:TRAP_COMMUNITY>/g, "sesame-trap");
    expect(sent("routeros", desired, printed)).toEqual([]);
});

test("RouterOS rejects a different trap port, a second sender, a different trap community, and syslog with TLS", () => {
    const device = monitored(
        "edge-router--edge-01",
        [
            { address: "192.0.2.10", user: "noc", port: 1162 },
            { address: "192.0.2.11", community: COMMUNITY },
        ],
        { syslog: [{ address: "192.0.2.20", level: "info", transport_security: { ca_certificate: "noc-ca" } }] }
    );

    expect(Platforms.get("routeros").unsupported(device)).toEqual(
        expect.arrayContaining([
            "monitoring.snmp.traps[0].port: RouterOS sends traps only to port 162. Remove port.",
            "monitoring.snmp.traps[1]: Its community or user is different from that of traps[0]. RouterOS sends all traps with one community or user. Write the same community or user for each trap.",
            "monitoring.snmp.traps[1].community: It is different from monitoring.snmp.community. RouterOS sends traps only with one of its communities. Write the same community in the two keys.",
            "monitoring.syslog[0].transport_security: RouterOS sends each message through TLS, but not in the format of RFC 5425. It sends no length before the message, and no line feed after it. Remove transport_security.",
        ])
    );
});

test("RouterOS writes flow timeouts in minutes and seconds, and resets them to its defaults", () => {
    const routeros = Platforms.get("routeros");
    const flow = (timeouts: Partial<FlowExport>) =>
        monitored("edge-router--edge-01", [], {
            flow_export: { protocol: "ipfix", collectors: [{ address: "192.0.2.30" }], ...timeouts },
        });
    const on = routeros.render(flow({ active_timeout: 60, idle_timeout: 10 }));
    const off = routeros.render(flow({}));

    expect(on).toContain("set active-flow-timeout=1m enabled=yes inactive-flow-timeout=10s interfaces=all packet-sampling=no");
    expect(sent("routeros", off, on)).toEqual(["/ip traffic-flow set active-flow-timeout=30m inactive-flow-timeout=15s"]);
});

test("Junos uses the community as the name of a version 2c trap group, and the address as the name of a version 3 receiver", () => {
    const junos = Platforms.get("junos");
    const traps: SnmpTrapTarget[] = [
        { address: "192.0.2.10", community: COMMUNITY, port: 1162 },
        { address: "2001:db8::10", community: COMMUNITY, port: 1162 },
        { address: "192.0.2.11", user: "noc", port: 1162 },
        { address: "2001:db8::11", user: "noc" },
    ];
    const desired = junos.render(monitored("platforms--example-aggregation-switch", traps));

    expect(lines(desired, "set snmp trap-group")).toEqual([
        "set snmp trap-group <secret:TRAP_COMMUNITY> version v2",
        "set snmp trap-group <secret:TRAP_COMMUNITY> destination-port 1162",
        "set snmp trap-group <secret:TRAP_COMMUNITY> targets 192.0.2.10",
        "set snmp trap-group <secret:TRAP_COMMUNITY> targets 2001:db8::10",
    ]);
    expect(lines(desired, "set snmp v3 target-address 192.0.2.11")).toEqual([
        "set snmp v3 target-address 192.0.2.11 address 192.0.2.11",
        "set snmp v3 target-address 192.0.2.11 port 1162",
        "set snmp v3 target-address 192.0.2.11 tag-list circuit",
        "set snmp v3 target-address 192.0.2.11 target-parameters noc",
    ]);
    expect(desired).toContain("set snmp v3 target-parameters noc parameters security-name noc");
    expect(desired).toContain("set snmp v3 notify circuit tag circuit");
    expect(desired).toContain("security-level privacy notify-view all");

    const printed = desired.replace(/<secret:TRAP_COMMUNITY>/g, "<redacted>").replace(/<secret:SNMP_\w+>/g, "<redacted>");
    expect(sent("junos", desired, printed)).toEqual([]);

    const without = junos.render(monitored("platforms--example-aggregation-switch", []));
    expect(sent("junos", without, printed).sort()).toEqual([
        "delete snmp trap-group <redacted>",
        "delete snmp v3 notify circuit",
        "delete snmp v3 target-address 192.0.2.11",
        "delete snmp v3 target-address 2001:db8::11",
        "delete snmp v3 target-parameters noc",
        "delete snmp v3 vacm access group circuit default-context-prefix security-model usm security-level privacy notify-view",
    ]);
});

test("Junos rejects receivers of one community on two ports, syslog with TLS, and flow timeouts", () => {
    const device = monitored(
        "platforms--example-aggregation-switch",
        [
            { address: "192.0.2.10", community: COMMUNITY },
            { address: "192.0.2.11", community: COMMUNITY, port: 1162 },
        ],
        {
            syslog: [{ address: "192.0.2.20", level: "info", transport_security: { ca_certificate: "noc-ca" } }],
            flow_export: { protocol: "ipfix", collectors: [{ address: "192.0.2.30" }], idle_timeout: 15 },
        }
    );

    expect(Platforms.get("junos").unsupported(device)).toEqual(
        expect.arrayContaining([
            "monitoring.snmp.traps[1].port: A trap group has one port, but the receivers of this community have different ports. Write the same port.",
            "monitoring.syslog[0].transport_security: The switch needs the CA certificate. Junos loads it with the command `request security pki ca-certificate load`, and no statement can do this. Remove it.",
            "monitoring.flow_export.idle_timeout: A QFX5100 exports only sFlow, which has no flows. Juniper gives IPFIX to no QFX5100. Remove it.",
        ])
    );
});

test("FortiOS sends traps from a community for traps and from a user, and the plan against the printed config is empty", () => {
    const fortios = Platforms.get("fortios");
    const traps: SnmpTrapTarget[] = [
        { address: "192.0.2.10", community: COMMUNITY, port: 1162 },
        { address: "2001:db8::10", community: COMMUNITY, port: 1162 },
        { address: "192.0.2.11", user: "noc", port: 1162 },
        { address: "2001:db8::11", user: "noc", port: 1162 },
    ];
    const desired = fortios.render(monitored("platforms--example-firewall", traps));
    const section = (name: string, text: string) => text.match(new RegExp(`^config ${name}\\n[\\s\\S]*?^end\\n`, "m"))![0];

    const community = `config system snmp community
    edit 1
        set name "<redacted>"
        config hosts
            edit 1
                set ip 192.0.2.10 255.255.255.255
                set host-type trap
            next
        end
        config hosts6
            edit 1
                set ipv6 2001:db8::10/128
                set host-type trap
            next
        end
        set query-v1-status disable
        set query-v2c-status disable
        set trap-v1-status disable
        set trap-v2c-rport 1162
    next
end
`;
    const user = `config system snmp user
    edit "noc"
        set trap-rport 1162
        set notify-hosts 192.0.2.11
        set notify-hosts6 2001:db8::11
        set security-level auth-priv
        set auth-pwd ENC <redacted>
        set priv-pwd ENC <redacted>
    next
end
`;
    expect(sent("fortios", section("system snmp community", desired), community)).toEqual([]);
    expect(sent("fortios", section("system snmp user", desired), user)).toEqual([]);
});

test("FortiOS sends syslog with TLS on its port after the settings that reset it, and rejects the settings that it does not have", () => {
    const fortios = Platforms.get("fortios");
    const collector = { address: "192.0.2.20", level: "info", transport_security: { ca_certificate: "noc-ca" } } as const;
    const device = monitored("platforms--example-firewall", [], {
        syslog: [{ ...collector, port: 10514 }],
        flow_export: { protocol: "netflow-v9", collectors: [{ address: "192.0.2.30" }], active_timeout: 90, idle_timeout: 5 },
    });
    const desired = fortios.render(device);

    expect(desired).toContain(`config log syslogd setting
    set status enable
    set server "192.0.2.20"
    set mode reliable
    set enc-algorithm high
    set port 10514
end`);
    expect(fortios.experimental!(device)).toContain("monitoring.syslog[0].transport_security");
    expect(fortios.unsupported(device)).toEqual(
        expect.arrayContaining([
            "monitoring.flow_export.active_timeout: FortiOS keeps this value in minutes. Write 60 to 3600 seconds, as a multiple of 60.",
            "monitoring.flow_export.idle_timeout: FortiOS accepts 10 to 600 seconds. Write a number in that range.",
        ])
    );

    const timeouts = monitored("platforms--example-firewall", [], {
        flow_export: { protocol: "netflow-v9", collectors: [{ address: "192.0.2.30" }], active_timeout: 300, idle_timeout: 60 },
    });
    expect(fortios.render(timeouts)).toContain("    set active-flow-timeout 5\n    set inactive-flow-timeout 60\n");
});

test("Raisecom ROS sends traps, and rejects syslog with TLS and flow export, because ROS 6.5.2 does not have them", () => {
    const device = monitored("platforms--example-core-switch", [{ address: "192.0.2.10", user: "noc" }], {
        syslog: [{ address: "192.0.2.20", level: "info", transport_security: { ca_certificate: "noc-ca" } }],
        flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }], sampling: 1000, active_timeout: 60 },
    });

    expect(Platforms.get(device.platform).unsupported(device)).toEqual(
        expect.arrayContaining([
            "monitoring.syslog[0].transport_security: Circuit does not have this for this platform. Remove it.",
            "monitoring.flow_export: ROS 6.5.2 has no sFlow, NetFlow, or IPFIX. Remove monitoring.flow_export.",
        ])
    );
    expect(Platforms.get(device.platform).unsupported(device)).not.toContainEqual(expect.stringContaining("monitoring.snmp.traps"));
});

test("VRP sends all traps as a user, and the plan against the config that a CE6855 printed is empty", () => {
    const vrp = Platforms.get("vrp");
    const device = monitored("platforms--example-switch", [
        { address: "192.0.2.10", user: "noc" },
        { address: "192.0.2.11", port: 1162, user: "noc" },
    ]);
    const desired = vrp.render(device);

    expect(vrp.unsupported(device)).toEqual([]);
    expect(lines(desired, "snmp-agent t")).toEqual([
        "snmp-agent target-host trap address udp-domain 192.0.2.10 params securityname noc v3 privacy",
        "snmp-agent target-host trap address udp-domain 192.0.2.11 udp-port 1162 params securityname noc v3 privacy",
        "snmp-agent trap enable",
    ]);
    expect(sent("vrp", desired, desired)).toEqual([]);

    const left = monitored("platforms--example-switch", [{ address: "192.0.2.11", port: 1162, user: "noc" }]);
    expect(sent("vrp", vrp.render(left), desired)).toEqual([
        "undo snmp-agent target-host trap address udp-domain 192.0.2.10 params securityname noc",
    ]);
});

test("VRP rejects a receiver with a community, because the switch removes it only by the community, which it prints as a cipher", () => {
    const device = monitored("platforms--example-switch", [{ address: "192.0.2.11", community: COMMUNITY }]);
    expect(Platforms.get("vrp").unsupported(device)).toContain(
        "monitoring.snmp.traps[0].community: The switch removes a receiver only with its community, and shows the community as a cipher that Circuit cannot read. Write user."
    );
});

test("VRP exports NetFlow v9 of the two families from the ports in the config, and the config from a CE6855 causes no change", () => {
    const vrp = Platforms.get("vrp");
    const flow: FlowExport = {
        protocol: "netflow-v9",
        collectors: [{ address: "192.0.2.30" }, { address: "192.0.2.31", port: 9995 }],
        sampling: 4096,
        interfaces: ["10g-1"],
        active_timeout: 600,
        idle_timeout: 60,
    };
    const device = monitored("platforms--example-switch", [], { flow_export: flow });
    const desired = vrp.render(device);

    expect(vrp.unsupported(device)).toEqual([]);
    expect(vrp.experimental!(device)).toContain("monitoring.flow_export");
    expect(lines(desired, "netstream")).toEqual([
        "netstream export ip version 9",
        "netstream export ip host 192.0.2.30 2055",
        "netstream export ip host 192.0.2.31 9995",
        "netstream timeout ip active 10",
        "netstream timeout ip inactive 60",
        "netstream export ipv6 version 9",
        "netstream export ipv6 host 192.0.2.30 2055",
        "netstream export ipv6 host 192.0.2.31 9995",
        "netstream timeout ipv6 active 10",
        "netstream timeout ipv6 inactive 60",
    ]);
    expect(desired).toContain(" netstream inbound ip\n netstream inbound ipv6\n netstream sampler random-packets 4096 inbound\n");

    const printed = desired.replace(/netstream export (ip|ipv6) version 9\n/g, "netstream export $1 version 9 \n");
    expect(sent("vrp", desired, printed)).toEqual([]);

    const plain = vrp.render(
        monitored("platforms--example-switch", [], { flow_export: { ...flow, sampling: 8192, active_timeout: 1800, idle_timeout: 30 } })
    );
    expect(lines(plain, "netstream timeout")).toEqual([]);
    expect(sent("vrp", plain, printed)).toEqual([
        "undo netstream timeout ipv6 inactive",
        "undo netstream timeout ipv6 active",
        "undo netstream timeout ip inactive",
        "undo netstream timeout ip active",
        "interface 10GE1/0/1",
        "netstream sampler random-packets 8192 inbound",
        "quit",
    ]);
});

test("VRP rejects syslog with TLS, because the switch loads the CA from a file", () => {
    const device = monitored("platforms--example-switch", [], {
        syslog: [{ address: "192.0.2.20", level: "info", transport_security: { ca_certificate: "noc-ca" } }],
    });
    expect(Platforms.get("vrp").unsupported(device)).toContain(
        "monitoring.syslog[0].transport_security: The switch loads a CA only from a file on its flash, and Circuit does not copy the file there. Remove transport_security."
    );
});

test("VRP rejects the flow settings that NetStream does not have", () => {
    const device = monitored("platforms--example-switch", [], {
        flow_export: {
            protocol: "netflow-v9",
            collectors: [{ address: "192.0.2.30" }, { address: "192.0.2.31" }, { address: "2001:db8::30" }],
            interfaces: ["uplink"],
            active_timeout: 90,
            idle_timeout: 4,
        },
    });

    expect(Platforms.get("vrp").unsupported(device)).toEqual(
        expect.arrayContaining([
            "monitoring.flow_export.sampling: The switch accepts 1 to 65535. It is not known if the switch counts each packet without a sampler. Write a number in that range.",
            "monitoring.flow_export.collectors: The switch accepts a maximum of 2 collectors. Remove the others.",
            "monitoring.flow_export.collectors 2001:db8::30: IPv6 is not tested on a switch. Write an IPv4 address.",
            "monitoring.flow_export.interfaces uplink: On VRP, Circuit monitors only ports. NetStream is not tested on other interfaces. Write a port.",
            "monitoring.flow_export.active_timeout: The switch accepts an integer number of minutes, from 60 to 3600 seconds. Write a multiple of 60 in that range.",
            "monitoring.flow_export.idle_timeout: The switch accepts 5 to 600 seconds. Write a number in that range.",
        ])
    );
});
