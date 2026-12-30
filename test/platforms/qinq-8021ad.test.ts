import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, Port } from "../../src/model";
import { Platforms } from "../../src/platforms";

const options = { secrets: false, rollback: 10 };

function provider(platform: string, model: string, ports: [string, string], tpid: Port["tpid"] = "0x88a8"): Device {
    const [qinq, trunk] = ports;
    return {
        name: "sw-01",
        site: "dc-1",
        platform,
        model,
        connection: { host: "192.0.2.1", user: "operator" },
        system: { users: { root: { role: "admin", password: { secret: "ROOT" } } } },
        switching: { vlans: { "hall-2": { id: 600 }, servers: { id: 100 } } },
        interfaces: {
            ethernet: {
                [qinq]: { qinq_vlan: "hall-2", tpid },
                [trunk]: { trunk_vlans: ["hall-2", "servers"], tpid },
            },
            vlan_interface: {
                "cust-1001": { vlan: "hall-2", inner_vlan_id: 1001, addresses: ["198.51.100.1/30"] },
                servers: { vlan: "servers", addresses: ["198.51.100.65/26"] },
            },
        },
    } as Device;
}

const routeros = Platforms.get("routeros");
const ccr = (tpid?: Port["tpid"]) => provider("routeros", "CCR2216-1G-12XS-2XQ", ["25g-3", "25g-4"], tpid);

const sent = (desired: string, current: string) => routeros.plan(desired, current, options).steps.flatMap((step) => step.send);

const messages = (devices: Device[]) => Checks.run(devices, undefined, { experimental: true }).map((finding) => finding.message);

test("RouterOS sets the TPID of 802.1ad on its bridge, and each VLAN interface on the bridge uses the service tag", () => {
    const device = ccr();
    const desired = routeros.render(device);

    expect(routeros.unsupported(device)).toEqual([]);
    for (const line of [
        "add ether-type=0x88a8 name=bridge protocol-mode=none vlan-filtering=yes",
        "add interface=bridge name=servers use-service-tag=yes vlan-id=100",
        "add interface=bridge name=hall-2 use-service-tag=yes vlan-id=600",
        "add interface=hall-2 name=cust-1001 vlan-id=1001",
        "add bridge=bridge interface=sfp28-3 pvid=600 tag-stacking=yes",
    ])
        expect(desired).toContain(line);
    expect(sent(desired, desired)).toEqual([]);

    const plain = routeros.render(ccr("0x8100"));
    expect(plain).toContain("add interface=hall-2 name=cust-1001 vlan-id=1001");
    expect(sent(plain, desired)).toEqual(
        expect.arrayContaining([
            "/interface bridge set [ find vlan-filtering=yes ] ether-type=0x8100",
            "/interface vlan set [ find interface=bridge and vlan-id=600 ] use-service-tag=no",
        ])
    );
});

test("RouterOS terminates an inner VLAN on the VLAN interface of the outer VLAN when there is one, and with its MAC", () => {
    const device = ccr("0x8100");
    device.interfaces!.vlan_interface!["hall-2-gw"] = { vlan: "hall-2", mac: "02:00:00:00:06:00" };
    const desired = routeros.render(device);

    expect(desired).toContain("add interface=hall-2-gw-vlan name=cust-1001 vlan-id=1001");
    expect(desired).not.toContain("name=hall-2 ");
    expect(desired.indexOf("name=hall-2-gw-vlan")).toBeLessThan(desired.indexOf("name=cust-1001"));
});

test("RouterOS removes an inner VLAN interface before its outer VLAN interface, because the inner interface uses the outer interface", () => {
    const current = `/interface vlan
add interface=bridge name=hall-2 vlan-id=600
add interface=hall-2 name=cust-1001 vlan-id=1001
`;
    expect(sent("/interface vlan\n", current)).toEqual([
        "/interface vlan remove [ find interface=hall-2 and vlan-id=1001 ]",
        "/interface vlan remove [ find interface=bridge and vlan-id=600 ]",
    ]);
});

test("RouterOS accepts one TPID on all switched ports, and rejects the settings that are not tested on an 802.1ad bridge", () => {
    const mixed = ccr();
    mixed.interfaces!.ethernet!["25g-5"] = { access_vlan: "servers", stp: false };
    mixed.switching!.dhcp_snooping = true;

    expect(routeros.unsupported(mixed)).toEqual(
        expect.arrayContaining([
            'interfaces.ethernet.25g-5 without tpid 0x88a8: RouterOS has one TPID for all switched ports and LAGs, the ether-type of its bridge, and interfaces.ethernet.25g-3 has 0x88a8. Write tpid: "0x88a8" here also.',
            "switching.dhcp_snooping: This was not tested on a bridge with tpid 0x88a8. Remove this key, or remove the tpid.",
            "interfaces.ethernet.25g-5.stp false: This was not tested on a bridge with tpid 0x88a8. Remove this key, or remove the tpid.",
        ])
    );
});

