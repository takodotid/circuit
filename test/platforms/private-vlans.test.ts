import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

const options = { secrets: false, rollback: 10 };

function shared(platform: string, model: string, isolated: string, community: string, uplink: string): Device {
    return {
        name: "sw-01",
        site: "dc-1",
        platform,
        model,
        connection: { host: "192.0.2.1", user: "operator" },
        switching: {
            vlans: {
                shared: { id: 500 },
                "shared-isolated": { id: 501, private_vlan: { primary: "shared", type: "isolated" } },
                elemech: { id: 502, private_vlan: { primary: "shared", type: "community" } },
            },
        },
        interfaces: {
            ethernet: {
                [isolated]: { access_vlan: "shared-isolated" },
                [community]: { access_vlan: "elemech" },
                [uplink]: { trunk_vlans: ["shared"] },
            },
        },
    } as Device;
}

const sent = (platform: string, desired: string, current: string) =>
    Platforms.get(platform)
        .plan(desired, current, options)
        .steps.flatMap((step) => step.send);

const messages = (device: Device) => Checks.run([device], undefined, { experimental: true }).map((finding) => finding.message);

test("Junos writes the type of each secondary VLAN, and writes the names of the secondary VLANs in the primary VLAN", () => {
    const device = shared("junos", "QFX5100-48S-6Q", "10g-33", "10g-34", "10g-35");
    device.system = { users: { root: { role: "admin", password: { secret: "ROOT" } } } };
    const desired = Platforms.get("junos").render(device);

    expect(messages(device)).toEqual([]);
    for (const line of [
        "set vlans shared-isolated private-vlan isolated",
        "set vlans shared isolated-vlan shared-isolated",
        "set vlans elemech private-vlan community",
        "set vlans shared community-vlans elemech",
        "set interfaces xe-0/0/32 unit 0 family ethernet-switching vlan members shared-isolated",
        "set interfaces xe-0/0/34 unit 0 family ethernet-switching vlan members shared",
    ])
        expect(desired).toContain(line);
    expect(sent("junos", desired, desired)).toEqual([]);
});

test("RouterOS puts an isolated port in the primary VLAN with a split-horizon, and rejects a community", () => {
    const routeros = Platforms.get("routeros");
    const device = shared("routeros", "CCR2216-1G-12XS-2XQ", "25g-3", "25g-4", "25g-5");
    expect(routeros.unsupported(device)).toEqual([
        'switching.vlans.elemech.private_vlan community: RouterOS keeps isolated ports apart, but it has no communities. Write type: "isolated", or remove private_vlan.',
    ]);

    delete device.switching!.vlans!.elemech;
    delete device.interfaces!.ethernet!["25g-4"];
    const desired = routeros.render(device);

    expect(routeros.unsupported(device)).toEqual([]);
    expect(desired).toContain("add bridge=bridge frame-types=admit-only-untagged-and-priority-tagged horizon=1 interface=sfp28-3 pvid=500");
    expect(sent("routeros", desired, desired)).toEqual([]);

    device.interfaces!.ethernet!["25g-3"] = { access_vlan: "shared" };
    expect(sent("routeros", routeros.render(device), desired)).toEqual([
        "/interface bridge port set [ find interface=sfp28-3 ] horizon=none",
    ]);
});

test("FortiOS rejects private VLANs, VRP rejects a trunk with one, and Raisecom ROS writes them with `--experimental`", () => {
    const vrp = shared("vrp", "CE6855-48S6Q-HI", "10g-1", "10g-2", "10g-3");
    expect(Platforms.get("vrp").unsupported(vrp)).toEqual([
        "interfaces.ethernet.10g-3.trunk_vlans shared, a private VLAN on a trunk: Circuit writes it as a MUX VLAN on access ports only. It is not known how a trunk transmits a MUX VLAN. Remove the VLAN from the trunk.",
    ]);

    for (const [platform, model, refusal] of [
        ["fortios", "FG-3700D", ": FortiOS routes all ports, and does not switch. Remove it."],
    ] as const) {
        const device = shared(platform, model, "10g-1", "10g-2", "10g-3");
        expect(Platforms.get(platform).unsupported(device)).toContain(`switching.vlans.shared-isolated.private_vlan${refusal}`);
    }

    const raisecom = shared("raisecom-ros", "RAX721-C-6C48", "10g-1", "10g-2", "10g-3");
    expect(Platforms.get("raisecom-ros").unsupported(raisecom)).not.toContainEqual(expect.stringContaining("private_vlan"));
    expect(Platforms.get("raisecom-ros").experimental?.(raisecom)).toContain("switching.vlans.shared-isolated.private_vlan");
});

test("validate accepts a secondary VLAN only on access ports and in a primary VLAN with a maximum of one isolated VLAN", () => {
    const device = shared("junos", "QFX5100-48S-6Q", "10g-33", "10g-34", "10g-35");
    device.system = { users: { root: { role: "admin", password: { secret: "ROOT" } } } };
    device.switching!.vlans!.more = { id: 503, private_vlan: { primary: "shared", type: "isolated" } };
    device.switching!.vlans!.nested = { id: 504, private_vlan: { primary: "elemech", type: "community" } };
    device.interfaces!.ethernet!["10g-35"] = { trunk_vlans: ["shared", "elemech"] };
    device.interfaces!.vlan_interface = { gateway: { vlan: "shared-isolated", addresses: ["198.51.100.1/24"] } };

    expect(messages(device)).toEqual(
        expect.arrayContaining([
            "switching.vlans.more.private_vlan: shared-isolated is also an isolated VLAN of shared. A primary VLAN can have only one. Remove one of them.",
            "switching.vlans.nested.private_vlan.primary elemech is also a secondary VLAN. Write its primary VLAN.",
            "interfaces.ethernet.10g-35 is a trunk with elemech, which is a secondary VLAN. Write its primary VLAN shared.",
            "interfaces.vlan_interface.gateway is on shared-isolated, which is a secondary VLAN. Write its primary VLAN shared.",
        ])
    );
});
