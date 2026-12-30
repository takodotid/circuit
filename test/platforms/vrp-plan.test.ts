import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { LineDiff } from "../../src/platforms/line-diff";
import { Fixtures } from "../fixtures";

test("a VRP VLAN list with a change in its last VLAN sends only the VLAN that it adds or removes", () => {
    const adapter = Platforms.get("vrp");
    const options = { secrets: false, rollback: 10 };
    const sent = (desired: string, current: string) => adapter.plan(desired, current, options).steps.flatMap((step) => step.send);

    expect(sent("vlan batch 98 3983 to 3987\n#\n", "vlan batch 98 3983 to 3986\n#\n")).toEqual(["vlan batch 3987"]);
    expect(sent("vlan batch 98 3983 to 3986\n#\n", "vlan batch 98 3983 to 3987\n#\n")).toEqual(["undo vlan batch 3987"]);
});

test("VRP removes a LAG after it removes the members of the LAG", () => {
    const adapter = Platforms.get("vrp");
    const current = "interface Eth-Trunk39\n mode lacp-static\n#\ninterface 10GE1/0/48\n eth-trunk 39\n#\n";
    const desired = "interface 10GE1/0/48\n shutdown\n#\n";
    const steps = adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps;

    expect(steps.map((step) => step.title)).toEqual(["interface 10GE1/0/48", "LAGs no longer used"]);
    expect(steps.at(-1)!.send).toEqual(["undo interface Eth-Trunk39"]);
});

test("a VRP SNMPv3 user gives an empty plan with the output of the switch", () => {
    const adapter = Platforms.get("vrp");
    const wanted = "snmp-agent\nsnmp-agent usm-user v3 monitoring\nsnmp-agent usm-user v3 monitoring group circuit\n";
    const printed =
        "snmp-agent\nsnmp-agent local-engineid 800007DB03E8ABF39705B1\nsnmp-agent usm-user v3 monitoring\nsnmp-agent usm-user v3 monitoring group circuit\n";

    expect(adapter.plan(wanted, printed, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.show)).toEqual([]);
});

test("a VRP read removes the SNMPv3 keys, and they give an empty plan", () => {
    const adapter = Platforms.get("vrp");
    const printed = LineDiff.scrub(
        [
            "snmp-agent usm-user v3 monitoring authentication-mode sha cipher %^%#Ab1:Cd2-Ef3%^%#",
            "snmp-agent usm-user v3 monitoring privacy-mode aes128 cipher %^%#Gh4:Ij5-Kl6%^%#",
        ].join("\n")
    );

    expect(printed).not.toContain("%^%#");
    expect(printed).toContain("authentication-mode sha cipher <redacted>");

    const wanted = [
        "snmp-agent usm-user v3 monitoring authentication-mode sha cipher <secret:EXAMPLE_SNMP_AUTH>",
        "snmp-agent usm-user v3 monitoring privacy-mode aes128 cipher <secret:EXAMPLE_SNMP_PRIVACY>",
    ].join("\n");
    expect(adapter.plan(wanted, printed, { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("a VRP read keeps the SSH cipher list, and the plan shows a change to it", () => {
    const adapter = Platforms.get("vrp");
    expect(LineDiff.scrub("ssh server cipher aes256_ctr aes128_ctr")).toBe("ssh server cipher aes256_ctr aes128_ctr");

    const sent = adapter
        .plan("ssh server cipher aes256_ctr aes128_ctr\n", "ssh server cipher aes128_ctr\n", { secrets: false, rollback: 10 })
        .steps.flatMap((step) => step.send);
    expect(sent).toContain("ssh server cipher aes256_ctr aes128_ctr");
});

test("VRP removes an SSH algorithm list with a command that does not contain the algorithms", () => {
    const options = { secrets: false, rollback: 10 };
    const current = "ssh server hmac sha2_256 sha1\nssh server key-exchange dh_group_exchange_sha1 ecdh_sha2_nistp256\n";

    const sent = Platforms.get("vrp")
        .plan("", current, options)
        .steps.flatMap((step) => step.send);
    expect(sent).toEqual(expect.arrayContaining(["undo ssh server hmac", "undo ssh server key-exchange"]));
});

test("VRP rejects, one time each, the settings of a port and of an interface that Circuit does not write on a switch", () => {
    const base = Fixtures.device("platforms--example-switch");
    const device = {
        ...base,
        switching: { ...base.switching, lldp: undefined },
        interfaces: {
            ...base.interfaces,
            ethernet: { ...base.interfaces?.ethernet, "10g-1": { lldp: true, storm_control: { broadcast: { pps: 1000 } } } },
            lag: { office: { mac_limit: 5, ethertypes: ["ipv4"], hardware_offload: false } },
            gre: { branch: { local_address: "2001:db8::1", remote_address: "2001:db8::2", vrf: "customers" } },
            ipsec: { "branch-2": {} },
            pppoe_client: { uplink: {} },
            vxlan: { stretch: {} },
            wireguard: { laptops: {} },
        },
    } as unknown as Device;

    expect(Platforms.get("vrp").unsupported(device)).toEqual([
        "interfaces.ethernet.10g-1.lldp true: LLDP is off on the device. Write switching.lldp, or remove lldp.",
        "interfaces.ethernet.10g-1.storm_control in pps: Circuit writes storm control on VRP only in percent. Write percent.",
        "interfaces.lag.office.mac_limit on a LAG: This is not tested on a switch. Remove mac_limit.",
        "interfaces.lag.office.ethertypes on a LAG: This is not tested on a switch. Remove ethertypes.",
        "interfaces.lag.office.hardware_offload: The chip of the switch forwards all traffic. Remove hardware_offload.",
        "interfaces.gre.branch, GRE between IPv6 addresses: Circuit cannot do this on VRP at this time. Write IPv4 addresses.",
        "interfaces.gre.branch.vrf: A GRE tunnel in a VRF is not tested on a switch. Remove vrf.",
        "interfaces.vxlan.stretch, a VXLAN without EVPN: Circuit cannot do this on VRP at this time. Write evpn, or remove it.",
        "interfaces.ipsec.branch-2, IPsec: A CloudEngine switch does not encrypt the traffic that it forwards. Remove it.",
        "interfaces.wireguard.laptops, a wireguard: Circuit cannot do this on VRP at this time. Remove it.",
        "interfaces.pppoe_client.uplink, a PPPoE client: VRP runs one on AR routers, and a CloudEngine switch has none. Remove it.",
    ]);
});

test("VRP adds a route through an interface after the other lines of the top level when no interface changes", () => {
    const route = "ip route-static 203.0.113.0 255.255.255.0 Vlanif10 192.0.2.1";
    const { steps } = Platforms.get("vrp").plan(`sysname sw-01\n${route}\n`, "", { secrets: false, rollback: 10 });

    expect(steps.map(({ title, send }) => ({ title, send }))).toEqual([
        { title: "(top level)", send: ["sysname sw-01"] },
        { title: "Static routes through interfaces", send: [route] },
    ]);
});
