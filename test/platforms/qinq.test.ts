import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

const options = { secrets: false, rollback: 10 };

function tunnel(platform: string, model: string, qinq: string, mixed: string, alone: string): Device {
    return {
        name: "sw-01",
        site: "dc-1",
        platform,
        model,
        connection: { host: "192.0.2.1", user: "operator" },
        switching: { vlans: { "hall-2": { id: 600 }, servers: { id: 100 } } },
        interfaces: {
            ethernet: {
                [qinq]: { qinq_vlan: "hall-2" },
                [mixed]: { trunk_vlans: ["hall-2", "servers"] },
                [alone]: { trunk_vlans: ["hall-2"] },
            },
        },
    } as Device;
}

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

const messages = (device: Device) => Checks.run([device], undefined, { experimental: true }).map((finding) => finding.message);

test("Junos joins the QinQ VLAN with a unit on each port and its ID as the tag, and the QinQ VLAN has no ID", () => {
    const device = tunnel("junos", "QFX5100-48S-6Q", "10g-37", "10g-38", "10g-39");
    device.system = { users: { root: { role: "admin", password: { secret: "ROOT" } } } };
    const desired = Platforms.get("junos").render(device);

    expect(messages(device)).toEqual([]);
    expect(desired).not.toContain("set vlans hall-2 vlan-id");
    for (const line of [
        "set interfaces xe-0/0/36 flexible-vlan-tagging",
        "set interfaces xe-0/0/36 encapsulation extended-vlan-bridge",
        "set interfaces xe-0/0/36 unit 600 vlan-id-list 1-4094",
        "set interfaces xe-0/0/36 unit 600 input-vlan-map push",
        "set interfaces xe-0/0/36 unit 600 output-vlan-map pop",
        "set interfaces xe-0/0/37 encapsulation flexible-ethernet-services",
        "set interfaces xe-0/0/37 unit 600 encapsulation vlan-bridge",
        "set interfaces xe-0/0/37 unit 600 vlan-id 600",
        "set interfaces xe-0/0/37 unit 0 family ethernet-switching vlan members servers",
        "set interfaces xe-0/0/38 unit 600 vlan-id 600",
        "set vlans hall-2 interface xe-0/0/36.600",
        "set vlans hall-2 interface xe-0/0/37.600",
        "set vlans hall-2 interface xe-0/0/38.600",
    ])
        expect(desired).toContain(line);
    expect(desired).not.toContain("xe-0/0/38 unit 0");
    expect(sent("junos", desired, desired)).toEqual([]);
});

test("RouterOS adds the tag of the QinQ VLAN to all frames of the port", () => {
    const routeros = Platforms.get("routeros");
    const device = tunnel("routeros", "CCR2216-1G-12XS-2XQ", "25g-3", "25g-4", "25g-5");
    const desired = routeros.render(device);

    expect(routeros.unsupported(device)).toEqual([]);
    expect(desired).toContain("add bridge=bridge interface=sfp28-3 pvid=600 tag-stacking=yes");
    expect(sent("routeros", desired, desired)).toEqual([]);

    device.switching!.dhcp_snooping = true;
    expect(routeros.unsupported(device)).toContain(
        "interfaces.ethernet.25g-3.qinq_vlan with switching.dhcp_snooping: RouterOS runs dhcp_snooping on all VLANs. Remove qinq_vlan or dhcp_snooping."
    );
});

test("Raisecom ROS tunnels an access port in the QinQ VLAN, as a RAX721 with ROS 6.5.2 printed it", () => {
    const raisecom = Platforms.get("raisecom-ros");
    const device = tunnel("raisecom-ros", "RAX721-C-6C48", "10g-1", "10g-2", "10g-3");
    const desired = raisecom.render(device);

    expect(raisecom.unsupported(device)).toEqual([]);
    expect(desired).toContain("interface tengigabitethernet 1/3/1\nswitchport access vlan 600\ndot1q-tunnel\n!");
    expect(sent("raisecom-ros", desired, desired.replace("dot1q-tunnel\n", "dot1q-tunnel \n"))).toEqual([]);

    device.interfaces!.lag = { uplink: { qinq_vlan: "hall-2" } };
    expect(raisecom.unsupported(device)).toEqual([
        "interfaces.lag.uplink.qinq_vlan: Circuit tested this only on a port. Remove qinq_vlan.",
    ]);
});

test("VRP tunnels the port only with `--experimental`, and FortiOS rejects it", () => {
    const vrp = Platforms.get("vrp");
    const device = tunnel("vrp", "CE6855-48S6Q-HI", "10g-40", "10g-41", "10g-42");

    expect(vrp.render(device)).toContain("interface 10GE1/0/40\n port link-type dot1q-tunnel\n port default vlan 600");
    expect(vrp.experimental!(device)).toEqual(["interfaces.ethernet.10g-40.qinq_vlan"]);
    expect(Platforms.get("fortios").unsupported(tunnel("fortios", "FG-3700D", "10g-1", "10g-2", "10g-3"))).toContain(
        "interfaces.ethernet.10g-1.qinq_vlan: FortiOS routes all ports, and does not switch. Remove it."
    );
});

test("validate accepts a QinQ port only in its one VLAN, and an address only on a different VLAN", () => {
    const device = tunnel("junos", "QFX5100-48S-6Q", "10g-37", "10g-38", "10g-39");
    device.system = { users: { root: { role: "admin", password: { secret: "ROOT" } } } };
    device.switching!.dhcp_snooping = true;
    device.interfaces!.ethernet!["10g-37"] = { qinq_vlan: "hall-2", access_vlan: "servers", dhcp_trusted: true };
    device.interfaces!.vlan_interface = { gateway: { vlan: "hall-2", addresses: ["198.51.100.1/24"] } };

    expect(messages(device)).toEqual(
        expect.arrayContaining([
            "interfaces.ethernet.10g-37 has qinq_vlan and access_vlan. Remove one of them.",
            "interfaces.ethernet.10g-37.dhcp_trusted is on a QinQ port, but its frames have the tags of the customer. Remove dhcp_trusted.",
            "interfaces.vlan_interface.gateway is on hall-2, which is a QinQ VLAN for the frames of customers. Use a different VLAN, or write inner_vlan_id to use one VLAN in it.",
        ])
    );
});