test("RouterOS rejects an inner VLAN interface with a MAC, and a VLAN with the name of a different interface", () => {
    const device = ccr("0x8100");
    device.interfaces!.vlan_interface!["cust-1001"]!.mac = "02:00:00:00:10:01";
    device.interfaces!.loopback = { "hall-2": { addresses: ["192.0.2.1/32"] } };

    expect(routeros.unsupported(device)).toEqual([
        "interfaces.vlan_interface.cust-1001.mac with inner_vlan_id: This was not tested on a device. Remove mac.",
        "switching.vlans.hall-2: The VLAN interface of its outer tag gets the name of the VLAN, and interfaces.loopback.hall-2 has that name. Rename one, or write a plain VLAN interface on hall-2.",
    ]);

    const own = ccr("0x8100");
    own.switching!.vlans = { lo: { id: 600 }, servers: { id: 100 } };
    own.interfaces!.ethernet!["25g-3"] = { qinq_vlan: "lo" };
    own.interfaces!.ethernet!["25g-4"] = { trunk_vlans: ["lo", "servers"] };
    own.interfaces!.vlan_interface!["cust-1001"]!.vlan = "lo";
    expect(routeros.unsupported(own)).toEqual([
        "switching.vlans.lo: The VLAN interface of its outer tag gets the name of the VLAN, and the loopback of RouterOS has that name. Rename one, or write a plain VLAN interface on lo.",
    ]);
});

test("Junos and FortiOS reject the TPID, VRP rejects it on a QinQ port, and all platforms other than RouterOS reject an inner VLAN", () => {
    const junos = provider("junos", "QFX5100-48S-6Q", ["10g-1", "10g-2"]);
    expect(Platforms.get("junos").unsupported(junos)).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.10g-1.tpid 0x88a8: Junos 21.4 cannot set this on a QFX5100. Juniper gives it from 22.4R1. Remove it.",
            "interfaces.vlan_interface.cust-1001.inner_vlan_id: A QFX5100 does not route it. Juniper gives two tags with family inet to no QFX5000 switch. Remove it.",
        ])
    );
    expect(Platforms.get("vrp").unsupported(provider("vrp", "CE6855-48S6Q-HI", ["10g-1", "10g-2"]))).toEqual(
        expect.arrayContaining([
            'interfaces.ethernet.10g-1.tpid on a QinQ port: The switch rejects a TPID there with "the type of the port is dot1q-tunnel". Remove tpid.',
            "interfaces.vlan_interface.cust-1001.inner_vlan_id: A VLAN interface on V200R005 cannot terminate an inner VLAN, and Circuit cannot write a sub-interface of a routed port at this time. Remove inner_vlan_id.",
        ])
    );
    expect(Platforms.get("fortios").unsupported(provider("fortios", "FG-3700D", ["10g-1", "10g-2"]))).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.10g-2.tpid: Circuit builds this only on RouterOS at this time. Remove it.",
            "interfaces.vlan_interface.cust-1001.inner_vlan_id: Circuit builds this only on RouterOS at this time. Remove it.",
        ])
    );
    expect(Platforms.get("raisecom-ros").unsupported(provider("raisecom-ros", "RAX721-C-6C48", ["10g-1", "10g-2"]))).toEqual([
        "interfaces.vlan_interface.cust-1001.inner_vlan_id: A VLAN interface on this platform has only one VLAN ID. Remove inner_vlan_id.",
    ]);
    expect(Platforms.get("junos").unsupported(provider("junos", "QFX5100-48S-6Q", ["10g-1", "10g-2"], "0x8100"))).not.toContainEqual(
        expect.stringContaining("interfaces.ethernet.10g-1.tpid")
    );
});

test("validate accepts a TPID only on switched ports, and one VLAN interface for each inner VLAN", () => {
    const device = ccr();
    device.interfaces!.ethernet!["25g-5"] = { addresses: ["192.0.2.9/30"], tpid: "0x88a8" };
    device.interfaces!.ethernet!["25g-6"] = { in_lag: "uplink", tpid: "0x88a8" };
    device.interfaces!.lag = { uplink: { trunk_vlans: ["servers"], tpid: "0x88a8" } };
    device.interfaces!.vlan_interface!.again = { vlan: "hall-2", inner_vlan_id: 1001 };
    device.interfaces!.vlan_interface!.huge = { vlan: "hall-2", inner_vlan_id: 4095 };

    expect(messages([device])).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.25g-5.tpid is on a port that has no VLAN. Write access_vlan, trunk_vlans, or qinq_vlan, or remove tpid.",
            "interfaces.ethernet.25g-6.tpid is on a member of uplink. Write it on the LAG.",
            "interfaces.vlan_interface.again has inner VLAN 1001 of hall-2, and interfaces.vlan_interface.cust-1001 has the same. Remove one of them.",
            "interfaces.vlan_interface.huge.inner_vlan_id 4095 is not an integer from 1 to 4094.",
        ])
    );
    expect(messages([ccr()])).toEqual([]);
});

test("validate accepts only the same TPID at the two ends of a link", () => {
    const near = ccr();
    const far = ccr("0x8100");
    far.name = "sw-02";
    near.interfaces!.ethernet!["25g-4"]!.link = { device: "sw-02", port: "25g-4" };
    far.interfaces!.ethernet!["25g-4"]!.link = { device: "sw-01", port: "25g-4" };
    near.interfaces!.ethernet!["25g-4"]!.description = "sw-02 sfp28-4";
    far.interfaces!.ethernet!["25g-4"]!.description = "sw-01 sfp28-4";

    expect(messages([near, far])).toContain(
        "interfaces.ethernet.25g-4.link: interfaces.ethernet.25g-4 has TPID 0x88a8, but sw-02 interfaces.ethernet.25g-4 has 0x8100. Write the same tpid at the two ends."
    );
});
